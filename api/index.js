// دليل المحامي والكتاب — Vercel serverless API + Neon Postgres
// نفس endpoints والردود اللي كتستعملها public/app.js
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const KINDS = ['clients', 'cases', 'tasks', 'uploads'];
const emptyWs = () => ({ clients: [], cases: [], tasks: [], uploads: [], nextId: 1 });

// ---------- كلمات السر والجلسات ----------
const hashPass = (pw) => {
  const salt = crypto.randomBytes(16).toString('hex');
  return salt + ':' + crypto.scryptSync(pw, salt, 64).toString('hex');
};
const checkPass = (pw, stored) => {
  const [salt, h] = String(stored || '').split(':');
  if (!salt || !h) return false;
  const calc = crypto.scryptSync(pw, salt, 64);
  const buf = Buffer.from(h, 'hex');
  return buf.length === calc.length && crypto.timingSafeEqual(calc, buf);
};
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const publicUser = (u) => ({ id: u.id, name: u.name, username: u.username, role: u.role, is_admin: !!u.is_admin, status: u.status });

// ---------- طبقة التخزين ----------
// Production: Neon Postgres عبر DATABASE_URL. محلياً بلا DATABASE_URL: ملف JSON.
let sql = null;
let tablesReady = null;
function getSql() {
  if (!process.env.DATABASE_URL) return null;
  if (!sql) {
    const { neon } = require('@neondatabase/serverless');
    sql = neon(process.env.DATABASE_URL);
  }
  return sql;
}
async function ensureTables() {
  const q = getSql();
  if (!q) return;
  if (!tablesReady) {
    tablesReady = (async () => {
      await q`CREATE TABLE IF NOT EXISTS accounts(
        id SERIAL PRIMARY KEY, name TEXT NOT NULL, username TEXT UNIQUE NOT NULL,
        password_hash TEXT NOT NULL, role TEXT NOT NULL DEFAULT 'كاتب',
        is_admin BOOLEAN NOT NULL DEFAULT FALSE,
        status TEXT NOT NULL DEFAULT 'pending',
        created_at TIMESTAMPTZ DEFAULT now())`;
      await q`CREATE TABLE IF NOT EXISTS sessions(
        token_hash TEXT PRIMARY KEY, account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
        created_at TIMESTAMPTZ DEFAULT now(), last_seen TIMESTAMPTZ DEFAULT now())`;
      await q`CREATE TABLE IF NOT EXISTS workspaces(
        account_id INTEGER PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
        data JSONB NOT NULL DEFAULT '{}'::jsonb)`;
    })();
  }
  await tablesReady;
}

// fallback محلي (تطوير فقط)
const LOCAL_FILE = process.env.LOCAL_DATA_FILE || path.join(__dirname, '..', 'data', 'local.json');
function localLoad() {
  try { return JSON.parse(fs.readFileSync(LOCAL_FILE, 'utf8')); }
  catch { return { accounts: [], sessions: [], workspaces: {}, nextAccountId: 1 }; }
}
function localSave(db) {
  fs.mkdirSync(path.dirname(LOCAL_FILE), { recursive: true });
  fs.writeFileSync(LOCAL_FILE, JSON.stringify(db));
}

const store = {
  async hasAdmin() {
    const q = getSql();
    if (q) { const r = await q`SELECT COUNT(*)::int c FROM accounts WHERE is_admin=TRUE`; return r[0].c > 0; }
    return localLoad().accounts.some(a => a.is_admin);
  },
  async createAccount({ name, username, password, role, is_admin, status }) {
    const q = getSql();
    const password_hash = hashPass(password);
    if (q) {
      const r = await q`INSERT INTO accounts(name,username,password_hash,role,is_admin,status)
        VALUES(${name},${username},${password_hash},${role},${!!is_admin},${status}) RETURNING *`;
      await q`INSERT INTO workspaces(account_id,data) VALUES(${r[0].id},${JSON.stringify(emptyWs())}::jsonb) ON CONFLICT DO NOTHING`;
      return r[0];
    }
    const db = localLoad();
    const acc = { id: db.nextAccountId++, name, username, password_hash, role, is_admin: !!is_admin, status, created_at: new Date().toISOString() };
    db.accounts.push(acc); db.workspaces[acc.id] = emptyWs(); localSave(db);
    return acc;
  },
  async byUsername(username) {
    const q = getSql();
    if (q) { const r = await q`SELECT * FROM accounts WHERE username=${username}`; return r[0] || null; }
    return localLoad().accounts.find(a => a.username === username) || null;
  },
  async byId(id) {
    const q = getSql();
    if (q) { const r = await q`SELECT * FROM accounts WHERE id=${id}`; return r[0] || null; }
    return localLoad().accounts.find(a => a.id === id) || null;
  },
  async listAccounts() {
    const q = getSql();
    if (q) return q`SELECT id,name,username,role,is_admin,status,created_at FROM accounts ORDER BY id`;
    return localLoad().accounts.map(({ password_hash, ...a }) => a);
  },
  async setStatus(id, status) {
    const q = getSql();
    if (q) { await q`UPDATE accounts SET status=${status} WHERE id=${id}`; return; }
    const db = localLoad(); const a = db.accounts.find(x => x.id === id); if (a) a.status = status; localSave(db);
  },
  async setPassword(id, password) {
    const q = getSql(); const password_hash = hashPass(password);
    if (q) { await q`UPDATE accounts SET password_hash=${password_hash} WHERE id=${id}`; return; }
    const db = localLoad(); const a = db.accounts.find(x => x.id === id); if (a) a.password_hash = password_hash; localSave(db);
  },
  async deleteAccount(id) {
    const q = getSql();
    if (q) { await q`DELETE FROM accounts WHERE id=${id}`; return; } // sessions/workspaces CASCADE
    const db = localLoad();
    db.accounts = db.accounts.filter(a => a.id !== id);
    db.sessions = db.sessions.filter(s => s.account_id !== id);
    delete db.workspaces[id]; localSave(db);
  },
  async createSession(accountId) {
    const token = crypto.randomBytes(32).toString('hex');
    const q = getSql();
    if (q) await q`INSERT INTO sessions(token_hash,account_id) VALUES(${sha(token)},${accountId})`;
    else { const db = localLoad(); db.sessions.push({ token_hash: sha(token), account_id: accountId }); localSave(db); }
    return token;
  },
  async sessionAccount(token) {
    const q = getSql();
    if (q) {
      const r = await q`SELECT a.* FROM sessions s JOIN accounts a ON a.id=s.account_id WHERE s.token_hash=${sha(token)}`;
      if (r[0]) await q`UPDATE sessions SET last_seen=now() WHERE token_hash=${sha(token)}`;
      return r[0] || null;
    }
    const db = localLoad();
    const s = db.sessions.find(x => x.token_hash === sha(token));
    return s ? db.accounts.find(a => a.id === s.account_id) || null : null;
  },
  async deleteSession(token) {
    const q = getSql();
    if (q) { await q`DELETE FROM sessions WHERE token_hash=${sha(token)}`; return; }
    const db = localLoad(); db.sessions = db.sessions.filter(s => s.token_hash !== sha(token)); localSave(db);
  },
  async deleteAccountSessions(accountId) {
    const q = getSql();
    if (q) { await q`DELETE FROM sessions WHERE account_id=${accountId}`; return; }
    const db = localLoad(); db.sessions = db.sessions.filter(s => s.account_id !== accountId); localSave(db);
  },
  async getWorkspace(accountId) {
    const q = getSql();
    if (q) {
      const r = await q`SELECT data FROM workspaces WHERE account_id=${accountId}`;
      return { ...emptyWs(), ...(r[0] ? r[0].data : {}) };
    }
    return { ...emptyWs(), ...(localLoad().workspaces[accountId] || {}) };
  },
  async saveWorkspace(accountId, data) {
    const q = getSql();
    if (q) {
      await q`INSERT INTO workspaces(account_id,data) VALUES(${accountId},${JSON.stringify(data)}::jsonb)
        ON CONFLICT(account_id) DO UPDATE SET data=EXCLUDED.data`;
      return;
    }
    const db = localLoad(); db.workspaces[accountId] = data; localSave(db);
  },
};

// ---------- HTTP helpers ----------
function send(res, code, obj) {
  res.statusCode = code;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.end(JSON.stringify(obj));
}
function readBody(req) {
  if (req.body && typeof req.body === 'object') return Promise.resolve(req.body);
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', (c) => { size += c.length; if (size > 8 * 1024 * 1024) { reject(new Error('too big')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => { try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}); } catch { reject(new Error('bad json')); } });
    req.on('error', reject);
  });
}
const cookieToken = (req) => {
  const m = /(?:^|;\s*)session=([^;]+)/.exec(req.headers.cookie || '');
  return m ? m[1] : null;
};
async function currentUser(req) {
  const t = cookieToken(req);
  if (!t) return null;
  const u = await store.sessionAccount(t);
  return u && u.status === 'active' ? u : null;
}
async function startSession(res, accountId) {
  const token = await store.createSession(accountId);
  res.setHeader('Set-Cookie',
    `session=${token}; HttpOnly; Path=/; Max-Age=${60 * 60 * 24 * 365}; SameSite=Lax${process.env.NODE_ENV === 'production' ? '; Secure' : ''}`);
}

module.exports = async (req, res) => {
  const p = new URL(req.url, 'http://x').pathname;
  try {
    if (process.env.NODE_ENV === 'production' && !process.env.DATABASE_URL) {
      return send(res, 500, { error: 'DATABASE_URL ما مضبوطاش في إعدادات الاستضافة' });
    }
    await ensureTables();

    if (p === '/api/state' && req.method === 'GET') {
      const u = await currentUser(req);
      return send(res, 200, { hasAdmin: await store.hasAdmin(), me: u ? publicUser(u) : null });
    }
    if (p === '/api/setup' && req.method === 'POST') {
      if (await store.hasAdmin()) return send(res, 403, { error: 'المدير تصايب من قبل' });
      const b = await readBody(req);
      if (!b.name || !b.username || !b.password || b.password.length < 6)
        return send(res, 400, { error: 'عمر الاسم واسم الدخول وكلمة سر من 6 حروف على الأقل' });
      const acc = await store.createAccount({ name: b.name.trim(), username: b.username.trim().toLowerCase(), password: b.password, role: 'مدير', is_admin: true, status: 'active' });
      await startSession(res, acc.id);
      return send(res, 200, { ok: true });
    }
    if (p === '/api/register' && req.method === 'POST') {
      const b = await readBody(req);
      if (!b.name || !b.username || !b.password || b.password.length < 6)
        return send(res, 400, { error: 'عمر كلشي وكلمة سر من 6 حروف على الأقل' });
      if (await store.byUsername(b.username.trim().toLowerCase()))
        return send(res, 409, { error: 'اسم الدخول مستعمل' });
      await store.createAccount({ name: b.name.trim(), username: b.username.trim().toLowerCase(), password: b.password, role: b.role === 'محامي' ? 'محامي' : 'كاتب', is_admin: false, status: 'pending' });
      return send(res, 200, { ok: true, message: 'تسجل الطلب، تسنى موافقة المدير' });
    }
    if (p === '/api/login' && req.method === 'POST') {
      const b = await readBody(req);
      const u = await store.byUsername(String(b.username || '').trim().toLowerCase());
      if (!u || !checkPass(String(b.password || ''), u.password_hash))
        return send(res, 401, { error: 'اسم الدخول ولا كلمة السر غلط' });
      if (u.status === 'pending') return send(res, 403, { error: 'الحساب باقي كيتسنى موافقة المدير' });
      if (u.status === 'disabled') return send(res, 403, { error: 'الحساب محبوس، تواصل مع المدير' });
      await startSession(res, u.id);
      return send(res, 200, { ok: true, me: publicUser(u) });
    }
    if (p === '/api/logout' && req.method === 'POST') {
      const t = cookieToken(req);
      if (t) await store.deleteSession(t);
      res.setHeader('Set-Cookie', 'session=; HttpOnly; Path=/; Max-Age=0');
      return send(res, 200, { ok: true });
    }

    const me = await currentUser(req);
    if (!me) return send(res, 401, { error: 'خاصك تدخل' });

    if (p === '/api/admin/users' && req.method === 'GET') {
      if (!me.is_admin) return send(res, 403, { error: 'غير المدير' });
      return send(res, 200, { users: await store.listAccounts() });
    }
    const adminAction = /^\/api\/admin\/users\/(\d+)\/(approve|disable|enable|delete|reset)$/.exec(p);
    if (adminAction && req.method === 'POST') {
      if (!me.is_admin) return send(res, 403, { error: 'غير المدير' });
      const id = Number(adminAction[1]), action = adminAction[2];
      const target = await store.byId(id);
      if (!target) return send(res, 404, { error: 'ما كاينش' });
      if (target.is_admin && action !== 'reset') return send(res, 403, { error: 'حساب المدير ما كيتبدلش من هنا' });
      if (action === 'approve' || action === 'enable') await store.setStatus(id, 'active');
      if (action === 'disable') { await store.setStatus(id, 'disabled'); await store.deleteAccountSessions(id); }
      if (action === 'delete') await store.deleteAccount(id);
      if (action === 'reset') {
        const b = await readBody(req);
        if (!b.password || b.password.length < 6) return send(res, 400, { error: 'كلمة سر جديدة من 6 حروف على الأقل' });
        await store.setPassword(id, b.password);
        await store.deleteAccountSessions(id);
      }
      return send(res, 200, { ok: true });
    }

    // Records CRUD — معزولة لكل حساب داخل workspace ديالو
    const rec = /^\/api\/(clients|cases|tasks|uploads)(?:\/(\d+))?$/.exec(p);
    if (rec && KINDS.includes(rec[1])) {
      const kind = rec[1], id = rec[2] ? Number(rec[2]) : null;
      const ws = await store.getWorkspace(me.id);
      if (req.method === 'GET' && !id) {
        return send(res, 200, { items: [...ws[kind]].sort((a, b) => b.id - a.id) });
      }
      if (req.method === 'POST' && !id) {
        const b = await readBody(req);
        if (kind === 'uploads' && b.dataUrl && b.dataUrl.length > 6 * 1024 * 1024)
          return send(res, 413, { error: 'الصورة كبيرة بزاف' });
        const item = { id: ws.nextId++, ...b };
        ws[kind].push(item);
        await store.saveWorkspace(me.id, ws);
        return send(res, 200, { ok: true, id: item.id });
      }
      if (req.method === 'PUT' && id) {
        const i = ws[kind].findIndex(x => x.id === id);
        if (i < 0) return send(res, 404, { error: 'ما كاينش' });
        ws[kind][i] = { id, ...(await readBody(req)) };
        await store.saveWorkspace(me.id, ws);
        return send(res, 200, { ok: true });
      }
      if (req.method === 'DELETE' && id) {
        const before = ws[kind].length;
        ws[kind] = ws[kind].filter(x => x.id !== id);
        if (ws[kind].length === before) return send(res, 404, { error: 'ما كاينش' });
        await store.saveWorkspace(me.id, ws);
        return send(res, 200, { ok: true });
      }
    }
    return send(res, 404, { error: 'not found' });
  } catch (e) {
    console.error(e);
    return send(res, 500, { error: 'وقع مشكل في السيرفر' });
  }
};
