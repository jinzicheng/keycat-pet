/* 在 Windows 上制作可用的 macOS .app 压缩包
 *
 * 难点：Electron 的 .app 里含符号链接，Windows 解压会拍平（变成 1 字节文本文件），
 *       装出来的 app 在 Mac 上起不来。而 Windows 又建不了符号链接（EPERM）。
 * 办法：不落地解压 —— 直接读官方 electron zip，把应用代码作为新条目追加进去，
 *       原有条目（含符号链接）连同 Unix 权限位原样搬运，Mac 上解压即可。
 *
 * 用法：node tools/make-mac-zip.js <源electron zip> <输出zip> <应用目录名 Keycat.app>
 */
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const yauzl = require('yauzl');

const APP = path.join(__dirname, '..');
const [srcZip, outZip, appName = 'Keycat.app'] = process.argv.slice(2);

if (!srcZip || !outZip) {
  console.error('用法: node tools/make-mac-zip.js <源zip> <输出zip> [app名]');
  process.exit(1);
}

const S_IFREG = 0o100000;
const S_IFDIR = 0o040000;
const S_IFLNK = 0o120000;

const crc32 = typeof zlib.crc32 === 'function'
  ? (buf) => zlib.crc32(buf) >>> 0
  : (() => {
      // 兜底：手写 CRC32
      const T = new Uint32Array(256);
      for (let i = 0; i < 256; i++) {
        let c = i;
        for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
        T[i] = c >>> 0;
      }
      return (buf) => {
        let c = 0xffffffff;
        for (let i = 0; i < buf.length; i++) c = T[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
        return (c ^ 0xffffffff) >>> 0;
      };
    })();

function dosDateTime(d = new Date()) {
  const time = ((d.getHours() & 31) << 11) | ((d.getMinutes() & 63) << 5) | ((d.getSeconds() / 2) & 31);
  const date = (((d.getFullYear() - 1980) & 127) << 9) | (((d.getMonth() + 1) & 15) << 5) | (d.getDate() & 31);
  return { time, date };
}

/* 收集要写出的条目 */
const entries = [];   // { name, data, mode, isDir }

function addFromDisk(diskPath, zipName, mode) {
  const st = fs.statSync(diskPath);
  if (st.isDirectory()) {
    for (const e of fs.readdirSync(diskPath)) {
      addFromDisk(path.join(diskPath, e), zipName + '/' + e, mode);
    }
    entries.push({ name: zipName + '/', data: Buffer.alloc(0), mode: S_IFDIR | 0o755, isDir: true });
  } else {
    entries.push({ name: zipName, data: fs.readFileSync(diskPath), mode: S_IFREG | mode, isDir: false });
  }
}

/* 读源 zip 的所有条目（含符号链接，数据就是链接目标字符串） */
function readSource() {
  return new Promise((resolve, reject) => {
    const out = [];
    yauzl.open(srcZip, { lazyEntries: true, autoClose: true }, (err, zip) => {
      if (err) return reject(err);
      zip.readEntry();
      zip.on('entry', (entry) => {
        const name = entry.fileName;
        const unixMode = (entry.externalFileAttributes >>> 16) & 0xffff;
        const isSymlink = (unixMode & 0o170000) === S_IFLNK;
        const isDir = /\/$/.test(name);

        if (isDir) {
          out.push({ name, data: Buffer.alloc(0), mode: unixMode || (S_IFDIR | 0o755), isDir: true });
          return zip.readEntry();
        }

        zip.openReadStream(entry, (e2, stream) => {
          if (e2) return reject(e2);
          const chunks = [];
          stream.on('data', (c) => chunks.push(c));
          stream.on('end', () => {
            out.push({
              name,
              data: Buffer.concat(chunks),
              mode: unixMode || (S_IFREG | 0o644),
              isDir: false,
              isSymlink,
            });
            zip.readEntry();
          });
          stream.on('error', reject);
        });
      });
      zip.on('end', () => resolve(out));
      zip.on('error', reject);
    });
  });
}

(async () => {
  console.log('读取源包…', path.basename(srcZip));
  const src = await readSource();
  console.log('  条目数:', src.length, ' 符号链接:', src.filter((e) => e.isSymlink).length);

  /* 源包里顶层是 Electron.app，统一改名成目标名 */
  const SRC_TOP = 'Electron.app';
  const renamed = src.map((e) => ({
    ...e,
    name: e.name.startsWith(SRC_TOP + '/') ? appName + '/' + e.name.slice(SRC_TOP.length + 1)
        : e.name === SRC_TOP + '/' ? appName + '/'
        : e.name,
  }));

  /* 1) 打补丁：Info.plist */
  const plistEntry = renamed.find((e) => e.name === `${appName}/Contents/Info.plist`);
  if (plistEntry) {
    let plist = plistEntry.data.toString('utf8');
    const set = (key, val) => {
      const re = new RegExp(`(<key>${key}</key>\\s*<string>)[^<]*(</string>)`);
      if (re.test(plist)) plist = plist.replace(re, `$1${val}$2`);
      else plist = plist.replace(/<\/dict>\s*<\/plist>/, `<key>${key}</key><string>${val}</string></dict></plist>`);
    };
    set('CFBundleName', 'Keycat');
    set('CFBundleDisplayName', 'Keycat');
    set('CFBundleIdentifier', 'com.keycat.pet');
    set('CFBundleShortVersionString', '1.0.0');
    set('CFBundleVersion', '1.0.0');
    set('LSMinimumSystemVersion', '11.0');
    if (!plist.includes('<key>LSUIElement</key>')) {
      plist = plist.replace(/<\/dict>\s*<\/plist>/, '<key>LSUIElement</key><true/></dict></plist>');
    }
    plistEntry.data = Buffer.from(plist, 'utf8');
    console.log('  已改写 Info.plist');
  }

  /* 2) 追加应用代码到 Contents/Resources/app */
  const appEntries = [];
  const addApp = (diskPath, zipName, mode = 0o644) => {
    const st = fs.statSync(diskPath);
    if (st.isDirectory()) {
      for (const e of fs.readdirSync(diskPath)) addApp(path.join(diskPath, e), zipName + '/' + e, mode);
      appEntries.push({ name: zipName + '/', data: Buffer.alloc(0), mode: S_IFDIR | 0o755, isDir: true });
    } else {
      appEntries.push({ name: zipName, data: fs.readFileSync(diskPath), mode: S_IFREG | mode, isDir: false });
    }
  };

  const RES = `${appName}/Contents/Resources/app`;
  for (const f of ['package.json', 'main.js', 'preload.js']) {
    appEntries.push({ name: `${RES}/${f}`, data: fs.readFileSync(path.join(APP, f)), mode: S_IFREG | 0o644, isDir: false });
  }
  for (const d of ['renderer', 'assets']) addApp(path.join(APP, d), `${RES}/${d}`);
  for (const m of ['uiohook-napi', 'node-gyp-build']) {
    const p = path.join(APP, 'node_modules', m);
    if (fs.existsSync(p)) addApp(p, `${RES}/node_modules/${m}`);
  }
  // 去掉 Electron 默认应用
  const defIdx = renamed.findIndex((e) => e.name === `${appName}/Contents/Resources/default_app.asar`);
  if (defIdx >= 0) { renamed.splice(defIdx, 1); console.log('  已移除 default_app.asar'); }

  console.log('  应用条目:', appEntries.length);

  /* 3) 写 zip */
  const all = [...renamed, ...appEntries];
  const out = fs.openSync(outZip, 'w');
  const central = [];
  let offset = 0;
  const { time, date } = dosDateTime();

  for (const e of all) {
    const nameBuf = Buffer.from(e.name, 'utf8');
    const useUtf8 = /[^\x00-\x7F]/.test(e.name);
    const flags = useUtf8 ? 0x0800 : 0;

    let method = 8;
    let comp = zlib.deflateRawSync(e.data, { level: 6 });
    if (comp.length >= e.data.length) { method = 0; comp = e.data; }   // 压缩没收益就存原样
    const crc = crc32(e.data);

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(flags, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(time, 10);
    local.writeUInt16LE(date, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(comp.length, 18);
    local.writeUInt32LE(e.data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);

    fs.writeSync(out, local);
    fs.writeSync(out, nameBuf);
    fs.writeSync(out, comp);

    central.push({ e, nameBuf, flags, method, crc, csize: comp.length, usize: e.data.length, offset });
    offset += local.length + nameBuf.length + comp.length;
  }

  const cdStart = offset;
  for (const c of central) {
    const ext = ((c.e.mode || (S_IFREG | 0o644)) << 16) >>> 0 | (c.e.isDir ? 0x10 : 0);
    const h = Buffer.alloc(46);
    h.writeUInt32LE(0x02014b50, 0);
    h.writeUInt16LE((3 << 8) | 30, 4);          // made by: unix, 3.0
    h.writeUInt16LE(20, 6);
    h.writeUInt16LE(c.flags, 8);
    h.writeUInt16LE(c.method, 10);
    h.writeUInt16LE(time, 12);
    h.writeUInt16LE(date, 14);
    h.writeUInt32LE(c.crc, 16);
    h.writeUInt32LE(c.csize, 20);
    h.writeUInt32LE(c.usize, 24);
    h.writeUInt16LE(c.nameBuf.length, 28);
    h.writeUInt16LE(0, 30);
    h.writeUInt16LE(0, 32);
    h.writeUInt16LE(0, 34);
    h.writeUInt16LE(0, 36);
    h.writeUInt32LE(ext, 38);
    h.writeUInt32LE(c.offset, 42);
    fs.writeSync(out, h);
    fs.writeSync(out, c.nameBuf);
    offset += h.length + c.nameBuf.length;
  }

  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(central.length, 8);
  eocd.writeUInt16LE(central.length, 10);
  eocd.writeUInt32LE(offset - cdStart, 12);
  eocd.writeUInt32LE(cdStart, 16);
  eocd.writeUInt16LE(0, 20);
  fs.writeSync(out, eocd);
  fs.closeSync(out);

  console.log('完成:', outZip, (fs.statSync(outZip).size / 1024 / 1024).toFixed(1) + ' MB');
})().catch((e) => { console.error('失败:', e); process.exit(1); });
