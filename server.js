// دليل المحامي والكتاب — سيت مستقل، Node بلا dependencies
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');

const PORT = process.env.PORT || 3000;
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
fs.mkdirSync(DATA_DIR, { recursive: true });
const db = new DatabaseSync(path.join(DATA_DIR, 'katib.db'));
db.exec(`
CREATE TABLE IF NOT EXISTS users(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL, username TEXT UNIQUE NOT NULL,
  pass_hash TEXT NOT NULL, role TEXT NOT NULL DEFAULT 'كاتب',
  is_admin INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'pending', -- pending | active | disabled
  created_at TEXT DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS sessions(
  token_hash TEXT PRIMARY KEY, user_id INTEGER NOT NULL,
  created_at TEXT DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS records(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL, kind TEXT NOT NULL, data TEXT NOT NULL,
  created_at TEXT DEFAULT (datetime('now')));
CREATE INDEX IF NOT EXISTS idx_records ON records(user_id, kind);
`);

const hashPass = (pw) => {
  const salt = crypto.randomBytes(16).toString('hex');
  const h = crypto.scryptSync(pw, salt, 64).toString('hex');
  return salt + ':' + h;
};
const checkPass = (pw, stored) => {
  const [salt, h] = String(stored).split(':');
  if (!salt || !h) return false;
  const calc = crypto.scryptSync(pw, salt, 64);
  return crypto.timingSafeEqual(calc, Buffer.from(h, 'hex'));
};
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');

function send(res, code, obj, type = 'application/json; charset=utf-8') {
  const body = type.startsWith('application/json') ? JSON.stringify(obj) : obj;
  res.writeHead(code, { 'Content-Type': type, 'X-Content-Type-Options': 'nosniff' });
  res.end(body);
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', (c) => { size += c.length; if (size > 8 * 1024 * 1024) { reject(new Error('too big')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => { try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}); } catch { reject(new Error('bad json')); } });
    req.on('error', reject);
  });
}
function currentUser(req) {
  const m = /(?:^|;\s*)session=([^;]+)/.exec(req.headers.cookie || '');
  if (!m) return null;
  const row = db.prepare(`SELECT u.* FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token_hash=?`).get(sha(m[1]));
  if (!row || row.status !== 'active') return null;
  return row;
}
const publicUser = (u) => ({ id: u.id, name: u.name, username: u.username, role: u.role, is_admin: !!u.is_admin, status: u.status });
function startSession(res, userId) {
  const token = crypto.randomBytes(32).toString('hex');
  db.prepare('INSERT INTO sessions(token_hash,user_id) VALUES(?,?)').run(sha(token), userId);
  res.setHeader('Set-Cookie', `session=${token}; HttpOnly; Path=/; Max-Age=${60 * 60 * 24 * 365}; SameSite=Lax${process.env.NODE_ENV === 'production' ? '; Secure' : ''}`);
}
const KINDS = ['clients', 'cases', 'tasks', 'uploads'];

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const p = url.pathname;
  try {
    // ---------- API ----------
    if (p.startsWith('/api/')) {
      if (p === '/api/state' && req.method === 'GET') {
        const hasAdmin = db.prepare('SELECT COUNT(*) c FROM users WHERE is_admin=1').get().c > 0;
        const u = currentUser(req);
        return send(res, 200, { hasAdmin, me: u ? publicUser(u) : null });
      }
      if (p === '/api/setup' && req.method === 'POST') {
        const hasAdmin = db.prepare('SELECT COUNT(*) c FROM users WHERE is_admin=1').get().c > 0;
        if (hasAdmin) return send(res, 403, { error: 'المدير تصايب من قبل' });
        const b = await readBody(req);
        if (!b.name || !b.username || !b.password || b.password.length < 6) return send(res, 400, { error: 'عمر الاسم واسم الدخول وكلمة سر من 6 حروف على الأقل' });
        const info = db.prepare('INSERT INTO users(name,username,pass_hash,role,is_admin,status) VALUES(?,?,?,?,1,?)')
          .run(b.name.trim(), b.username.trim().toLowerCase(), hashPass(b.password), 'مدير', 'active');
        startSession(res, Number(info.lastInsertRowid));
        return send(res, 200, { ok: true });
      }
      if (p === '/api/register' && req.method === 'POST') {
        const b = await readBody(req);
        if (!b.name || !b.username || !b.password || b.password.length < 6) return send(res, 400, { error: 'عمر كلشي وكلمة سر من 6 حروف على الأقل' });
        const exists = db.prepare('SELECT id FROM users WHERE username=?').get(b.username.trim().toLowerCase());
        if (exists) return send(res, 409, { error: 'اسم الدخول مستعمل' });
        db.prepare('INSERT INTO users(name,username,pass_hash,role,status) VALUES(?,?,?,?,?)')
          .run(b.name.trim(), b.username.trim().toLowerCase(), hashPass(b.password), b.role === 'محامي' ? 'محامي' : 'كاتب', 'pending');
        return send(res, 200, { ok: true, message: 'تسجل الطلب، تسنى موافقة المدير' });
      }
      if (p === '/api/login' && req.method === 'POST') {
        const b = await readBody(req);
        const u = db.prepare('SELECT * FROM users WHERE username=?').get(String(b.username || '').trim().toLowerCase());
        if (!u || !checkPass(String(b.password || ''), u.pass_hash)) return send(res, 401, { error: 'اسم الدخول ولا كلمة السر غلط' });
        if (u.status === 'pending') return send(res, 403, { error: 'الحساب باقي كيتسنى موافقة المدير' });
        if (u.status === 'disabled') return send(res, 403, { error: 'الحساب محبوس، تواصل مع المدير' });
        startSession(res, u.id);
        return send(res, 200, { ok: true, me: publicUser(u) });
      }
      if (p === '/api/logout' && req.method === 'POST') {
        const m = /(?:^|;\s*)session=([^;]+)/.exec(req.headers.cookie || '');
        if (m) db.prepare('DELETE FROM sessions WHERE token_hash=?').run(sha(m[1]));
        res.setHeader('Set-Cookie', 'session=; HttpOnly; Path=/; Max-Age=0');
        return send(res, 200, { ok: true });
      }

      const me = currentUser(req);
      if (!me) return send(res, 401, { error: 'خاصك تدخل' });

      // Admin
      if (p === '/api/admin/users' && req.method === 'GET') {
        if (!me.is_admin) return send(res, 403, { error: 'غير المدير' });
        const rows = db.prepare('SELECT id,name,username,role,is_admin,status,created_at FROM users ORDER BY id').all();
        return send(res, 200, { users: rows });
      }
      const adminAction = /^\/api\/admin\/users\/(\d+)\/(approve|disable|enable|delete|reset)$/.exec(p);
      if (adminAction && req.method === 'POST') {
        if (!me.is_admin) return send(res, 403, { error: 'غير المدير' });
        const id = Number(adminAction[1]), action = adminAction[2];
        const target = db.prepare('SELECT * FROM users WHERE id=?').get(id);
        if (!target) return send(res, 404, { error: 'ما كاينش' });
        if (target.is_admin && action !== 'reset') return send(res, 403, { error: 'حساب المدير ما كيتبدلش من هنا' });
        if (action === 'approve' || action === 'enable') db.prepare("UPDATE users SET status='active' WHERE id=?").run(id);
        if (action === 'disable') { db.prepare("UPDATE users SET status='disabled' WHERE id=?").run(id); db.prepare('DELETE FROM sessions WHERE user_id=?').run(id); }
        if (action === 'delete') { db.prepare('DELETE FROM records WHERE user_id=?').run(id); db.prepare('DELETE FROM sessions WHERE user_id=?').run(id); db.prepare('DELETE FROM users WHERE id=?').run(id); }
        if (action === 'reset') {
          const b = await readBody(req);
          if (!b.password || b.password.length < 6) return send(res, 400, { error: 'كلمة سر جديدة من 6 حروف على الأقل' });
          db.prepare('UPDATE users SET pass_hash=? WHERE id=?').run(hashPass(b.password), id);
          db.prepare('DELETE FROM sessions WHERE user_id=?').run(id);
        }
        return send(res, 200, { ok: true });
      }

      // Records CRUD (معزولة لكل حساب)
      const rec = /^\/api\/(clients|cases|tasks|uploads)(?:\/(\d+))?$/.exec(p);
      if (rec && KINDS.includes(rec[1])) {
        const kind = rec[1], id = rec[2] ? Number(rec[2]) : null;
        if (req.method === 'GET' && !id) {
          const rows = db.prepare('SELECT id,data FROM records WHERE user_id=? AND kind=? ORDER BY id DESC').all(me.id, kind);
          return send(res, 200, { items: rows.map(r => ({ id: r.id, ...JSON.parse(r.data) })) });
        }
        if (req.method === 'POST' && !id) {
          const b = await readBody(req);
          if (kind === 'uploads' && b.dataUrl && b.dataUrl.length > 6 * 1024 * 1024) return send(res, 413, { error: 'الصورة كبيرة بزاف' });
          const info = db.prepare('INSERT INTO records(user_id,kind,data) VALUES(?,?,?)').run(me.id, kind, JSON.stringify(b));
          return send(res, 200, { ok: true, id: Number(info.lastInsertRowid) });
        }
        if (req.method === 'PUT' && id) {
          const b = await readBody(req);
          const info = db.prepare('UPDATE records SET data=? WHERE id=? AND user_id=? AND kind=?').run(JSON.stringify(b), id, me.id, kind);
          if (!info.changes) return send(res, 404, { error: 'ما كاينش' });
          return send(res, 200, { ok: true });
        }
        if (req.method === 'DELETE' && id) {
          const info = db.prepare('DELETE FROM records WHERE id=? AND user_id=? AND kind=?').run(id, me.id, kind);
          if (!info.changes) return send(res, 404, { error: 'ما كاينش' });
          return send(res, 200, { ok: true });
        }
      }
      return send(res, 404, { error: 'not found' });
    }

    // ---------- Static ----------
    const pub = path.join(__dirname, 'public');
    let file = p === '/' ? 'index.html' : p.slice(1);
    if (file.includes('..')) return send(res, 403, 'forbidden', 'text/plain');
    const full = path.join(pub, file);
    if (!fs.existsSync(full) || fs.statSync(full).isDirectory()) {
      // SPA fallback
      return send(res, 200, fs.readFileSync(path.join(pub, 'index.html')), 'text/html; charset=utf-8');
    }
    const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml', '.png': 'image/png' };
    return send(res, 200, fs.readFileSync(full), types[path.extname(full)] || 'application/octet-stream');
  } catch (e) {
    console.error(e);
    return send(res, 500, { error: 'وقع مشكل في السيرفر' });
  }
});
server.listen(PORT, () => console.log('دليل المحامي والكتاب خدام على http://localhost:' + PORT));
