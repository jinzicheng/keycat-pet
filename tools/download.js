// 用 Node 的 TLS 下载文件（沙箱里 curl 的 schannel 不可用）
const https = require('https');
const fs = require('fs');

const url = process.argv[2];
const out = process.argv[3];

function get(u, depth = 0) {
  https.get(u, { headers: { 'User-Agent': 'node-downloader' } }, (res) => {
    if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location && depth < 6) {
      res.resume();
      return get(new URL(res.headers.location, u).href, depth + 1);
    }
    if (res.statusCode !== 200) {
      console.error('HTTP', res.statusCode, u);
      process.exit(1);
    }
    const total = Number(res.headers['content-length'] || 0);
    let got = 0;
    const f = fs.createWriteStream(out);
    res.on('data', (c) => { got += c.length; });
    res.pipe(f);
    f.on('finish', () => f.close(() => {
      console.log('OK', (got / 1024 / 1024).toFixed(1) + ' MB', total ? '(expect ' + (total / 1024 / 1024).toFixed(1) + ' MB)' : '');
    }));
  }).on('error', (e) => { console.error('ERR', e.message); process.exit(1); });
}

get(url);
