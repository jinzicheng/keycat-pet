/* 手工拼装可分发的 Electron 应用（不依赖 electron-packager 的下载器）
 *
 * 用法：
 *   node tools/assemble.js win32-x64 <electron解压目录> <输出目录>
 *   node tools/assemble.js darwin-arm64 <Electron.app 所在目录> <输出目录>
 *
 * 只做文件复制/改名，不启动任何子进程。
 */
const fs = require('fs');
const path = require('path');

const APP = path.join(__dirname, '..');
const [target, electronDir, outDir] = process.argv.slice(2);

if (!target || !electronDir || !outDir) {
  console.error('用法: node tools/assemble.js <win32-x64|darwin-arm64> <electron目录> <输出目录>');
  process.exit(1);
}

const APP_FILES = ['package.json', 'main.js', 'preload.js'];
const APP_DIRS = ['renderer', 'assets'];
// 运行时真正需要的 node_modules（uiohook-napi + 它的加载器）
const NM = ['uiohook-napi', 'node-gyp-build'];

function rm(p) { fs.rmSync(p, { recursive: true, force: true }); }

function copyDir(src, dst) {
  fs.mkdirSync(dst, { recursive: true });
  for (const e of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, e.name);
    const d = path.join(dst, e.name);
    if (e.isDirectory()) copyDir(s, d);
    else fs.copyFileSync(s, d);
  }
}

/* 把应用代码放进 resources/app */
function placeApp(resourcesDir) {
  const appDir = path.join(resourcesDir, 'app');
  rm(appDir);
  fs.mkdirSync(appDir, { recursive: true });

  for (const f of APP_FILES) fs.copyFileSync(path.join(APP, f), path.join(appDir, f));
  for (const d of APP_DIRS) copyDir(path.join(APP, d), path.join(appDir, d));

  const nmDst = path.join(appDir, 'node_modules');
  fs.mkdirSync(nmDst, { recursive: true });
  for (const m of NM) {
    const src = path.join(APP, 'node_modules', m);
    if (fs.existsSync(src)) copyDir(src, path.join(nmDst, m));
    else console.warn('缺少模块:', m);
  }

  // 去掉 Electron 自带的默认应用
  const def = path.join(resourcesDir, 'default_app.asar');
  if (fs.existsSync(def)) fs.rmSync(def);
  console.log('  app 代码 →', path.relative(APP, appDir));
}

if (target === 'win32-x64') {
  rm(outDir);
  copyDir(electronDir, outDir);
  const exe = path.join(outDir, 'electron.exe');
  if (fs.existsSync(exe)) fs.renameSync(exe, path.join(outDir, 'Keycat.exe'));
  placeApp(path.join(outDir, 'resources'));
  console.log('完成:', path.relative(APP, outDir));
}

if (target.startsWith('darwin')) {
  // electronDir 是解压出来的目录，里面应当是 Electron.app
  const srcApp = fs.existsSync(path.join(electronDir, 'Electron.app'))
    ? path.join(electronDir, 'Electron.app')
    : electronDir;

  rm(outDir);
  fs.mkdirSync(outDir, { recursive: true });
  const dstApp = path.join(outDir, 'Keycat.app');
  copyDir(srcApp, dstApp);

  placeApp(path.join(dstApp, 'Contents', 'Resources'));

  // 改 Info.plist：名字、标识、版本、无 Dock 图标（纯菜单栏/悬浮窗应用）
  const plistPath = path.join(dstApp, 'Contents', 'Info.plist');
  let plist = fs.readFileSync(plistPath, 'utf8');
  const set = (key, val) => {
    const re = new RegExp(`(<key>${key}</key>\\s*<string>)[^<]*(</string>)`);
    if (re.test(plist)) plist = plist.replace(re, `$1${val}$2`);
    else plist = plist.replace('</dict>\n</plist>', `<key>${key}</key><string>${val}</string></dict>\n</plist>`);
  };
  set('CFBundleName', 'Keycat');
  set('CFBundleDisplayName', 'Keycat');
  set('CFBundleIdentifier', 'com.keycat.pet');
  set('CFBundleShortVersionString', '1.0.0');
  set('CFBundleVersion', '1.0.0');
  set('LSMinimumSystemVersion', '11.0');

  if (!plist.includes('<key>LSUIElement</key>')) {
    plist = plist.replace('</dict>\n</plist>', '<key>LSUIElement</key><true/></dict>\n</plist>');
  }
  fs.writeFileSync(plistPath, plist, 'utf8');

  console.log('完成:', path.relative(APP, dstApp));
}
