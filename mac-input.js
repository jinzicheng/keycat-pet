/* mac-input.js —— macOS 侧的按键采集（CGEventTap / uiohook-napi）
 *
 * 为什么 Mac 不用 hookserver.exe：
 *   WH_KEYBOARD_LL / GetAsyncKeyState / Raw Input 全是 Windows 独占 API。
 *   macOS 上全局收键走 CGEventTap，uiohook-napi 已经封装好，而且 macOS
 *   没有 Windows 那种第三方 HIPS「防键盘记录」拦截 —— 只需要用户在
 *   「系统设置 → 隐私与安全性 → 辅助功能 / 输入监控」里授权一次。
 *
 * 由 main.js 用 ELECTRON_RUN_AS_NODE 拉起：使用 Electron 自带的 Node 运行时，
 * 用户不需要另外装 Node，也不需要编译任何原生模块（prebuild 已在包里）。
 *   ELECTRON_RUN_AS_NODE=1 Keycat mac-input.js <输出文件> [父进程PID]
 *
 * 输出：和 Windows 侧同一个文件协议，main.js 的 pollHookFile() 统一解析：
 *   #mac started / #mac on / #mac error <msg>
 *   #mac alive <秒> keys=<n>        ← 自证：keys 在涨就是采集正常
 *   c <KeyboardEvent.code>          直接给 code，不用转 Windows vkCode
 *
 * ⚠ 回调里只入队，磁盘 I/O 放在定时器里。CGEventTap 回调耗时过长
 *   会被系统禁用（和 WH_KEYBOARD_LL 超时被静默卸载是同一类坑）。
 */
'use strict';
const fs = require('fs');

const outFile = process.argv[2];
const parentPid = parseInt(process.argv[3] || '0', 10);
if (!outFile) {
  console.error('usage: mac-input.js <outfile> [parentPid]');
  process.exit(2);
}

function emit(line) {
  try { fs.appendFileSync(outFile, line + '\n'); } catch (_) {}
}

try { fs.writeFileSync(outFile, ''); } catch (_) {}
emit('#mac started');

let uiohook;
try {
  uiohook = require('uiohook-napi');
} catch (e) {
  emit('#mac error require: ' + e.message);
  process.exit(3);
}
const uIOhook = uiohook.uIOhook;
const UiohookKey = uiohook.UiohookKey;

/* UiohookKey 是 libuiohook 定义的跨平台统一键码，
 * Windows 和 macOS 上取值相同，所以这一张映射表两边通用。 */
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

const Q = [];
let keyEvents = 0;
uIOhook.on('keydown', function (e) {
  keyEvents++;
  const code = CODE[e.keycode];
  if (code) Q.push('c ' + code);
});

try {
  uIOhook.start();
} catch (e) {
  emit('#mac error start: ' + e.message);
  process.exit(4);
}
emit('#mac on');

/* 每 20ms 批量刷盘；回调不碰 I/O。 */
let ticks = 0;
setInterval(function () {
  ticks++;
  if (Q.length) {
    const lines = Q.splice(0);
    try { fs.appendFileSync(outFile, lines.join('\n') + '\n'); } catch (_) {}
  }
  if (parentPid > 0) {
    try { process.kill(parentPid, 0); } catch (_) { process.exit(0); }
  }
  if (ticks % 500 === 0) emit('#mac alive ' + Math.round(ticks * 0.02) + ' keys=' + keyEvents);
}, 20);
