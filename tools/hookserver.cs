/* hookserver.cs —— Keycat 的独立按键采集进程（Windows 专属）
 *
 * 为什么单独做一个进程：
 *   uiohook-napi 在 Electron 主进程里装 WH_KEYBOARD_LL 不可靠，失败时没有报错。
 *   独立进程里至少能把错误写出来，而且不受 Electron 主线程延迟影响。
 *
 * 为什么有三条采集路径：
 *   A) WH_KEYBOARD_LL 低级钩子 —— 延迟最低，但会被火绒/联想电脑管家这类
 *      HIPS 的「防键盘记录」拦掉（本机实测：装上后短则几秒、长则几十秒
 *      就完全收不到键，重装 16 次也救不回来）。
 *   B) GetAsyncKeyState 轮询 —— 不依赖钩子和消息循环，但同样读 user32
 *      全局键盘状态，会被同一个 HIPS 一起挡。
 *   C) Raw Input (RegisterRawInputDevices + RIDEV_INPUTSINK) —— 从 HID 输入栈
 *      直接收 WM_INPUT，不经过钩子链；2026-11-28 实测 #raw on 成功、
 *      rawmsg 能涨，但启动约 110 秒后连同另外两条一起被掐断。
 *   三条路同时跑，都往 Emit() 报，同一个键 60ms 内只算一次。
 *
 * ⚠ 上面的「同时掐断」是外部（内核态 HIPS）行为，用户态没有 API 能绕过。
 *   本进程能做的只是让日志如实区分「输入源被掐」和「输入到了被去重吞」。
 *
 * ---- v2（2026-11-28 下午）改了什么 ----
 *   1) 去重时钟从 DateTime.UtcNow.Ticks 换成 Stopwatch.GetTimestamp()
 *      （单调 QPC）。墙上时钟会被 NTP 校时 / 休眠唤醒 / 改时间拨动；
 *      一旦回拨，_lastEmit 里留下「未来」时间戳，now - prev 变负数，
 *      该键会被 60ms 判定永久吞掉 —— 表现为「每个键只成功一次，之后全哑」。
 *   2) 去重表自愈：prev==0（没按过）或 now<=prev（时钟异常）一律放行。
 *   3) 新增去重前的 hit 计数、被去重吞掉的 dedup 计数、Raw Input 过滤
 *      掉的 skip 计数。有了它们，#alive 能一眼区分：
 *        hit 全 0 且 keys 冻结  → 输入源被外部掐断（HIPS），换 API 无用
 *        hit 在涨、dedup 猛涨  → 去重有问题（v2 已修）
 *        hit 在涨、keys 也涨   → 收键正常
 *
 * ⚠ Raw Input 是 Windows 独占 API，macOS 上不存在。
 *   Mac 侧用 tools/mac-input.js（uiohook-napi / CGEventTap），两边都往
 *   同一个输出文件写，契约是：
 *     k <vk> <scan>    Windows 虚拟键码
 *     c <code>         直接给 KeyboardEvent.code（Mac 用）
 *   main.js 的 pollHookFile() 同时认这两种行。v2 不改这个契约，
 *   main.js / mac-input.js / Mac 包一律不用动。
 *
 * 用法：
 *   hookserver.exe <输出文件> [父进程PID]
 *   hookserver.exe --tap <vk>        注入一次按键后退出（自检用）
 *
 * 输出（每行）：
 *   #started / #build <标记>          进程起来、输出文件已打开 / 版本标记
 *   #thread / #hooked                   钩子路径状态
 *   #poll                               轮询路径已启动
 *   #raw-thread / #raw on               Raw Input 路径状态
 *   #error <消息>                       出错（含 Win32 错误码）
 *   #alive <秒> keys=<n> hookkeys=<n> pollkeys=<n> rawkeys=<n> rawmsg=<n>
 *          hit=<h>/<p>/<r> skip=<n> dedup=<n>
 *          poll=<n> cursor=<x>,<y> moves=<n>
 *          hit  = 去重【前】各路径真的报了键的次数（钩子/轮询/Raw Input）
 *          skip = Raw Input 收到 WM_INPUT 但被过滤掉（keyup/非键盘/假键/解析失败）
 *          dedup= 被 60ms 去重吞掉的次数
 *   k <vk> <scan>                       按下
 *   u <vk> <scan>                       松开
 *
 * 编译：
 *   csc.exe /nologo /target:exe /optimize+ /out:hookserver.exe hookserver.cs
 */
using System;
using System.Collections.Concurrent;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

internal static class HookServer
{
    private const int WH_KEYBOARD_LL = 13;
    private const int WM_KEYDOWN = 0x0100;
    private const int WM_KEYUP = 0x0101;
    private const int WM_SYSKEYDOWN = 0x0104;
    private const int WM_SYSKEYUP = 0x0105;
    private const uint KEYEVENTF_KEYUP = 0x0002;

    /* ---- Raw Input 常量 ---- */
    private const uint RID_INPUT = 0x10000003;
    private const uint RIM_TYPEKEYBOARD = 1;
    private const uint RIDEV_INPUTSINK = 0x00000100;
    private const uint WM_INPUT = 0x00FF;
    private const uint WM_KEYDOWN_RAW = 0x0100;
    private const uint WM_KEYUP_RAW = 0x0101;
    private const uint WM_SYSKEYDOWN_RAW = 0x0104;
    private const uint WM_SYSKEYUP_RAW = 0x0105;
    private const uint WS_POPUP = 0x80000000;
    private const uint WS_EX_TOOLWINDOW = 0x00000080;
    private const uint WS_EX_NOACTIVATE = 0x08000000;
    private const string RAW_WND_CLASS = "KeycatRawInputWindow";

    /* 采集来源，用于分别计数 */
    private const int SRC_HOOK = 0;
    private const int SRC_POLL = 1;
    private const int SRC_RAW = 2;

    private delegate IntPtr LowLevelKeyboardProc(int nCode, IntPtr wParam, IntPtr lParam);
    private delegate IntPtr WndProc(IntPtr hWnd, uint uMsg, IntPtr wParam, IntPtr lParam);

    [StructLayout(LayoutKind.Sequential)]
    private struct KBDLLHOOKSTRUCT
    {
        public uint vkCode;
        public uint scanCode;
        public uint flags;
        public uint time;
        public IntPtr dwExtraInfo;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct MSG
    {
        public IntPtr hwnd;
        public uint message;
        public IntPtr wParam;
        public IntPtr lParam;
        public uint time;
        public int ptX;
        public int ptY;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct POINT
    {
        public int X;
        public int Y;
    }

    /* ---- Raw Input 结构 ---- */
    [StructLayout(LayoutKind.Sequential)]
    private struct RAWINPUTDEVICE
    {
        public ushort usUsagePage;
        public ushort usUsage;
        public uint dwFlags;
        public IntPtr hwndTarget;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct RAWINPUTHEADER
    {
        public uint dwType;
        public uint dwSize;
        public IntPtr hDevice;
        public IntPtr wParam;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct RAWKEYBOARD
    {
        public ushort MakeCode;
        public ushort Flags;
        public ushort Reserved;
        public ushort VKey;
        public uint Message;
        public uint ExtraInformation;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct RAWINPUT
    {
        public RAWINPUTHEADER header;
        public RAWKEYBOARD keyboard;
    }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct WNDCLASS
    {
        public uint style;
        public WndProc lpfnWndProc;
        public int cbClsExtra;
        public int cbWndExtra;
        public IntPtr hInstance;
        public IntPtr hIcon;
        public IntPtr hCursor;
        public IntPtr hbrBackground;
        public string lpszMenuName;
        public string lpszClassName;
    }

    /* ---- Win32 ---- */
    [DllImport("user32.dll", SetLastError = true)]
    private static extern IntPtr SetWindowsHookEx(int idHook, LowLevelKeyboardProc lpfn, IntPtr hMod, uint dwThreadId);

    [DllImport("user32.dll", SetLastError = true)]
    private static extern bool UnhookWindowsHookEx(IntPtr hhk);

    [DllImport("user32.dll")]
    private static extern IntPtr CallNextHookEx(IntPtr hhk, int nCode, IntPtr wParam, IntPtr lParam);

    [DllImport("user32.dll")]
    private static extern int GetMessage(out MSG lpMsg, IntPtr hWnd, uint wMsgFilterMin, uint wMsgFilterMax);

    /* 关键：装钩子前先调它，强制当前线程建立消息队列。
     * 少了这一步，SetWindowsHookEx 会返回成功但永不回调。 */
    [DllImport("user32.dll")]
    private static extern bool PeekMessage(out MSG lpMsg, IntPtr hWnd, uint wMsgFilterMin, uint wMsgFilterMax, uint wRemoveMsg);

    [DllImport("user32.dll")]
    private static extern bool TranslateMessage(ref MSG lpMsg);

    [DllImport("user32.dll")]
    private static extern IntPtr DispatchMessage(ref MSG lpMsg);

    [DllImport("kernel32.dll", CharSet = CharSet.Auto)]
    private static extern IntPtr GetModuleHandle(string lpModuleName);

    [DllImport("user32.dll")]
    private static extern short GetAsyncKeyState(int vKey);

    [DllImport("user32.dll")]
    private static extern bool GetCursorPos(out POINT p);

    [DllImport("user32.dll")]
    private static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, UIntPtr dwExtraInfo);

    [DllImport("user32.dll", SetLastError = true)]
    private static extern bool RegisterRawInputDevices(RAWINPUTDEVICE[] pRawInputDevices, uint uiNumDevices, uint cbSize);

    [DllImport("user32.dll", SetLastError = true)]
    private static extern uint GetRawInputData(IntPtr hRawInput, uint uiCommand, IntPtr pData,
                                               ref uint pcbSize, uint cbSizeHeader);

    [DllImport("user32.dll", EntryPoint = "RegisterClassW", SetLastError = true, CharSet = CharSet.Unicode)]
    private static extern ushort RegisterClass(ref WNDCLASS lpWndClass);

    [DllImport("user32.dll", EntryPoint = "CreateWindowExW", SetLastError = true, CharSet = CharSet.Unicode)]
    private static extern IntPtr CreateWindowEx(uint dwExStyle, string lpClassName, string lpWindowName,
        uint dwStyle, int x, int y, int nWidth, int nHeight, IntPtr hWndParent, IntPtr hMenu,
        IntPtr hInstance, IntPtr lpParam);

    [DllImport("user32.dll", EntryPoint = "DefWindowProcW")]
    private static extern IntPtr DefWindowProc(IntPtr hWnd, uint uMsg, IntPtr wParam, IntPtr lParam);

    [DllImport("kernel32.dll")]
    private static extern IntPtr GetCurrentProcess();

    [DllImport("kernel32.dll")]
    private static extern IntPtr GetCurrentThread();

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool SetPriorityClass(IntPtr hProcess, uint dwPriorityClass);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool SetThreadPriority(IntPtr hThread, int nPriority);

    [StructLayout(LayoutKind.Sequential)]
    private struct PROCESS_POWER_THROTTLING_STATE
    {
        public uint Version;
        public uint ControlMask;
        public uint StateMask;
    }

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool SetProcessInformation(IntPtr hProcess, int ProcessInformationClass,
                                                     ref PROCESS_POWER_THROTTLING_STATE s, uint nSize);

    private const uint ABOVE_NORMAL_PRIORITY_CLASS = 0x00008000;
    private const int THREAD_PRIORITY_HIGHEST = 2;
    private const int ProcessPowerThrottling = 4;
    private const uint PROCESS_POWER_THROTTLING_EXECUTION_SPEED = 0x1;

    /* 轮询只覆盖「能画成键帽」的键，控制开销。
     * 约 110 个键 × 每 20ms 一轮 ≈ 5500 次调用/秒。 */
    private static readonly int[] KEYS = BuildKeyList();

    private static int[] BuildKeyList()
    {
        var list = new System.Collections.Generic.List<int>();
        for (int vk = 0x41; vk <= 0x5A; vk++) list.Add(vk);   // A-Z
        for (int vk = 0x30; vk <= 0x39; vk++) list.Add(vk);   // 主键盘数字
        for (int vk = 0x60; vk <= 0x69; vk++) list.Add(vk);   // 小键盘数字
        for (int vk = 0x70; vk <= 0x87; vk++) list.Add(vk);   // F1-F24
        int[] extra = {
            0x08, 0x09, 0x0D, 0x10, 0x11, 0x12, 0x14, 0x1B, 0x20,
            0x21, 0x22, 0x23, 0x24, 0x25, 0x26, 0x27, 0x28, 0x2C, 0x2D, 0x2E,
            0x5B, 0x5C, 0x5D,
            0x6A, 0x6B, 0x6D, 0x6E, 0x6F,
            0x90, 0x91,
            0xBA, 0xBB, 0xBC, 0xBD, 0xBE, 0xBF, 0xC0, 0xDB, 0xDC, 0xDD, 0xDE,
        };
        foreach (int vk in extra) list.Add(vk);
        return list.ToArray();
    }

    private static readonly ConcurrentQueue<string> Q = new ConcurrentQueue<string>();
    private static StreamWriter _out;
    private static volatile bool _running = true;
    private static long _keyCount = 0;
    private static long _pollCount = 0;
    private static long _hookKeyCount = 0;
    private static long _pollKeyCount = 0;
    private static long _rawKeyCount = 0;
    private static long _rawMsgCount = 0;

    /* v2：去重【前】的「输入真的到了」计数，以及被去重吞掉 / 被过滤掉的计数。
     * 少了它们就无法区分「输入源被掐断」和「输入到了但被去重吞掉」。 */
    private static long _hookHit = 0;
    private static long _pollHit = 0;
    private static long _rawHit = 0;
    private static long _rawSkip = 0;
    private static long _dedup = 0;

    private static long _cursorMoves = 0;
    private static int _cursorX = -1;
    private static int _cursorY = -1;
    private static readonly long[] _lastEmit = new long[256];
    private static readonly long[] _lastUpEmit = new long[256];

    /* v2：去重用单调时钟（QPC），不用 DateTime.UtcNow。
     * 墙上时钟会被 NTP 校时 / 休眠唤醒 / 手工改时间拨动；一旦回拨，
     * _lastEmit 里会留下「未来」时间戳，now - prev 变负数，该键会被
     * 60ms 去重判定永久吞掉 —— 表现为每个键只能成功一次、之后全程静默。 */
    private static readonly long DEDUP_WINDOW = Stopwatch.Frequency * 60 / 1000;

    private static LowLevelKeyboardProc _proc;
    private static WndProc _wndProc;
    private static IntPtr _hook = IntPtr.Zero;
    private static IntPtr _rawHwnd = IntPtr.Zero;

    /* 三条采集路径都往这里报；同一个键 60ms 内只算一次，避免一次按键飞两颗键帽。
     * v2：先记 hit（与去重结果无关）→ 再去重 → 最后才记实际产出。
     *     这样 rawkeys=0 不再能误读成「Raw Input 没工作」。 */
    private static void Emit(int vk, int scan, int src)
    {
        if (vk < 0 || vk > 255) return;

        if (src == SRC_HOOK) Interlocked.Increment(ref _hookHit);
        else if (src == SRC_POLL) Interlocked.Increment(ref _pollHit);
        else Interlocked.Increment(ref _rawHit);

        long now = Stopwatch.GetTimestamp();
        long prev = Interlocked.Read(ref _lastEmit[vk]);
        /* prev==0 = 这个键从没报过；now<=prev = 时钟异常/回拨，自愈并放行。
         * 两种情况都不去重，避免把键永久锁死。 */
        if (prev != 0 && now > prev && now - prev < DEDUP_WINDOW)
        {
            Interlocked.Increment(ref _dedup);
            return;
        }
        Interlocked.Exchange(ref _lastEmit[vk], now);

        Interlocked.Increment(ref _keyCount);
        if (src == SRC_HOOK) Interlocked.Increment(ref _hookKeyCount);
        else if (src == SRC_POLL) Interlocked.Increment(ref _pollKeyCount);
        else Interlocked.Increment(ref _rawKeyCount);

        Q.Enqueue("k " + vk.ToString(CultureInfo.InvariantCulture)
                  + " " + scan.ToString(CultureInfo.InvariantCulture));
    }

    /* keyup 不参与按键计数，只给渲染层释放按住状态；单独做短去重，
     * 防止钩子/Raw Input/轮询同时报同一个 up。 */
    private static void EmitUp(int vk, int scan, int src)
    {
        if (vk < 0 || vk > 255) return;
        long now = Stopwatch.GetTimestamp();
        long prev = Interlocked.Read(ref _lastUpEmit[vk]);
        if (prev != 0 && now > prev && now - prev < DEDUP_WINDOW / 2) return;
        Interlocked.Exchange(ref _lastUpEmit[vk], now);
        Q.Enqueue("u " + vk.ToString(CultureInfo.InvariantCulture)
                  + " " + scan.ToString(CultureInfo.InvariantCulture));
    }

    private static void Write(string line) { Q.Enqueue(line); }

    /* ---------------- 路径 A 的回调：只入队，必须快进快出 ---------------- */
    private static IntPtr OnKey(int nCode, IntPtr wParam, IntPtr lParam)
    {
        if (nCode >= 0)
        {
            int msg = wParam.ToInt32();
            if (msg == WM_KEYDOWN || msg == WM_SYSKEYDOWN)
            {
                try
                {
                    KBDLLHOOKSTRUCT k = (KBDLLHOOKSTRUCT)Marshal.PtrToStructure(lParam, typeof(KBDLLHOOKSTRUCT));
                    Emit((int)(k.vkCode & 0xFF), (int)(k.scanCode & 0xFF), SRC_HOOK);
                }
                catch { }
            }
            else if (msg == WM_KEYUP || msg == WM_SYSKEYUP)
            {
                try
                {
                    KBDLLHOOKSTRUCT k = (KBDLLHOOKSTRUCT)Marshal.PtrToStructure(lParam, typeof(KBDLLHOOKSTRUCT));
                    EmitUp((int)(k.vkCode & 0xFF), (int)(k.scanCode & 0xFF), SRC_HOOK);
                }
                catch { }
            }
        }
        return CallNextHookEx(IntPtr.Zero, nCode, wParam, lParam);
    }

    /* ---------------- 路径 C：处理 WM_INPUT ---------------- */
    private static void OnRawInput(IntPtr hRawInput)
    {
        uint size = 0;
        uint headerSize = (uint)Marshal.SizeOf(typeof(RAWINPUTHEADER));
        uint structSize = (uint)Marshal.SizeOf(typeof(RAWINPUT));
        // 第一次调用只问大小
        if (GetRawInputData(hRawInput, RID_INPUT, IntPtr.Zero, ref size, headerSize) != 0)
        {
            Interlocked.Increment(ref _rawSkip);
            return;
        }
        if (size < structSize || size > 4096)
        {
            Interlocked.Increment(ref _rawSkip);
            return;
        }

        IntPtr buf = Marshal.AllocHGlobal((int)size);
        try
        {
            if (GetRawInputData(hRawInput, RID_INPUT, buf, ref size, headerSize) != size)
            {
                Interlocked.Increment(ref _rawSkip);
                return;
            }
            RAWINPUT ri = (RAWINPUT)Marshal.PtrToStructure(buf, typeof(RAWINPUT));
            if (ri.header.dwType != RIM_TYPEKEYBOARD)
            {
                Interlocked.Increment(ref _rawSkip);
                return;
            }

            RAWKEYBOARD k = ri.keyboard;
            int vk = k.VKey & 0xFF;
            if (vk == 0xFF)
            {
                Interlocked.Increment(ref _rawSkip);   // 部分媒体键是「假键」
                return;
            }
            if (k.Message == WM_KEYUP_RAW || k.Message == WM_SYSKEYUP_RAW)
            {
                EmitUp(vk, k.MakeCode & 0xFF, SRC_RAW);
                return;
            }
            if (k.Message != WM_KEYDOWN_RAW && k.Message != WM_SYSKEYDOWN_RAW)
            {
                Interlocked.Increment(ref _rawSkip);
                return;
            }
            Emit(vk, k.MakeCode & 0xFF, SRC_RAW);
        }
        catch
        {
            Interlocked.Increment(ref _rawSkip);
        }
        finally { Marshal.FreeHGlobal(buf); }
    }

    private static IntPtr RawWndProc(IntPtr hWnd, uint uMsg, IntPtr wParam, IntPtr lParam)
    {
        if (uMsg == WM_INPUT)
        {
            Interlocked.Increment(ref _rawMsgCount);
            try { OnRawInput(lParam); } catch { }
            return IntPtr.Zero;
        }
        return DefWindowProc(hWnd, uMsg, wParam, lParam);
    }

    /* ---------------- 唯一的写盘线程 ---------------- */
    private static void WriterLoop()
    {
        StringBuilder sb = new StringBuilder();
        while (_running)
        {
            Thread.Sleep(20);
            string line;
            bool any = false;
            while (Q.TryDequeue(out line))
            {
                sb.Append(line).Append('\n');
                any = true;
            }
            if (!any) continue;
            try
            {
                _out.Write(sb.ToString());
                _out.Flush();
            }
            catch
            {
                // 输出文件写不进去（父进程没了 / 文件被删）→ 自己退出
                Environment.Exit(0);
            }
            sb.Length = 0;
        }
    }

    /* ---------------- 关掉 Windows 的后台节流 ---------------- */
    private static void DefeatThrottling()
    {
        try
        {
            PROCESS_POWER_THROTTLING_STATE st;
            st.Version = 1;
            st.ControlMask = PROCESS_POWER_THROTTLING_EXECUTION_SPEED;
            st.StateMask = 0;   // 0 = 不节流
            SetProcessInformation(GetCurrentProcess(), ProcessPowerThrottling, ref st,
                                  (uint)Marshal.SizeOf(typeof(PROCESS_POWER_THROTTLING_STATE)));
        }
        catch { }
        try { SetPriorityClass(GetCurrentProcess(), ABOVE_NORMAL_PRIORITY_CLASS); } catch { }
        try { SetThreadPriority(GetCurrentThread(), THREAD_PRIORITY_HIGHEST); } catch { }
    }

    /* ---------------- 路径 A：低级键盘钩子 ----------------
     * 注意：这里【不再】自动重装。实测 #rehook 16 次全无效，且
     * 「钩子装上之后 stop/start」正是早期把好钩子弄坏的原因。
     * 钩子死了就让它死，Raw Input 与轮询会顶上。 */
    private static void HookThreadMain()
    {
        Write("#thread");

        // 先把消息队列建出来，再装钩子 —— 顺序不能反
        MSG dummy;
        PeekMessage(out dummy, IntPtr.Zero, 0, 0, 0);

        DefeatThrottling();

        _proc = OnKey;
        _hook = SetWindowsHookEx(WH_KEYBOARD_LL, _proc, GetModuleHandle(null), 0);
        if (_hook == IntPtr.Zero)
        {
            int err = Marshal.GetLastWin32Error();
            Write("#error SetWindowsHookEx 失败 Win32=" + err + " "
                  + new System.ComponentModel.Win32Exception(err).Message);
            return;
        }
        Write("#hooked");

        MSG msg;
        while (GetMessage(out msg, IntPtr.Zero, 0, 0) > 0)
        {
            TranslateMessage(ref msg);
            DispatchMessage(ref msg);
        }
    }

    /* ---------------- 路径 C：Raw Input ----------------
     * 建一个隐藏的顶层窗口当 hwndTarget，注册 RIDEV_INPUTSINK，
     * 这样即使窗口不在前台也能收到 WM_INPUT（桌宠恰恰需要这个）。
     * 不用 message-only 窗口：部分系统上它收不到 WM_INPUT，隐藏顶层窗口最稳。 */
    private static void RawThreadMain()
    {
        Write("#raw-thread");

        MSG dummy;
        PeekMessage(out dummy, IntPtr.Zero, 0, 0, 0);   // 先建消息队列
        DefeatThrottling();

        try
        {
            _wndProc = RawWndProc;   // 静态字段持有委托，防止被 GC 回收
            WNDCLASS wc = new WNDCLASS();
            wc.style = 0;
            wc.lpfnWndProc = _wndProc;
            wc.cbClsExtra = 0;
            wc.cbWndExtra = 0;
            wc.hInstance = GetModuleHandle(null);
            wc.hIcon = IntPtr.Zero;
            wc.hCursor = IntPtr.Zero;
            wc.hbrBackground = IntPtr.Zero;
            wc.lpszMenuName = null;
            wc.lpszClassName = RAW_WND_CLASS;

            if (RegisterClass(ref wc) == 0)
            {
                Write("#error RegisterClass 失败 Win32=" + Marshal.GetLastWin32Error());
                return;
            }

            _rawHwnd = CreateWindowEx(WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE,
                RAW_WND_CLASS, "", WS_POPUP,
                0, 0, 0, 0, IntPtr.Zero, IntPtr.Zero, GetModuleHandle(null), IntPtr.Zero);
            if (_rawHwnd == IntPtr.Zero)
            {
                Write("#error CreateWindowEx 失败 Win32=" + Marshal.GetLastWin32Error());
                return;
            }

            RAWINPUTDEVICE[] devices = new RAWINPUTDEVICE[1];
            devices[0].usUsagePage = 0x01;              // HID_USAGE_PAGE_GENERIC
            devices[0].usUsage = 0x06;                 // HID_USAGE_GENERIC_KEYBOARD
            devices[0].dwFlags = RIDEV_INPUTSINK;      // 关键：后台也收
            devices[0].hwndTarget = _rawHwnd;
            if (!RegisterRawInputDevices(devices, 1, (uint)Marshal.SizeOf(typeof(RAWINPUTDEVICE))))
            {
                Write("#error RegisterRawInputDevices 失败 Win32=" + Marshal.GetLastWin32Error());
                return;
            }
            Write("#raw on");

            MSG msg;
            while (_running && GetMessage(out msg, IntPtr.Zero, 0, 0) > 0)
            {
                TranslateMessage(ref msg);
                DispatchMessage(ref msg);
            }
        }
        catch (Exception ex)
        {
            Write("#error Raw Input 线程异常 " + ex.Message);
        }
    }

    /* ---------------- 路径 B：GetAsyncKeyState 轮询 ----------------
     * 不依赖钩子、消息循环、前台状态。 */
    private static void PollThreadMain()
    {
        DefeatThrottling();

        bool[] wasDown = new bool[256];
        Write("#poll");

        while (_running)
        {
            /* 光标位置是「这个进程能不能看见真实桌面」的试金石：
             * GetCursorPos 不像键盘钩子那样会被安全软件拦，
             * 只要它在跟着鼠标动，就说明进程在活动桌面上、读全局状态正常，
             * 那问题就只剩下「输入采集被拦」。 */
            POINT p;
            try
            {
                if (GetCursorPos(out p))
                {
                    if (p.X != _cursorX || p.Y != _cursorY)
                    {
                        _cursorX = p.X;
                        _cursorY = p.Y;
                        Interlocked.Increment(ref _cursorMoves);
                    }
                }
            }
            catch { }

            for (int i = 0; i < KEYS.Length; i++)
            {
                int vk = KEYS[i];
                short st;
                try { st = GetAsyncKeyState(vk); }
                catch { continue; }

                bool down = (st & 0x8000) != 0;        // 当前按着
                bool sinceLast = (st & 0x0001) != 0;   // 自上次查询以来被按过

                if (sinceLast || (down && !wasDown[vk])) Emit(vk, 0, SRC_POLL);
                if (!down && wasDown[vk]) EmitUp(vk, 0, SRC_POLL);
                wasDown[vk] = down;
            }
            Interlocked.Increment(ref _pollCount);
            Thread.Sleep(20);
        }
    }

    private static int Main(string[] args)
    {
        bool hookOnly = false;
        if (args.Length >= 1 && args[0] == "--hook-only")
        {
            hookOnly = true;
            string[] shifted = new string[args.Length - 1];
            Array.Copy(args, 1, shifted, 0, shifted.Length);
            args = shifted;
        }

        if (args.Length >= 1 && args[0] == "--tap")
        {
            byte vk = 0x10;   // 默认 Shift
            if (args.Length >= 2)
            {
                int v;
                if (int.TryParse(args[1], NumberStyles.Integer, CultureInfo.InvariantCulture, out v))
                    vk = (byte)v;
            }
            keybd_event(vk, 0, 0, UIntPtr.Zero);
            Thread.Sleep(35);
            keybd_event(vk, 0, KEYEVENTF_KEYUP, UIntPtr.Zero);
            return 0;
        }

        if (args.Length < 1)
        {
            Console.Error.WriteLine("usage: hookserver.exe [--hook-only] <outfile> [parentPid] | --tap <vk>");
            return 2;
        }

        int parentPid = 0;
        if (args.Length >= 2)
        {
            int.TryParse(args[1], NumberStyles.Integer, CultureInfo.InvariantCulture, out parentPid);
        }

        try
        {
            _out = new StreamWriter(
                new FileStream(args[0], FileMode.Create, FileAccess.Write, FileShare.ReadWrite),
                new UTF8Encoding(false));
        }
        catch (Exception ex)
        {
            Console.Error.WriteLine("open outfile failed: " + ex.Message);
            return 3;
        }

        Write("#started");
        Write("#build " + (hookOnly ? "hook-only-v1" : "mono-dedup-v2"));

        Thread w = new Thread(WriterLoop);
        w.IsBackground = true;
        w.Start();

        Thread hb = new Thread(delegate()
        {
            int n = 0;
            while (_running)
            {
                Thread.Sleep(2000);
                n += 2;

                if (parentPid > 0)
                {
                    try { System.Diagnostics.Process.GetProcessById(parentPid); }
                    catch { Environment.Exit(0); }   // 父进程没了就自杀
                }

                if (n % 10 == 0)
                {
                    Write("#alive " + n.ToString(CultureInfo.InvariantCulture)
                          + " keys=" + Interlocked.Read(ref _keyCount).ToString(CultureInfo.InvariantCulture)
                          + " hookkeys=" + Interlocked.Read(ref _hookKeyCount).ToString(CultureInfo.InvariantCulture)
                          + " pollkeys=" + Interlocked.Read(ref _pollKeyCount).ToString(CultureInfo.InvariantCulture)
                          + " rawkeys=" + Interlocked.Read(ref _rawKeyCount).ToString(CultureInfo.InvariantCulture)
                          + " rawmsg=" + Interlocked.Read(ref _rawMsgCount).ToString(CultureInfo.InvariantCulture)
                          + " hit=" + Interlocked.Read(ref _hookHit).ToString(CultureInfo.InvariantCulture)
                          + "/" + Interlocked.Read(ref _pollHit).ToString(CultureInfo.InvariantCulture)
                          + "/" + Interlocked.Read(ref _rawHit).ToString(CultureInfo.InvariantCulture)
                          + " skip=" + Interlocked.Read(ref _rawSkip).ToString(CultureInfo.InvariantCulture)
                          + " dedup=" + Interlocked.Read(ref _dedup).ToString(CultureInfo.InvariantCulture)
                          + " poll=" + Interlocked.Read(ref _pollCount).ToString(CultureInfo.InvariantCulture)
                          + " cursor=" + _cursorX.ToString(CultureInfo.InvariantCulture)
                          + "," + _cursorY.ToString(CultureInfo.InvariantCulture)
                          + " moves=" + Interlocked.Read(ref _cursorMoves).ToString(CultureInfo.InvariantCulture));
                }
            }
        });
        hb.IsBackground = true;
        hb.Start();

        Thread hookThread = new Thread(HookThreadMain);
        hookThread.IsBackground = true;
        hookThread.Start();

        if (hookOnly)
        {
            // BongoCat 兼容：只保留 WH_KEYBOARD_LL 专用线程，不启动 Raw Input/轮询。
            hookThread.Join();
            _running = false;
            return 0;
        }

        Thread rawThread = new Thread(RawThreadMain);
        rawThread.IsBackground = true;
        rawThread.Start();

        Thread pollThread = new Thread(PollThreadMain);
        pollThread.IsBackground = false;
        pollThread.Start();
        pollThread.Join();

        _running = false;
        Thread.Sleep(120);
        return 0;
    }
}
