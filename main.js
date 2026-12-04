/* Keycat 桌宠 · 主进程
 *
 * 安全优先的设计：
 *  · 默认「不」安装全局键盘钩子 —— 这是唯一会插进系统输入路径的东西
 *  · 瞳孔跟随鼠标用的是 screen.getCursorScreenPoint() 轮询，只读，零风险
 *  · 检测到全屏应用（游戏/视频）自动隐藏，避免盖在游戏上
 *  · 配置/日志放在系统 userData，安装目录只读也能正常跑
 */
const {
  app, BrowserWindow, Tray, Menu, ipcMain, screen, nativeImage, shell, dialog, clipboard,
} = require('electron');
const path = require('path');
const fs = require('fs');
const { spawn, execFileSync } = require('child_process');

/* ---------------- 关键：禁止后台降频 ----------------
 * 透明 + 置顶 + 无边框的窗口，在不被聚焦时 Chromium 会把它当作「被遮挡」，
 * 暂停动画和定时器 —— 表现就是「点一下才动，点别处就不动」。
 * 这几个开关专门解决这个。
 *
 * CalculateNativeWinOcclusion 是 Windows 上额外的一道坑：Chromium 会用窗口
 * 遮挡计算来判断「这个窗口用户看不见」，对全透明的置顶窗口经常误判成被遮挡，
 * 于是把页面的可见性改成 hidden、连带把渲染进程的合成和任务队列停掉。
 * 关掉它，前三个开关才真正生效。
 */
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.commandLine.appendSwitch('disable-background-timer-throttling');
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');

const W = 300;
const H = 380;
const MIN_W = 180;
const MIN_H = 240;

/* ---------------- 稳定数据目录 ----------------
 * 配置、日志、按键文件统一放到系统 userData。
 * 这样即使 Keycat 被安装到 Program Files（只读目录），也能正常保存；
 * 单实例锁 + 稳定 profile 也避免了旧方案“每次启动一个新 run-* 目录”的问题。
 */
const APP_DIR = path.dirname(process.execPath);
try { app.setName('Keycat'); } catch (_) {}

/* 稳定数据目录。
 * 注意：不要调用 app.getPath('userData')。
 * 本机联想管家的输入/文件防护会让 %APPDATA%\Keycat 的 mkdir 返回 EPERM，
 * 而 Electron 33 在该情况下会在原生层直接退出，连 JS catch 都来不及执行。
 * 这里先探测可写目录，失败就落到安装目录下的 userdata（便携目录本身可写）。 */
let DATA_DIR = path.join(APP_DIR, 'userdata');
let DATA_DIR_FALLBACK = '';
try {
  const roaming = process.env.APPDATA
    || path.join(require('os').homedir(), 'AppData', 'Roaming');
  const preferred = path.join(roaming, 'Keycat');
  fs.mkdirSync(preferred, { recursive: true });
  const probe = path.join(preferred, '.keycat-write-test');
  fs.writeFileSync(probe, '', 'utf8');
  fs.unlinkSync(probe);
  DATA_DIR = preferred;
} catch (e) {
  DATA_DIR_FALLBACK = e && e.message ? e.message : String(e);
  DATA_DIR = path.join(APP_DIR, 'userdata');
}
try { fs.mkdirSync(DATA_DIR, { recursive: true }); } catch (_) {}
try { app.setPath('userData', DATA_DIR); } catch (_) {}

const LOG_DIR = DATA_DIR;
const LOCK_PATH = path.join(DATA_DIR, 'keycat.lock');
const SHOW_REQUEST_PATH = path.join(DATA_DIR, 'keycat-show-request');
const PANEL_REQUEST_PATH = path.join(DATA_DIR, 'keycat-panel-request');
const LOCK_TOKEN = process.pid + '-' + Date.now();

/* 单实例锁必须在打开日志/配置之前获取：
 * 否则第二个实例会把第一个实例的 keycat.log 截断，诊断线索直接丢失。
 * 用文件锁而不是命名管道，受限环境也能工作；第二实例写 show-request 唤醒。 */
function isPidAlive(pid) {
  if (!pid) return false;
  try { process.kill(pid, 0); return true; }
  catch (e) { return e && e.code === 'EPERM'; }
}

/* 锁里只有 PID 不够：Windows 会复用 PID。
 * 必须确认这个 PID 现在仍是 Keycat.exe，否则旧锁会让新进程瞬间退出。 */
function isKeycatPid(pid) {
  if (!isPidAlive(pid)) return false;
  if (process.platform !== 'win32') return true;
  try {
    const out = execFileSync('tasklist', ['/FI', 'PID eq ' + pid, '/FO', 'CSV', '/NH'], {
      encoding: 'utf8', timeout: 2000, windowsHide: true,
    });
    return /keycat\.exe/i.test(out);
  } catch (_) {
    return true;
  }
}

function acquireFileLock() {
  const payload = JSON.stringify({ pid: process.pid, token: LOCK_TOKEN, at: Date.now() });
  try {
    const fd = fs.openSync(LOCK_PATH, 'wx');
    fs.writeFileSync(fd, payload, 'utf8');
    fs.closeSync(fd);
    return true;
  } catch (e) {
    if (!e || e.code !== 'EEXIST') return true; // 锁文件不可用时不阻塞启动
    try {
      const old = JSON.parse(fs.readFileSync(LOCK_PATH, 'utf8'));
      if (old && isKeycatPid(Number(old.pid))) return false;
    } catch (_) {}
    try { fs.unlinkSync(LOCK_PATH); } catch (_) {}
    try {
      const fd = fs.openSync(LOCK_PATH, 'wx');
      fs.writeFileSync(fd, payload, 'utf8');
      fs.closeSync(fd);
      return true;
    } catch (_) { return false; }
  }
}

function releaseFileLock() {
  try {
    const old = JSON.parse(fs.readFileSync(LOCK_PATH, 'utf8'));
    if (old && old.token === LOCK_TOKEN) fs.unlinkSync(LOCK_PATH);
  } catch (_) {}
}

const isPrimaryInstance = acquireFileLock();
if (!isPrimaryInstance) {
  // 第二次启动不创建窗口，只给已运行实例留一个“请显示”信号。
  try { fs.writeFileSync(SHOW_REQUEST_PATH, String(Date.now()), 'utf8'); } catch (_) {}
  if (process.argv.indexOf('--panel') >= 0) {
    try { fs.writeFileSync(PANEL_REQUEST_PATH, String(Date.now()), 'utf8'); } catch (_) {}
  }
  app.exit(0);
  return;
}
try { app.setAppUserModelId('com.keycat.pet'); } catch (_) {}
process.on('exit', releaseFileLock);

/* ---------------- 日志 ----------------
 * 两次教训：
 *  1) 钩子回调里不能做同步磁盘 I/O —— WH_KEYBOARD_LL 回调超过 LowLevelHooksTimeout
 *     （默认 300ms）会被 Windows 静默卸载。
 *  2) 也不能用 fs.appendFile + 回调复位标志位 —— 回调不回来就永久哑掉。
 * 所以用 WriteStream：write() 永不阻塞、也不依赖任何回调。
 */
let logBuf = [];
let logErr = null;
let logTimer = null;
let logStream = null;

/* 用 WriteStream 写日志（内部有缓冲，write() 永不阻塞）。 */
function openLogStream(file) {
  try {
    if (logStream) { try { logStream.end(); } catch (_) {} }
    logStream = fs.createWriteStream(file, { flags: 'w' });
    logStream.on('error', function (e) {
      logErr = e.message;
      if (file.indexOf('keycat.2.log') < 0) {
        try { openLogStream(path.join(LOG_DIR, 'keycat.2.log')); } catch (_) {}
      }
    });
    return true;
  } catch (e) {
    logErr = e.message;
    logStream = null;
    return false;
  }
}

function flushLog() {
  // WriteStream 自己会刷，这里留空（保留调用点）
}

function flushLogSync() {
  if (!logStream) return;
  try { logStream.end(); } catch (_) {}
}

function log() {
  const line = Array.prototype.map.call(arguments, function (a) {
    return typeof a === 'string' ? a : JSON.stringify(a);
  }).join(' ');
  if (logStream) {
    try { logStream.write(line + '\n'); } catch (_) {}
  }
  logBuf.push(line);
  if (logBuf.length > 500) logBuf.shift();
}

openLogStream(path.join(LOG_DIR, 'keycat.log'));
log('=== ' + new Date().toISOString() + ' 启动 ===');
log('[keycat] 数据目录=' + LOG_DIR);
if (DATA_DIR_FALLBACK) log('[keycat] 系统 userData 不可写，已回落便携目录：' + DATA_DIR_FALLBACK);

/* 从旧版“exe 旁边”的配置迁移一次；新目录已有配置时不覆盖。 */
function migrateLegacyConfig() {
  try {
    if (path.resolve(LOG_DIR) === path.resolve(APP_DIR)) return;
    const target = path.join(LOG_DIR, 'keycat-config.json');
    if (fs.existsSync(target)) return;
    const legacy = path.join(APP_DIR, 'keycat-config.json');
    if (!fs.existsSync(legacy)) return;
    fs.copyFileSync(legacy, target);
    log('[keycat] 已迁移旧配置：' + legacy + ' → ' + target);
  } catch (e) {
    log('[keycat] 旧配置迁移失败（不影响启动）：' + (e && e.message));
  }
}
migrateLegacyConfig();

/* ---------------- 配置 ---------------- */
const CFG_PATH = path.join(LOG_DIR, 'keycat-config.json');
let cfg = {
  hook: false,
  autoHideFullscreen: false,
  paused: false,
  scale: 1,
  variant: 'black',
  hookMode: 'hook-only',
  bounds: null,
};
try {
  if (fs.existsSync(CFG_PATH)) {
    // 必须去掉 BOM：PowerShell 的 Set-Content -Encoding UTF8 会加 BOM，
    // 带 BOM 的字符串 JSON.parse 会直接抛异常，配置就读不到了。
    const raw = fs.readFileSync(CFG_PATH, 'utf8').replace(/^\uFEFF/, '');
    Object.assign(cfg, JSON.parse(raw));
  }
} catch (e) { log('[keycat] 配置读取失败，用默认值：' + (e && e.message)); }
function saveCfg() {
  try {
    fs.mkdirSync(LOG_DIR, { recursive: true });
    // 先写临时文件再替换，避免进程崩溃/断电留下半个 JSON。
    const data = JSON.stringify(cfg, null, 2);
    const tmp = CFG_PATH + '.tmp';
    try {
      fs.writeFileSync(tmp, data, 'utf8');
      fs.renameSync(tmp, CFG_PATH);
    } catch (e) {
      try { fs.unlinkSync(tmp); } catch (_) {}
      fs.writeFileSync(CFG_PATH, data, 'utf8');
    }
  } catch (e) {
    log('[keycat] 配置保存失败：' + (e && e.message));
  }
}

let win = null;
let panelWin = null;
let tray = null;
let panelReqSeen = 0;
let hookRunning = false;
let hookKeyCount = 0;
let keyQueue = [];
let rendererKeyCount = 0;
let userHidden = false;
let clickThrough = false;
let paused = cfg.paused === true;
let boundsSaveTimer = null;
let trayRefresh = null;
let rendererRestartTimer = null;
let lastRendererRestartAt = 0;
let showRequestTimer = null;
let showReqSeen = 0;
let cursorTimer = null;
let lastCursorPoint = null;
let lastCursorSentAt = 0;
let fsTimer = null;
let hbTimer = null;
let hbSeq = 0;
let lastTock = Date.now();
let lastTockInfo = null;
let stallLoggedAt = 0;
let hookLastAt = 0;        // 钩子最近一次收到按键的时间
let statusTimer = null;

/* 真实按键时间戳：只用于自证日志（记录最近一次真实按键距今多久）。
 * 注意：不再有任何「假键 / 自动节奏」通道 —— 猫只在真实按键时飞键帽。 */
let lastRealKeyAt = Date.now();
let nativeKeyCount = 0;                 // 主进程内 uiohook 收到的键数（自证）
let nativeHookOn = false;               // 主进程内监听是否已装
let nativeHookTried = false;            // 只装一次，绝不 stop/start（文档 3.0c 教训）

/* ---------------- 输入健康诊断（只自证 + 引导，不改任何采集逻辑） ----------------
 * 用户反复遇到「点一下猫、再打字才有反应；切到别的窗口打字就没反应」。
 * 程序自己就能把这件事说清楚：按键送达渲染层那一刻，猫窗口是否 focus。
 *   · 收到过失焦按键        → 全局监听正常
 *   · 一个键都没有          → 监听被完全拦（安全软件 / Mac 未授权）
 *   · 键全在焦点内          → 上层输入保护按「前台窗口」过滤全局键盘输入
 * 结论写进日志和托盘菜单；点开菜单能一键复制白名单目录路径。
 * 纯 JS，Win / Mac 通用，Mac 上同样能区分「没授权」与「被拦截」。 */
let focusedKeyCount = 0;      // 猫窗口有焦点时送达渲染层的键
let unfocusedKeyCount = 0;    // 猫窗口失焦时送达渲染层的键（真正证明全局监听可用）
const bootAt = Date.now();

/* macOS 后端自证（第十五节后补）：光说"一个键都没收到"没用，
 * 要把「辅助功能授权没有 / 采集后端起没起来」直接写进诊断弹窗，
 * 对方不用翻日志就能自己判断卡在哪一步。 */
let macAxTrusted = null;      // null=非Mac或未知，true/false=辅助功能授权状态
let macBackendOn = false;     // mac-input.js 是否报告过 #mac on
let macBackendErr = '';       // mac-input.js 的 #mac error 原文（require/start 失败）

function inputDiag() {
  // Mac 授权状态实时刷一次：用户刚勾完还没重启时，弹窗也能反映最新状态
  if (process.platform === 'darwin') {
    try { macAxTrusted = require('electron').systemPreferences.isTrustedAccessibilityClient(false); } catch (_) {}
  }
  if (paused) {
    return {
      key: 'paused',
      label: '键盘监听诊断：反应已暂停',
      title: '猫的反应已暂停',
      detail: '你可以在托盘菜单里恢复反应。全局键盘监听本身不会被反复 stop/start。',
    };
  }
  if (!cfg.hook) {
    return {
      key: 'off',
      label: '键盘监听诊断：打字感应未开启',
      title: '打字感应未开启',
      detail: '当前没有安装全局键盘监听，所以只有在猫窗口里按键才会有反应。\n'
        + '托盘 →「打字感应（全局键盘）」勾上即可开启。',
    };
  }
  const total = nativeKeyCount + hookKeyCount;
  const upSec = Math.round((Date.now() - bootAt) / 1000);

  // 刚启动、用户还没打字：不误报「被拦」，等一等
  if (total === 0 && upSec < 45) {
    return {
      key: 'waiting',
      label: '键盘监听诊断：等待按键中…',
      title: '等待按键中',
      detail: '钩子已安装，启动才 ' + upSec + ' 秒，还没有收到按键。\n'
        + '随便打几个字后，这里会自动给出结论（点猫 / 别的窗口都试一下最准）。',
    };
  }

  /* 判「正常」必须满足：失焦键达到有意义的量（>=5）且占比不低（>=20%）。
   * 只按「出现过 1 条失焦回执」判定会被焦点切换瞬间的抖动骗过去 ——
   * 第十三轮日志里就有 3 条 focus=false 的瞬时回执，用户实测那些仍是点猫后打的。 */
  const delivered = focusedKeyCount + unfocusedKeyCount;
  const healthy = unfocusedKeyCount >= 5
    && delivered > 0
    && unfocusedKeyCount / delivered >= 0.2;

  if (healthy) {
    return {
      key: 'ok',
      label: '键盘监听诊断：正常（失焦也能收键）',
      title: '全局键盘监听正常',
      detail: '失焦状态下收到了 ' + unfocusedKeyCount + ' 个按键（占 '
        + Math.round(unfocusedKeyCount / delivered * 100) + '%），'
        + '说明在别的软件里打字时猫也会按真实键飞键帽。\n\n'
        + '焦点内=' + focusedKeyCount + '  失焦=' + unfocusedKeyCount,
    };
  }

  if (total === 0) {
    let detail;
    if (process.platform === 'darwin') {
      /* 直接把「授权没给 / 后端没起来」摆到台面上，不再只说一句泛泛的"被拦截"。
       * 注意：输入监控是 10.15 Catalina 才有的权限，10.14 Mojave 上没有这一项，
       * 早先的说明让 10.14 用户去找"输入监控"，本身就是误导。 */
      const ax = macAxTrusted === true ? '已勾选'
        : macAxTrusted === false ? '❌ 未勾选（最可能的原因）' : '未能读取';
      const be = macBackendErr ? '出错：' + macBackendErr
        : macBackendOn ? '已就绪，但收不到事件（多半是授权没生效，需完全退出重开）'
          : '未就绪（采集进程可能没起来）';
      detail = '钩子已安装，启动 ' + upSec + ' 秒内没有收到任何按键。\n\n'
        + '【Mac 自检】\n'
        + '辅助功能授权：' + ax + '\n'
        + '键盘采集后端：' + be + '\n\n'
        + '怎么办：\n'
        + '1) 菜单栏猫图标 →「Mac：辅助功能授权」→ 勾选 Keycat\n'
        + '2) 如果你是 macOS 10.14 或更早：到这里就够了，系统没有「输入监控」这一项，不用找。\n'
        + '   如果你是 macOS 10.15 或更新：再到「Mac：输入监控授权」把 Keycat 也勾上。\n'
        + '3) 完全退出 Keycat（菜单栏 → 退出）再重新打开，授权才生效\n'
        + '4) 若上面显示后端出错，把那行错误原文发给开发者即可';
    } else {
      detail = '钩子已安装，启动 ' + upSec + ' 秒内没有收到任何按键。\n\n'
        + '这不是程序 bug：用户态的全局键盘 API 被系统或上层输入保护拦掉了。\n'
        + 'Windows 请先确认是否有安全软件、反作弊驱动或远程控制组件在拦截；\n'
        + '信任区通常只影响文件扫描，不保证输入放行。';
    }
    return {
      key: 'blocked-all',
      label: '⚠ 键盘监听诊断：一个键都没收到',
      title: '全局键盘监听被完全拦截',
      detail: detail,
    };
  }

  return {
    key: 'focus-only',
    label: '⚠ 键盘监听诊断：只有点猫时才有反应',
    title: '全局键盘监听被按「前台窗口」过滤',
    detail: '共收到 ' + total + ' 个按键，其中失焦送达的只有 ' + unfocusedKeyCount
      + ' 个（焦点内 ' + focusedKeyCount + ' 个）。\n'
      + '也就是说：切到别的软件里打字，猫基本收不到键。\n\n'
      + '这不是程序 bug。某些安全软件、反作弊驱动或远程控制组件会：\n'
      + '  放行「前台窗口的输入」，拦截「后台进程的全局键盘读取」。\n'
      + '所有用户态键盘 API（低级钩子 / Raw Input / 轮询）通常都绕不过去，改代码无效。\n\n'
      + (process.platform === 'darwin'
        ? 'macOS：系统设置 → 隐私与安全性 → 辅助功能 / 输入监控 → 勾选 Keycat，然后重启。'
        : 'Windows：\n'
          + '  1) 先确认测试时不是通过向日葵/AweSun 等远程控制注入输入\n'
          + '  2) 再检查联想电脑管家、反作弊驱动（ACE / 完美世界等）是否在后台\n'
          + '  3) 信任区只影响文件扫描，不等于输入放行；需要逐个排除\n\n'
          + '如果所有用户态 API 都收不到，换 API 没有意义。'),
  };
}

/* ---------------- 全局键盘钩子（默认关） ----------------
 * 说明：这个功能会安装 WH_KEYBOARD_LL 钩子，属于系统级监听。
 * 杀毒软件可能拦截；钩子所在进程异常时也可能影响输入。
 * 所以做成「用户主动开启」，默认不开。
 *
 * ⚠ 实现方式：钩子跑在独立的 hookserver.exe 里，不放在 Electron 主进程。
 * 原因：uiohook-napi 在 Electron 主进程里装 WH_KEYBOARD_LL 是间歇性成功的
 * （同一份代码，一次启动自检三次全过，另一次启动三次全挂），失败时没有任何报错。
 * 而同一个 WH_KEYBOARD_LL 放进独立进程里一次就成，装失败还能把 Win32 错误码写出来。
 * 顺带的好处：钩子不再依赖 Electron 主线程的延迟，主进程再忙也不影响它。
 */

/* vkCode → KeyboardEvent.code 映射。
 * 用 vkCode 而不是扫描码：注入的按键 scanCode 是 0，只有 vkCode 可靠。 */
const VK_CODE = (function () {
  const M = {};
  for (let i = 0; i < 26; i++) M[0x41 + i] = 'Key' + String.fromCharCode(65 + i);
  for (let i = 0; i < 10; i++) M[0x30 + i] = 'Digit' + i;
  for (let i = 0; i < 10; i++) M[0x60 + i] = 'Numpad' + i;
  for (let i = 0; i < 24; i++) M[0x70 + i] = 'F' + (i + 1);
  Object.assign(M, {
    0x20: 'Space', 0x0D: 'Enter', 0x08: 'Backspace', 0x09: 'Tab', 0x1B: 'Escape',
    0x14: 'CapsLock',
    0x10: 'ShiftLeft', 0xA0: 'ShiftLeft', 0xA1: 'ShiftRight',
    0x11: 'ControlLeft', 0xA2: 'ControlLeft', 0xA3: 'ControlRight',
    0x12: 'AltLeft', 0xA4: 'AltLeft', 0xA5: 'AltRight',
    0x5B: 'MetaLeft', 0x5C: 'MetaRight',
    0xBD: 'Minus', 0xBB: 'Equal', 0xDB: 'BracketLeft', 0xDD: 'BracketRight',
    0xDC: 'Backslash', 0xBA: 'Semicolon', 0xDE: 'Quote', 0xC0: 'Backquote',
    0xBC: 'Comma', 0xBE: 'Period', 0xBF: 'Slash',
    0x6A: 'NumpadMultiply', 0x6B: 'NumpadAdd', 0x6D: 'NumpadSubtract',
    0x6E: 'NumpadDecimal', 0x6F: 'NumpadDivide',
    0x25: 'ArrowLeft', 0x26: 'ArrowUp', 0x27: 'ArrowRight', 0x28: 'ArrowDown',
    0x24: 'Home', 0x23: 'End', 0x21: 'PageUp', 0x22: 'PageDown',
    0x2D: 'Insert', 0x2E: 'Delete', 0x2C: 'PrintScreen',
    0x90: 'NumLock', 0x91: 'ScrollLock',
  });
  return M;
})();

/* ---------------- 统一按键入口 ----------------
 * 所有「真实按键」来源都从这里入队：主进程 uiohook / hookserver 文件通道 /
 * macOS CGEventTap 文件通道。60ms 内同一个 code 只算一次 —— 普通 Windows
 * 上 hookserver.exe 可能复活，会和主进程监听同时报同一个键，这里兜住。
 * 用单调时钟（process.hrtime.bigint）+ now > prev 自愈，绝不被系统时间回拨锁死
 * （v1/v2 C# 采集进程踩过的坑：墙上时钟回拨 → 该键被永久吞掉）。 */
const _lastPushAt = Object.create(null);
const _lastReleaseAt = Object.create(null);
function pushKey(code, src) {
  if (!code || paused) return false;
  const now = Number(process.hrtime.bigint() / 1000000n);
  const prev = _lastPushAt[code] || 0;
  if (prev && now > prev && now - prev < 60) return false;   // 去重；时钟异常自愈
  _lastPushAt[code] = now;
  keyQueue.push({ code: code, kind: 'down' });
  lastRealKeyAt = Date.now();
  if (src === 'native') nativeKeyCount++;
  return true;
}

/* keyup 与 keydown 共用一条有序队列；渲染层据此保持/释放爪子状态。
 * keyup 不改变“真实按键”计数，也不会触发任何系统输入。 */
function releaseKey(code, src) {
  if (!code) return false;
  const now = Number(process.hrtime.bigint() / 1000000n);
  const prev = _lastReleaseAt[code] || 0;
  if (prev && now > prev && now - prev < 30) return false;
  _lastReleaseAt[code] = now;
  keyQueue.push({ code: code, kind: 'up' });
  return true;
}

/* ---------------- 主进程内全局键盘监听（Windows 修复主路径） ----------------
 * 之前所有采集都跑在 hookserver.exe：无签名、现场 csc 编译、无窗口后台进程，
 * 容易被安全软件、反作弊驱动或远程控制组件按后台进程拦截。
 * 这里把监听直接装进 Keycat.exe 主进程：有可见窗口、完整 Windows 消息循环、
 * 进程信誉完全不同 —— 这是整套排查里唯一没试过的落点。
 *
 * 用 uiohook-napi：Windows=WH_KEYBOARD_LL、macOS=CGEventTap，同一套 API、
 * 同一张键码表（与 mac-input.js 逐字一致），所以 Windows 修法天然兼容 Mac。
 * ⚠ 只 start 一次，绝不 stop/start：文档 3.0c 实测 stop 后再 start 永久收不到键。
 * ⚠ 回调里只 push 队列、不做任何 I/O：WH_KEYBOARD_LL 回调超时会被系统静默卸载。
 * ⚠ 只在 win32 启用；macOS 仍走 mac-input.js 独立进程（CGEventTap 需授权，
 *    且已验证可用），不重复装第二个钩子。 */
function buildUiohookCodeMap(UiohookKey) {
  // 与 mac-input.js 的 DIRECT / CODE 表逐字一致，保证 Win/Mac 飞同一颗键帽。
  const DIRECT = {
    Space: 'Space', Enter: 'Enter', NumpadEnter: 'Enter', Backspace: 'Backspace',
    Tab: 'Tab', Escape: 'Escape', CapsLock: 'CapsLock',
    Shift: 'ShiftLeft', ShiftRight: 'ShiftRight',
    Ctrl: 'ControlLeft', CtrlRight: 'ControlRight',
    Alt: 'AltLeft', AltRight: 'AltRight',
    Meta: 'MetaLeft', MetaRight: 'MetaRight',
    Semicolon: 'Semicolon', Equal: 'Equal', Comma: 'Comma', Minus: 'Minus',
    Period: 'Period', Slash: 'Slash', Backquote: 'Backquote',
    BracketLeft: 'BracketLeft', BracketRight: 'BracketRight',
    Backslash: 'Backslash', Quote: 'Quote',
    ArrowLeft: 'ArrowLeft', ArrowUp: 'ArrowUp', ArrowRight: 'ArrowRight', ArrowDown: 'ArrowDown',
    Home: 'Home', End: 'End', PageUp: 'PageUp', PageDown: 'PageDown',
    Insert: 'Insert', Delete: 'Delete',
    NumLock: 'NumLock', ScrollLock: 'ScrollLock', PrintScreen: 'PrintScreen',
    NumpadMultiply: 'NumpadMultiply', NumpadAdd: 'NumpadAdd',
    NumpadSubtract: 'NumpadSubtract', NumpadDecimal: 'NumpadDecimal',
    NumpadDivide: 'NumpadDivide',
  };
  for (let i = 0; i <= 9; i++) DIRECT['Numpad' + i] = 'Numpad' + i;
  for (let i = 1; i <= 24; i++) DIRECT['F' + i] = 'F' + i;
  const CODE = {};
  for (const name of Object.keys(UiohookKey)) {
    const val = UiohookKey[name];
    if (/^[A-Z]$/.test(name)) CODE[val] = 'Key' + name;
    else if (/^[0-9]$/.test(name)) CODE[val] = 'Digit' + name;
    else if (DIRECT[name]) CODE[val] = DIRECT[name];
  }
  return CODE;
}

function startNativeHook() {
  if (nativeHookTried) return nativeHookOn;
  nativeHookTried = true;
  if (process.platform !== 'win32') return false;   // Mac 走 mac-input.js，不重复装
  let uiohook;
  try { uiohook = require('uiohook-napi'); }
  catch (e) {
    log('[keycat] 主进程监听加载失败 #native error require: ' + e.message);
    return false;
  }
  const CODE = buildUiohookCodeMap(uiohook.UiohookKey);
  uiohook.uIOhook.on('keydown', function (e) {
    if (!cfg.hook) return;            // 「打字感应」关掉时只静默，不 stop（stop 会永久弄坏钩子）
    const code = CODE[e.keycode];
    if (!code) return;
    const added = pushKey(code, 'native');
    if (added && nativeKeyCount <= 60) log('[keycat] 主进程按键 ' + code + ' (native)');
  });
  uiohook.uIOhook.on('keyup', function (e) {
    if (!cfg.hook) return;
    const code = CODE[e.keycode];
    if (code) releaseKey(code, 'native');
  });
  try {
    uiohook.uIOhook.start();
    nativeHookOn = true;
    log('[keycat] 主进程全局监听已启动 #native on（uiohook-napi / Keycat.exe）');
  } catch (e) {
    log('[keycat] 主进程全局监听启动失败 #native error start: ' + e.message);
  }
  return nativeHookOn;
}

let hookProc = null;
let hookFile = null;
let hookReadPos = 0;
let hookSeen = 0;
let hookServerReady = false;

function hookExePath() { return path.join(__dirname, 'hookserver.exe'); }
function macInputPath() { return path.join(__dirname, 'mac-input.js'); }

/* 采集后端按平台选，但上层完全共用同一套「文件协议 + 按键队列」：
 *   Windows → hookserver.exe（Raw Input / 钩子 / 轮询 三路）
 *   macOS   → mac-input.js  （uiohook-napi / CGEventTap）
 * 两边都往 hook-keys.txt 写，pollHookFile() 统一解析。
 * 这样一份 main.js 通吃两个平台，心跳/托盘/诊断不会再分叉。 */
function startHook() {
  if (hookRunning) return true;
  const isMac = process.platform === 'darwin';
  if (!isMac && !fs.existsSync(hookExePath())) {
    log('[keycat] 找不到钩子程序：' + hookExePath());
    return false;
  }
  if (isMac && !fs.existsSync(macInputPath())) {
    log('[keycat] 找不到 macOS 采集脚本：' + macInputPath());
    return false;
  }
  try {
    hookFile = path.join(LOG_DIR, 'hook-keys.txt');
    try { fs.writeFileSync(hookFile, ''); } catch (_) {}
    hookReadPos = 0;
    hookSeen = 0;
    hookServerReady = false;

    if (isMac) {
      /* ELECTRON_RUN_AS_NODE：复用 Electron 自带的 Node 运行时，
       * 用户不必另装 Node，也不必编译原生模块（prebuild 已在包里）。 */
      const env = Object.assign({}, process.env, { ELECTRON_RUN_AS_NODE: '1' });
      hookProc = spawn(process.execPath, [macInputPath(), hookFile, String(process.pid)],
        { stdio: 'ignore', windowsHide: true, env: env });
      log('[keycat] macOS 采集已启动（CGEventTap / uiohook-napi）pid=' + hookProc.pid);
      try {
        const trusted = require('electron').systemPreferences.isTrustedAccessibilityClient(false);
        macAxTrusted = trusted;
        log('[keycat] macOS 辅助功能授权=' + trusted);
        if (!trusted) log('[keycat] ⚠ 辅助功能未授权：请托盘 →「Mac：辅助功能授权」勾选 Keycat 后重启（10.14 只需这一项；10.15+ 才额外需要输入监控）');
      } catch (_) {}
    } else {
      const hookArgs = normalizeHookMode(cfg.hookMode) === 'hook-only'
        ? ['--hook-only', hookFile, String(process.pid)]
        : [hookFile, String(process.pid)];
      hookProc = spawn(hookExePath(), hookArgs,
        { stdio: 'ignore', windowsHide: true });
      log('[keycat] 钩子进程已启动 pid=' + hookProc.pid + ' 模式=' + normalizeHookMode(cfg.hookMode));
    }
    hookProc.on('error', function (e) { log('[keycat] 采集进程启动失败：' + e.message); });
    hookProc.on('exit', function (code) {
      log('[keycat] 采集进程退出 code=' + code);
      hookProc = null;
      hookRunning = false;
    });
    hookRunning = true;
    return true;
  } catch (e) {
    log('[keycat] 采集进程异常：' + e.message);
    return false;
  }
}

function stopHook() {
  if (!hookProc) { hookRunning = false; return; }
  try { hookProc.kill(); } catch (_) {}
  hookProc = null;
  hookRunning = false;
  log('[keycat] 钩子进程已停止');
}

/* 读钩子进程的输出文件。
 * 用文件而不是管道当通道：管道在某些环境里不可用，文件读写最稳，
 * 而且出问题时可以直接打开文件看，不用装调试器。 */
function pollHookFile() {
  if (!hookFile) return;
  let st;
  try { st = fs.statSync(hookFile); } catch (_) { return; }
  if (st.size <= hookReadPos) return;

  let buf;
  try {
    const fd = fs.openSync(hookFile, 'r');
    const want = st.size - hookReadPos;
    buf = Buffer.allocUnsafe(want);
    const n = fs.readSync(fd, buf, 0, want, hookReadPos);
    fs.closeSync(fd);
    if (n <= 0) return;
    buf = buf.slice(0, n);
  } catch (_) { return; }

  // 只处理完整的行，写到一半的留到下次
  const nl = buf.lastIndexOf(0x0A);
  if (nl < 0) return;
  const usable = buf.slice(0, nl + 1);
  hookReadPos += usable.length;

  const lines = usable.toString('utf8').split('\n');
  for (let i = 0; i < lines.length; i++) {
    const t = lines[i].trim();
    if (!t) continue;
    if (t.charAt(0) === '#') { onHookStatusLine(t); continue; }
    if (t.charAt(0) === 'k') {
      const parts = t.split(/\s+/);
      const vk = parseInt(parts[1], 10);
      if (!vk) continue;
      const code = VK_CODE[vk];
      hookKeyCount++;
      hookLastAt = Date.now();
      if (code) pushKey(code, 'file');
      if (hookSeen < 60) {
        hookSeen++;
        log('[keycat] 按键 vk=' + vk + ' -> ' + (code || '(未映射)') + ' (file)');
      }
      continue;
    }
    if (t.charAt(0) === 'u') {
      // 未来 hookserver/mac-input 可发 u <vk> 或 u <code>。
      const parts = t.split(/\s+/);
      const token = parts[1];
      const vk = parseInt(token, 10);
      if (vk) { if (VK_CODE[vk]) releaseKey(VK_CODE[vk], 'file'); }
      else if (token) releaseKey(token, 'file');
      continue;
    }
    if (t.charAt(0) === 'c') {
      // macOS 采集器直接给 KeyboardEvent.code，跳过 vkCode 映射
      const parts = t.split(/\s+/);
      const code = parts[1];
      if (!code) continue;
      hookKeyCount++;
      hookLastAt = Date.now();
      pushKey(code, 'file');
      if (hookSeen < 60) {
        hookSeen++;
        log('[keycat] 按键 ' + code + ' (mac)');
      }
      continue;
    }
  }
}

function onHookStatusLine(t) {
  if (t.indexOf('#started') === 0) {
    log('[keycat] 钩子进程就绪');
  } else if (t.indexOf('#hooked') === 0) {
    hookServerReady = true;
    log('[keycat] 钩子安装成功');
  } else if (t.indexOf('#poll') === 0) {
    log('[keycat] 按键轮询已启动（第二条采集路径）');
  } else if (t.indexOf('#raw on') === 0) {
    hookServerReady = true;
    log('[keycat] Raw Input 注册成功 ' + t);
  } else if (t.indexOf('#mac') === 0) {
    if (t.indexOf('#mac on') === 0) {
      hookServerReady = true;
      macBackendOn = true;
      log('[keycat] macOS 键盘监听已就绪 ' + t);
    } else if (t.indexOf('#mac error') === 0) {
      macBackendErr = t;                 // 弹窗直接显示，不必翻日志
      log('[keycat] ' + t);
    } else if (t.indexOf('#mac started') === 0) {
      log('[keycat] macOS 采集进程就绪');
    }
    // #mac alive 不写日志，免得刷屏
  } else if (t.indexOf('#error') === 0) {
    log('[keycat] ' + t);
  }
  // #alive 心跳不写日志，免得刷屏
}

/* 自检：让 hookserver 自己注入一个 Shift（不产生任何字符），
 * 看输出文件里会不会出现这个键。不需要用户打字就能判定整条链路通不通。 */
let selfTestCount = 0;
function hookSelfTest(tag, done) {
  if (!hookRunning) { if (done) done(-1); return; }
  const before = hookKeyCount;
  selfTestCount++;
  try {
    const p = spawn(hookExePath(), ['--tap', '16'], { stdio: 'ignore', windowsHide: true });
    p.on('error', function () {});
  } catch (_) {}
  setTimeout(function () {
    const got = hookKeyCount - before;
    log('[keycat] 钩子自检(' + tag + ') 注入 1 键 → 收到 ' + got + ' 键 '
      + (got > 0 ? '✓ 钩子链路正常' : '✗ 钩子收不到任何事件'));
    if (done) done(got);
  }, 900);
}

/* 说明：这里原本有一个 ensureHook()，启动时跑自检、不过就重启钩子进程。
 * 已删除 —— 自检的注入键在被 Electron 拉起时收不到（手动跑却能收到），
 * 假阴性会让它白重启钩子进程三次。
 * 现在钩子的存活由 hookserver.exe 自己负责（空闲 25 秒自动重装）。 */

/* ---------------- 窗口位置 / 多屏 / 缩放 ---------------- */
function normalizeVariant(value) {
  return value === 'gray' ? 'gray' : 'black';
}

function normalizeHookMode(value) {
  return value === 'full' ? 'full' : 'hook-only';
}

function normalizeScale(value) {
  const n = Number(value);
  return Number.isFinite(n) ? Math.min(1.6, Math.max(0.6, n)) : 1;
}

function clampBounds(bounds) {
  const src = bounds || {};
  let width = Math.round(Number(src.width) || W);
  let height = Math.round(Number(src.height) || H);
  width = Math.max(MIN_W, width);
  height = Math.max(MIN_H, height);
  const probe = {
    x: Number.isFinite(Number(src.x)) ? Math.round(Number(src.x)) : 0,
    y: Number.isFinite(Number(src.y)) ? Math.round(Number(src.y)) : 0,
    width: width,
    height: height,
  };
  const display = screen.getDisplayMatching(probe);
  const wa = display.workArea;
  width = Math.min(width, wa.width);
  height = Math.min(height, wa.height);
  const x = Math.min(Math.max(probe.x, wa.x), wa.x + wa.width - width);
  const y = Math.min(Math.max(probe.y, wa.y), wa.y + wa.height - height);
  return { x: Math.round(x), y: Math.round(y), width: Math.round(width), height: Math.round(height) };
}

function initialBounds() {
  if (cfg.bounds) return clampBounds(cfg.bounds);
  const scale = normalizeScale(cfg.scale);
  const width = Math.round(W * scale);
  const height = Math.round(H * scale);
  const wa = screen.getPrimaryDisplay().workArea;
  return clampBounds({
    x: wa.x + wa.width - width - 24,
    y: wa.y + wa.height - height - 24,
    width: width,
    height: height,
  });
}

function saveBounds(bounds) {
  if (!bounds) return;
  // 保存前必须夹回工作区：否则用户把猫拖到屏幕边缘后，
  // 下次启动会按越界坐标恢复，猫只露出一部分，看起来像“模型变小了”。
  const safe = clampBounds(bounds);
  cfg.bounds = {
    x: safe.x,
    y: safe.y,
    width: safe.width,
    height: safe.height,
  };
  if (boundsSaveTimer) clearTimeout(boundsSaveTimer);
  boundsSaveTimer = setTimeout(function () {
    boundsSaveTimer = null;
    saveCfg();
  }, 300);
}

function saveCurrentBounds() {
  // 只保存夹紧后的值，不在这里 setBounds。
  // 否则 move/resize 事件会在启动瞬间形成回环，把窗口反复放大。
  if (win && !win.isDestroyed()) saveBounds(win.getBounds());
}

function resetWindowPosition() {
  const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
  const wa = display.workArea;
  const current = win && !win.isDestroyed() ? win.getBounds() : initialBounds();
  const width = Math.min(current.width, wa.width);
  const height = Math.min(current.height, wa.height);
  const next = clampBounds({
    x: wa.x + wa.width - width - 24,
    y: wa.y + wa.height - height - 24,
    width: width,
    height: height,
  });
  cfg.bounds = next;
  saveCfg();
  if (win && !win.isDestroyed()) {
    userHidden = false;
    win.setBounds(next);
    win.showInactive();
  }
  log('[keycat] 窗口位置已重置');
}

function setWindowScale(value) {
  const scale = normalizeScale(value);
  const current = win && !win.isDestroyed() ? win.getBounds() : initialBounds();
  const width = Math.round(W * scale);
  const height = Math.round(H * scale);
  const next = clampBounds({
    x: current.x + current.width - width,
    y: current.y + current.height - height,
    width: width,
    height: height,
  });
  cfg.scale = scale;
  cfg.bounds = next;
  saveCfg();
  if (win && !win.isDestroyed()) {
    userHidden = false;
    win.setBounds(next);
    win.showInactive();
  }
  if (trayRefresh) trayRefresh();
  log('[keycat] 窗口大小=' + Math.round(scale * 100) + '%');
}

function setVariant(value) {
  const next = normalizeVariant(value);
  cfg.variant = next;
  saveCfg();
  if (win && !win.isDestroyed()) {
    try { win.webContents.send('keycat:variant', next); } catch (_) {}
  }
  if (trayRefresh) trayRefresh();
  log('[keycat] 皮肤=' + next);
}
function handleDisplayChange() {
  if (!win || win.isDestroyed()) return;
  const next = clampBounds(win.getBounds());
  win.setBounds(next);
  saveBounds(next);
  log('[keycat] 显示器变化，窗口已夹回工作区');
}

/* ---------------- 窗口 ---------------- */
function createWindow() {
  const bounds = initialBounds();

  win = new BrowserWindow({
    width: bounds.width,
    height: bounds.height,
    x: bounds.x,
    y: bounds.y,
    minWidth: MIN_W,
    minHeight: MIN_H,
    transparent: true,
    frame: false,
    resizable: true,
    movable: true,
    hasShadow: false,
    skipTaskbar: true,
    icon: path.join(__dirname, 'assets', 'icon.png'),
    fullscreenable: false,
    maximizable: false,
    minimizable: false,
    alwaysOnTop: true,
    show: false,
    acceptFirstMouse: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,
    },
  });

  win.setAlwaysOnTop(true, 'floating');
  try { win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true }); } catch (_) {}
  // 明确关掉 WebContents 级降频（webPreferences 里那个是渲染层参数，这里是运行时开关）
  try { win.webContents.setBackgroundThrottling(false); } catch (_) {}

  let shown = false;
  const reveal = function () {
    if (shown || !win || win.isDestroyed()) return;
    shown = true;
    // 桌宠启动/恢复都不抢当前窗口焦点；用户点猫时系统自然会激活它。
    try { win.showInactive(); } catch (_) { try { win.show(); } catch (_) {} }
  };
  win.once('ready-to-show', reveal);
  setTimeout(reveal, 3000);
  win.loadFile(path.join(__dirname, 'renderer', 'pet.html'));

  // 本地页面不需要任何外链导航/新窗口；以后加设置页也走 IPC，不放开网页权限。
  try {
    win.webContents.setWindowOpenHandler(function () { return { action: 'deny' }; });
  } catch (_) {}
  win.webContents.on('will-navigate', function (e, url) {
    if (String(url).indexOf('file://') !== 0) e.preventDefault();
  });

  let loaded = false;
  setTimeout(function () {
    if (loaded || !win || win.isDestroyed()) return;
    log('[keycat] 渲染进程 8 秒内未加载');
  }, 8000);

  win.webContents.on('did-finish-load', function () {
    loaded = true;
    lastRendererRestartAt = 0;
    log('[keycat] 界面加载完成');
    reveal();
    try { win.webContents.send('keycat:paused', paused); } catch (_) {}
    try { win.webContents.send('keycat:variant', normalizeVariant(cfg.variant)); } catch (_) {}
  });
  win.webContents.on('did-fail-load', function (_e, c, d) { log('[keycat] 加载失败 ' + c + ' ' + d); });
  win.webContents.on('render-process-gone', function (_e, d) {
    log('[keycat] 渲染进程退出 ' + JSON.stringify(d));
    if (Date.now() - lastRendererRestartAt < 8000) return;
    lastRendererRestartAt = Date.now();
    clearTimeout(rendererRestartTimer);
    rendererRestartTimer = setTimeout(function () {
      if (!win || win.isDestroyed()) {
        try { createWindow(); log('[keycat] 渲染进程已重建'); }
        catch (e) { log('[keycat] 重建渲染进程失败 ' + (e && e.message)); }
        return;
      }
      try { win.reload(); log('[keycat] 渲染进程已重载'); }
      catch (e) { log('[keycat] 重载渲染进程失败 ' + (e && e.message)); }
    }, 800);
  });
  win.on('unresponsive', function () { log('[keycat] 窗口无响应'); });

  win.on('move', saveCurrentBounds);
  win.on('resize', saveCurrentBounds);
  win.on('moved', saveCurrentBounds);
  win.on('close', saveCurrentBounds);
  win.on('closed', function () { win = null; });
}

/* ---------------- 全屏检测：游戏/视频时自动让路 ---------------- */
function checkFullscreen() {
  if (!cfg.autoHideFullscreen || !win || win.isDestroyed()) return;
  const d = screen.getDisplayMatching(win.getBounds());
  // 工作区和整个屏幕一样大 → 任务栏被盖住 → 大概率是全屏应用
  const full = d.bounds.width === d.workArea.width && d.bounds.height === d.workArea.height;
  try {
    if (full) {
      if (win.isVisible()) { win.hide(); log('[keycat] 检测到全屏应用，暂时隐藏'); }
    } else if (!userHidden && !win.isVisible()) {
      win.showInactive();
      log('[keycat] 全屏应用结束，恢复显示');
    }
  } catch (_) {}
}

/* ---------------- 暂停反应 ---------------- */
function setPaused(next) {
  paused = !!next;
  cfg.paused = paused;
  if (paused) keyQueue = [];
  saveCfg();
  if (win && !win.isDestroyed()) {
    try { win.webContents.send('keycat:paused', paused); } catch (_) {}
  }
  if (trayRefresh) trayRefresh();
  log('[keycat] 反应' + (paused ? '已暂停' : '已恢复'));
}

/* ---------------- 控制面板 ---------------- */
function getPanelState() {
  let d = { key: '?', label: '键盘监听诊断' };
  try { d = inputDiag(); } catch (_) {}
  return {
    visible: !!(win && !win.isDestroyed() && win.isVisible()),
    paused: paused,
    variant: normalizeVariant(cfg.variant),
    scale: normalizeScale(cfg.scale),
    clickThrough: clickThrough,
    hookRunning: !!hookRunning,
    platform: process.platform,
    diagKey: d.key,
    diagLabel: d.label,
  };
}

function sendPanelState() {
  if (!panelWin || panelWin.isDestroyed()) return;
  try { panelWin.webContents.send('keycat:panel-state', getPanelState()); } catch (_) {}
}

function openPanel() {
  if (panelWin && !panelWin.isDestroyed()) {
    try { panelWin.show(); panelWin.focus(); } catch (_) {}
    sendPanelState();
    return;
  }
  panelWin = new BrowserWindow({
    width: 468,
    height: 690,
    minWidth: 420,
    minHeight: 600,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    show: false,
    resizable: true,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: false,
    icon: path.join(__dirname, 'assets', 'icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  try { panelWin.setMenuBarVisibility(false); } catch (_) {}
  panelWin.loadFile(path.join(__dirname, 'renderer', 'panel.html'));
  panelWin.once('ready-to-show', function () {
    try { panelWin.show(); panelWin.focus(); } catch (_) {}
    sendPanelState();
  });
  panelWin.webContents.on('did-finish-load', sendPanelState);
  try {
    panelWin.webContents.setWindowOpenHandler(function () { return { action: 'deny' }; });
  } catch (_) {}
  panelWin.on('closed', function () { panelWin = null; });
}

function handlePanelAction(action, value) {
  switch (action) {
    case 'show-cat':
      if (win && !win.isDestroyed()) { userHidden = false; try { win.showInactive(); } catch (_) { win.show(); } }
      break;
    case 'hide-cat':
      if (win && !win.isDestroyed()) { userHidden = true; win.hide(); }
      break;
    case 'toggle-paused':
      setPaused(!paused);
      break;
    case 'toggle-clickthrough':
      clickThrough = !clickThrough;
      if (win && !win.isDestroyed()) win.setIgnoreMouseEvents(clickThrough, { forward: true });
      break;
    case 'set-variant':
      setVariant(value);
      break;
    case 'set-scale':
      setWindowScale(Number(value));
      break;
    case 'reset-position':
      resetWindowPosition();
      break;
    case 'open-logs':
      try { shell.openPath(LOG_DIR); } catch (_) {}
      break;
    case 'open-accessibility':
      try { shell.openExternal('x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility'); } catch (_) {}
      break;
    case 'open-input-monitoring':
      try { shell.openExternal('x-apple.systempreferences:com.apple.preference.security?Privacy_ListenEvent'); } catch (_) {}
      break;
    case 'quit':
      app.quit();
      return;
    case 'close-panel':
      if (panelWin && !panelWin.isDestroyed()) panelWin.close();
      return;
  }
  sendPanelState();
}

/* ---------------- 托盘 ---------------- */
function buildTray() {
  let icon = nativeImage.createFromPath(path.join(__dirname, 'assets', 'tray.png'));
  if (icon.isEmpty()) icon = nativeImage.createFromPath(path.join(__dirname, 'assets', 'icon.png'));
  tray = new Tray(icon.resize({ width: 18, height: 18 }));

  const refresh = function () {
    tray.setContextMenu(Menu.buildFromTemplate([
      { label: '打开控制面板', click: openPanel },
      { type: 'separator' },
      {
        label: '显示 / 隐藏',
        click: function () {
          if (!win) return;
          if (win.isVisible()) { userHidden = true; win.hide(); }
          else { userHidden = false; win.showInactive(); }
        },
      },
      {
        label: paused ? '恢复反应' : '暂停反应（猫仍陪着）',
        type: 'checkbox',
        checked: paused,
        click: function (item) { setPaused(item.checked); },
      },
      { type: 'separator' },
      {
        label: '打字感应（全局键盘，默认关）',
        type: 'checkbox',
        checked: cfg.hook,
        click: function (item) {
          if (item.checked) {
            dialog.showMessageBox({
              type: 'warning',
              message: '要开启「打字感应」吗？',
              detail: '它会安装一个系统级的键盘监听，用来在你在任何软件里打字时让猫动起来。\n\n'
                    + '· 只读取按键，不记录、不联网\n'
                    + '· 部分杀毒软件会拦截它\n'
                    + '· 极少数情况下可能影响键盘输入\n\n'
                    + '不开也完全能用：猫会跟着鼠标看。',
              buttons: ['取消', '我了解，开启'],
              defaultId: 0,
              cancelId: 0,
            }).then(function (r) {
              if (r.response !== 1) { cfg.hook = false; saveCfg(); refresh(); return; }
              cfg.hook = true; saveCfg();
              const ok = startHook();
              const nok = startNativeHook();   // Windows 主进程内监听（Mac 直接返回 false，不影响）
              log('[keycat] 开启打字感应 文件通道=' + ok + ' 主进程监听=' + nok);
              refresh();
              if (!ok && !nok) {
                dialog.showMessageBox({
                  type: 'warning',
                  message: '没能开启',
                  detail: '键盘监听启动失败，可能被安全软件拦截了。猫的其他功能不受影响。',
                  buttons: ['知道了'],
                });
              }
            });
          } else {
            cfg.hook = false; saveCfg();
            stopHook();
            refresh();
          }
        },
      },
      {
        label: '测试键盘监听（5 秒）',
        enabled: hookRunning || nativeHookOn,
        click: function () {
          // 注意：不要再弹「现在随便打几个字」的模态框 —— 它会抢走焦点，
          // 用户那 5 秒的按键全打到对话框上，反而测不出真实结果。
          const nb = nativeKeyCount, fb = hookKeyCount;
          log('[keycat] 开始 5 秒键盘监听自测（请在任意窗口打字）');
          setTimeout(function () {
            const nn = nativeKeyCount - nb, fn = hookKeyCount - fb;
            const total = nn + fn;
            log('[keycat] 5 秒自测结果 主进程=' + nn + ' 文件通道=' + fn);
            dialog.showMessageBox({
              type: total > 0 ? 'info' : 'warning',
              message: total > 0 ? '收到 ' + total + ' 次按键，正常' : '5 秒内没收到任何按键',
              detail: '主进程监听(Keycat.exe)：' + (nativeHookOn ? '已装' : '未装')
                + '  收到 ' + nn + ' 键\n'
                + '文件通道(hookserver)：' + (hookRunning ? '已启动' : '未启动')
                + '  收到 ' + fn + ' 键\n\n'
                + (total > 0
                  ? '哪条通道在涨，就说明那条在本机可用。猫会按你打的真实键飞键帽。'
                  : '两条通道都被拦了。常见原因是安全软件、反作弊驱动或远程控制组件\n'
                    + '按前台窗口过滤后台键盘读取；换用户态 API 通常无效。\n'
                    + '先确认是否在远程控制（向日葵/AweSun），再逐个排除安全/反作弊组件。'),
              buttons: ['知道了'],
            });
          }, 5000);
        },
      },
      {
        // 动态结论：不用做任何测试，程序自己把「只有点猫才动」的原因讲清楚
        label: (function () { try { return inputDiag().label; } catch (_) { return '键盘监听诊断'; } })(),
        click: function () {
          let d;
          try { d = inputDiag(); }
          catch (e) { d = { key: 'error', title: '诊断失败', detail: String(e && e.message || e) }; }
          const dir = APP_DIR;
          const isWin = process.platform === 'win32';
          const isMac = process.platform === 'darwin';
          dialog.showMessageBox({
            type: d.key === 'ok' ? 'info' : 'warning',
            message: d.title,
            detail: d.detail + '\n\n当前程序目录（加白名单用）：\n' + dir
              + '\n\n焦点内按键=' + focusedKeyCount + '  失焦按键=' + unfocusedKeyCount
              + '  主进程=' + nativeKeyCount + '  文件通道=' + hookKeyCount,
            buttons: isWin ? ['复制白名单路径', '知道了'] : isMac ? ['打开辅助功能设置', '知道了'] : ['知道了'],
            defaultId: isWin ? 1 : 0,
            cancelId: isWin ? 1 : 0,
          }).then(function (r) {
            if (isWin && r.response === 0) {
              try { clipboard.writeText(dir); log('[keycat] 已复制白名单路径 ' + dir); } catch (_) {}
            }
            if (isMac && r.response === 0) {
              try { shell.openExternal('x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility'); } catch (_) {}
            }
          });
        },
      },
      { type: 'separator' },
      {
        label: '采集模式（重启生效）',
        submenu: [
          {
            label: 'BongoCat 兼容：仅低级钩子',
            type: 'radio',
            checked: normalizeHookMode(cfg.hookMode) === 'hook-only',
            click: function () { cfg.hookMode = 'hook-only'; saveCfg(); refresh(); log('[keycat] 采集模式改为 hook-only（重启生效）'); },
          },
          {
            label: '兼容：钩子 + Raw Input + 轮询',
            type: 'radio',
            checked: normalizeHookMode(cfg.hookMode) === 'full',
            click: function () { cfg.hookMode = 'full'; saveCfg(); refresh(); log('[keycat] 采集模式改为 full（重启生效）'); },
          },
        ],
      },
      {
        label: '全屏应用时自动隐藏',
        type: 'checkbox',
        checked: cfg.autoHideFullscreen,
        click: function (item) { cfg.autoHideFullscreen = item.checked; saveCfg(); refresh(); },
      },
      {
        label: '鼠标穿透（点到下面的窗口）',
        type: 'checkbox',
        checked: clickThrough,
        click: function (item) {
          clickThrough = item.checked;
          if (win) win.setIgnoreMouseEvents(item.checked, { forward: true });
        },
      },
      {
        label: '大小',
        submenu: [
          { label: '80%', type: 'radio', checked: Math.abs(normalizeScale(cfg.scale) - 0.8) < 0.01, click: function () { setWindowScale(0.8); } },
          { label: '100%', type: 'radio', checked: Math.abs(normalizeScale(cfg.scale) - 1) < 0.01, click: function () { setWindowScale(1); } },
          { label: '120%', type: 'radio', checked: Math.abs(normalizeScale(cfg.scale) - 1.2) < 0.01, click: function () { setWindowScale(1.2); } },
          { label: '150%', type: 'radio', checked: Math.abs(normalizeScale(cfg.scale) - 1.5) < 0.01, click: function () { setWindowScale(1.5); } },
        ],
      },
      {
        label: '皮肤',
        submenu: [
          { label: '黑猫', type: 'radio', checked: normalizeVariant(cfg.variant) === 'black', click: function () { setVariant('black'); } },
          { label: '果果（灰猫）', type: 'radio', checked: normalizeVariant(cfg.variant) === 'gray', click: function () { setVariant('gray'); } },
        ],
      },
      { label: '重置位置', click: resetWindowPosition },
      { label: '打开日志目录', click: function () { try { shell.openPath(LOG_DIR); } catch (_) {} } },
      { type: 'separator' },
      {
        label: '开机自启',
        type: 'checkbox',
        checked: app.getLoginItemSettings().openAtLogin,
        click: function (item) {
          try {
            const args = process.platform === 'win32' ? ['--no-sandbox', '--disable-gpu'] : [];
            app.setLoginItemSettings({ openAtLogin: item.checked, args: args });
          } catch (e) {
            log('[keycat] 开机自启设置失败：' + (e && e.message));
          }
          refresh();
        },
      },
      {
        label: 'Mac：辅助功能授权',
        visible: process.platform === 'darwin',
        click: function () {
          shell.openExternal('x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility');
        },
      },
      {
        label: 'Mac：输入监控授权',
        visible: process.platform === 'darwin',
        click: function () {
          shell.openExternal('x-apple.systempreferences:com.apple.preference.security?Privacy_ListenEvent');
        },
      },
      {
        label: 'Mac：隐私与安全性（总览）',
        visible: process.platform === 'darwin',
        click: function () {
          shell.openExternal('x-apple.systempreferences:com.apple.preference.security');
        },
      },
      { type: 'separator' },
      { label: '退出', click: function () { app.quit(); } },
    ]));
  };

  trayRefresh = refresh;
  refresh();
  tray.on('right-click', function () {
    refresh();
    try { tray.setToolTip('Keycat · ' + inputDiag().label); } catch (_) {}
  });
  tray.on('click', function () {
    if (!win) return;
    if (win.isVisible()) { userHidden = true; win.hide(); } else { userHidden = false; win.showInactive(); }
  });
  try { tray.setToolTip('Keycat · ' + inputDiag().label); } catch (_) {}
}

/* ---------------- 生命周期 ---------------- */
process.on('uncaughtException', function (e) { log('[keycat] 未捕获异常 ' + (e && e.stack || e)); });
process.on('unhandledRejection', function (e) { log('[keycat] 未处理拒绝 ' + (e && e.stack || e)); });

app.whenReady().then(function () {
  if (!isPrimaryInstance) return;
  log('[keycat] whenReady');
  if (process.platform === 'darwin' && app.dock) app.dock.hide();

  /* macOS 首次启动主动弹系统辅助功能授权窗口。
   * 这不是测试，也不是自动授权；只是把用户从“找系统设置”里省出来。
   * 10.14 只有辅助功能；10.15+ 还需要输入监控。 */
  if (process.platform === 'darwin') {
    try {
      const sp = require('electron').systemPreferences;
      macAxTrusted = sp.isTrustedAccessibilityClient(true);
      log('[keycat] macOS 启动时辅助功能授权=' + macAxTrusted);
    } catch (e) {
      log('[keycat] macOS 辅助功能授权提示失败：' + (e && e.message));
    }
  }

  try { createWindow(); log('[keycat] 窗口已创建'); }
  catch (e) { log('[keycat] 创建窗口失败 ' + (e && e.stack || e)); }
  if (process.argv.indexOf('--panel') >= 0) openPanel();

  /* 第二实例的唤醒信号走文件，不依赖命名管道；受限环境也能用。 */
  showRequestTimer = setInterval(function () {
    try {
      const seq = Number(fs.readFileSync(SHOW_REQUEST_PATH, 'utf8')) || 0;
      if (seq > showReqSeen) {
        showReqSeen = seq;
        if (win && !win.isDestroyed()) {
          userHidden = false;
          try { win.showInactive(); } catch (_) { win.show(); }
          log('[keycat] 收到第二实例唤醒请求');
        }
      }
      const pseq = Number(fs.readFileSync(PANEL_REQUEST_PATH, 'utf8')) || 0;
      if (pseq > panelReqSeen) {
        panelReqSeen = pseq;
        openPanel();
        log('[keycat] 收到控制面板请求');
      }
    } catch (_) {}
  }, 600);

  try {
    screen.on('display-added', handleDisplayChange);
    screen.on('display-removed', handleDisplayChange);
    screen.on('display-metrics-changed', handleDisplayChange);
  } catch (_) {}

  try { buildTray(); log('[keycat] 托盘已创建'); }
  catch (e) { log('[keycat] 创建托盘失败 ' + (e && e.stack || e)); }

  // 用户之前主动开过才启动钩子
  if (cfg.hook) {
    const ok = startHook();
    log('[keycat] 恢复键盘钩子 ' + ok);
    // Windows：主进程内再装一份（宿主进程信誉不同，是本机唯一没试过的落点）
    const nok = startNativeHook();
    log('[keycat] 恢复主进程监听 ' + nok);
  } else log('[keycat] 键盘钩子未开启（默认）');

  // 瞳孔跟随：只读鼠标位置，零风险。
  // 鼠标移动时 20fps 更新；静止时降到 4fps，避免每 50ms 白送一次 IPC。
  cursorTimer = setInterval(function () {
    if (!win || win.isDestroyed() || !win.isVisible()) return;
    try {
      const pt = screen.getCursorScreenPoint();
      const now = Date.now();
      const moved = !lastCursorPoint
        || Math.abs(pt.x - lastCursorPoint.x) > 1
        || Math.abs(pt.y - lastCursorPoint.y) > 1;
      if (!moved && now - lastCursorSentAt < 250) return;
      lastCursorPoint = pt;
      lastCursorSentAt = now;
      win.webContents.send('keycat:cursor', pt);
    } catch (_) {}
  }, 50);

  /* 心跳：每 400ms 敲一下渲染进程，让它必须执行一个任务。
   * 一来这是「强制唤醒」，二来它就是诊断本身——
   * 如果 1.2 秒都没回执，说明渲染进程的任务循环真的停了，
   * 日志会直接写明停摆多久、以及它自报的 visibilityState / 帧数。 */
  lastTock = Date.now();
  hbTimer = setInterval(function () {
    if (!win || win.isDestroyed()) return;
    hbSeq++;
    try { win.webContents.send('keycat:tick', hbSeq); } catch (_) {}
    const gap = Date.now() - lastTock;
    if (gap > 1200 && Date.now() - stallLoggedAt > 3000) {
      stallLoggedAt = Date.now();
      const i = lastTockInfo || {};
      log('[keycat] ⚠ 渲染层停摆 ' + gap + 'ms'
        + '（自报 vis=' + i.vis + ' focus=' + i.focus + ' frames=' + i.frames + '）');
      // 试着把合成器踢一脚，让它重新出帧（不可见、无副作用）
      try { win.webContents.invalidate(); } catch (_) {}
    }
  }, 400);

  fsTimer = setInterval(checkFullscreen, 2000);

  /* 轮询钩子进程的输出文件（25ms 一次，读增量字节）。
   * 这条通道独立于 Electron 的 IPC，钩子进程挂了/装失败都能在日志里看到原因。 */
  setInterval(pollHookFile, 25);

  /* 自动节奏引擎已删除（第十三轮）：它会让猫在没有打字时自己乱飞键帽，
   * 用户明确要求「按真实键盘才动」。猫现在只在真实按键时飞键帽。
   * 采集进程自动重生也已删除：本机实测重生 2 次全无效，只会刷屏干扰判读。 */

  /* 按键队列派发：真实按键统一经 pushKey 入队，这里 16ms 一批送给渲染进程。 */
  setInterval(function () {
    if (!keyQueue.length) return;
    const batch = keyQueue;
    keyQueue = [];
    if (!win || win.isDestroyed()) return;
    for (let i = 0; i < batch.length; i++) {
      const ev = batch[i];
      try {
        if (ev && ev.kind === 'up') win.webContents.send('keycat:keyup', ev.code);
        else win.webContents.send('keycat:key', ev && ev.code ? ev.code : ev);
      } catch (_) {}
    }
  }, 16);

  /* 注意：这里【不再】自动自检。
   * 自检靠 hookserver --tap 注入按键，实测被 Electron 拉起时注入的键收不到
   * （手动跑却能收到），会给出假阴性，然后白白重启钩子进程。
   * 所以自检改成托盘里手动触发，平时靠钩子进程自己的 #rehook 兜底。 */

  /* 事件循环卡顿检测：这个 1 秒定时器只要被推迟超过 1.5 秒，
   * 就说明主线程被某个同步操作堵住了 —— 那会让钩子派发停摆、看起来像「钩子死了」。
   * 有这行日志就能一次分清「主进程卡住」和「钩子被卸载」。 */
  let loopAt = Date.now();
  setInterval(function () {
    const now = Date.now();
    const lag = now - loopAt - 1000;
    loopAt = now;
    if (lag > 1500) log('[keycat] ⚠ 事件循环卡住 ' + lag + 'ms');
  }, 1000);

  /* 状态行：每 15 秒把三个计数器写进日志。
   * 这是判断「钩子死了」还是「渲染层死了」的关键——
   * 只要 钩子按键数 不涨，就是钩子的问题，跟动画一点关系都没有。 */
  statusTimer = setInterval(function () {
    if (!win || win.isDestroyed()) return;
    const i = lastTockInfo || {};
    const line = '平台=' + process.platform
      + ' 钩子=' + (hookRunning ? 'on' : 'off')
      + (hookServerReady ? '(已装)' : '(未确认)')
      + ' 钩子按键数=' + hookKeyCount + '(其中自检' + selfTestCount + ')'
      + ' 主进程监听=' + (nativeHookOn ? 'on' : 'off')
      + ' 主进程按键数=' + nativeKeyCount
      + ' 真实键距今=' + Math.round((Date.now() - lastRealKeyAt) / 1000) + 's'
      + ' 渲染回执数=' + rendererKeyCount
      + ' 焦点内按键=' + focusedKeyCount + ' 失焦按键=' + unfocusedKeyCount
      + ' 输入诊断=' + (function () { try { return inputDiag().key; } catch (_) { return '?'; } })()
      + ' 渲染帧数=' + i.frames
      + ' 猫状态=' + ((i.state && i.state.state) || '?') + ' 连击=' + ((i.state && i.state.combo) || 0)
      + ' 光标数=' + i.cursor
      + ' 最近心跳=' + (Date.now() - lastTock) + 'ms前'
      + (logErr ? ' 日志写入失败=' + logErr : '');
    log('[keycat] 状态 ' + line);
    // 独立于日志流的状态文件：万一日志通道再出问题，还能从这里读到计数器
    try {
      fs.writeFileSync(path.join(LOG_DIR, 'keycat-state.txt'),
        new Date().toISOString() + ' ' + line + '\n', 'utf8');
    } catch (_) {}
  }, 15000);
}).catch(function (e) { log('[keycat] whenReady 失败 ' + (e && e.stack || e)); });

app.on('window-all-closed', function () { /* 托盘还在，不退出 */ });

app.on('activate', function () {
  if (!win || win.isDestroyed()) return;
  userHidden = false;
  try { win.showInactive(); } catch (_) { win.show(); }
});

app.on('before-quit', function () {
  try { releaseFileLock(); } catch (_) {}
  try { saveCurrentBounds(); } catch (_) {}
  try {
    if (boundsSaveTimer) clearTimeout(boundsSaveTimer);
    if (rendererRestartTimer) clearTimeout(rendererRestartTimer);
    boundsSaveTimer = null;
    rendererRestartTimer = null;
    saveCfg();
  } catch (_) {}
  try { stopHook(); } catch (_) {}
  try {
    clearInterval(cursorTimer); clearInterval(fsTimer); clearInterval(hbTimer);
    clearInterval(logTimer); clearInterval(statusTimer); clearInterval(showRequestTimer);
  } catch (_) {}
  try { flushLogSync(); } catch (_) {}
});

ipcMain.on('keycat:quit', function () { app.quit(); });

ipcMain.handle('keycat:panel-state', function () { return getPanelState(); });
ipcMain.on('keycat:panel-action', function (_e, action, value) { handlePanelAction(action, value); });

/* 渲染层自己的 DOM keydown（猫窗口有焦点时）也算子真实按键。
 * 单独一条通道，不与 onKey 回执混在一起 —— 只用于更新「最近真实键」自证时间戳。
 * 注意：DOM 按键由渲染层直接 press()，不在这里入队，避免和全局监听重复飞键帽
 *      （渲染层 pressSoft 还有 90ms 去重兜底）。 */
ipcMain.on('keycat:realkey', function () {
  lastRealKeyAt = Date.now();
});

/* 心跳回执：收到就说明渲染进程还活着（哪怕它自己以为 hidden） */
ipcMain.on('keycat:tock', function (_e, info) {
  lastTock = Date.now();
  lastTockInfo = info || null;
});

ipcMain.on('keycat:renderer-key', function (_e, info) {
  rendererKeyCount++;
  const code = typeof info === 'string' ? info : (info && info.code);
  // 焦点内 / 失焦计数：诊断「只有点猫才动」的关键自证，不改任何派发逻辑
  if (info && typeof info === 'object') {
    if (info.focus === true) focusedKeyCount++;
    else if (info.focus === false) unfocusedKeyCount++;
  }
  if (rendererKeyCount <= 60) {
    const extra = info && typeof info === 'object'
      ? '（vis=' + info.vis + ' focus=' + info.focus + ' frames=' + info.frames + '）'
      : '';
    log('[keycat] 渲染层收到 ' + code + extra);
  }
});
ipcMain.on('keycat:set-clickthrough', function (_e, on) {
  clickThrough = !!on;
  if (win) win.setIgnoreMouseEvents(!!on, { forward: true });
});















