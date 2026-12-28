// تشغيل محلي فقط — في Vercel الـAPI كتخدم من api/index.js والواجهة static من public/
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const api = require('./api/index.js');

const PORT = process.env.PORT || 3000;
const pub = path.join(__dirname, 'public');
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml', '.png': 'image/png' };

http.createServer((req, res) => {
  const p = new URL(req.url, 'http://x').pathname;
  if (p.startsWith('/api/')) return api(req, res);
  let file = p === '/' ? 'index.html' : p.slice(1);
  if (file.includes('..')) { res.writeHead(403); return res.end('forbidden'); }
  const full = path.join(pub, file);
  if (!fs.existsSync(full) || fs.statSync(full).isDirectory()) {
    res.writeHead(200, { 'Content-Type': types['.html'] });
    return res.end(fs.readFileSync(path.join(pub, 'index.html')));
  }
  res.writeHead(200, { 'Content-Type': types[path.extname(full)] || 'application/octet-stream' });
  res.end(fs.readFileSync(full));
}).listen(PORT, () => console.log('دليل المحامي والكتاب (محلي) على http://localhost:' + PORT));
