// دليل المحامي والكتاب — Vercel serverless API + Neon Postgres
// الواجهة الجديدة: POST /api/actions بجسم {action,args} (نفس منطق ورسائل
// ts-spaces/ktb-lmhmy الأصلي)، مع بقاء endpoints القديمة للتوافق.
// التخزين: جداول Neon الحالية accounts/sessions/workspaces كما هي، مع أعمدة
// مضافة فقط بـADD COLUMN IF NOT EXISTS. بيانات كل حساب في workspaces.data
// بصيغة {v:2,...}، والصيغة القديمة كتترحل عند أول قراءة بلا مسح.
// بلا DATABASE_URL: fallback محلي ملف JSON (للاختبار فقط).
const crypto = require('node:crypto');
const { AsyncLocalStorage } = require('node:async_hooks');
// سياق التدقيق لكل طلب: شكون الفاعل + مداخل صريحة كتتسنى التفريغ
// لسجل التدقيق الثابت بعد ما تتحفظ البيانات.
const auditCtx = new AsyncLocalStorage();
const setAuditActor = (account, office) => {
  const ctx = auditCtx.getStore();
  if (ctx && account && office) ctx.actor = { account, office, ownerId: office.ownerId };
};
const fs = require('node:fs');
const path = require('node:path');

const MAX_FAILED = 5;
const LOCKOUT_MS = 5 * 60 * 1000;
const TRIAL_MS = 30 * 24 * 60 * 60 * 1000;
const MAX_FILE_BYTES = 11 * 1024 * 1024;
const MAX_BODY_BYTES = 17 * 1024 * 1024; // يكفي ~15MB base64 + JSON
const SESSION_MAX_MS = 30 * 24 * 60 * 60 * 1000;
const SESSION_IDLE_MS = 7 * 24 * 60 * 60 * 1000;
const SHARE_LINK_MS = 30 * 24 * 60 * 60 * 1000;
const MAX_OFFICE_FILE_BYTES = 200 * 1024 * 1024;
const SUBSCRIPTION_EXPIRED_MSG = 'سالات مدة التجربة ولا الاشتراك ديال هاد المكتب. البيانات باقية محفوظة، تواصل مع الإدارة باش تجدد وتكمل الخدمة.';
function subscriptionEndsAt(a) {
  if (!a || isAdminAccount(a)) return null;
  const paid = toMs(a.paid_until);
  if (paid !== null) return paid;
  let approved = toMs(a.approved_at);
  if (approved === null && a.status === 'active') approved = toMs(a.created_at);
  return approved === null ? null : approved + TRIAL_MS;
}
const subscriptionExpired = (a, now = Date.now()) => {
  const end = subscriptionEndsAt(a);
  return end !== null && end <= now;
};
function validCalendarDate(v) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(v || ''))) return false;
  const [y,m,d]=String(v).split('-').map(Number);
  const dt=new Date(Date.UTC(y,m-1,d));
  return dt.getUTCFullYear()===y && dt.getUTCMonth()===m-1 && dt.getUTCDate()===d;
}
function detectUploadType(bytes) {
  if (bytes.length>=3 && bytes[0]===0xff && bytes[1]===0xd8 && bytes[2]===0xff) return 'image/jpeg';
  if (bytes.length>=8 && bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))) return 'image/png';
  if (bytes.length>=12 && bytes.subarray(0,4).toString()==='RIFF' && bytes.subarray(8,12).toString()==='WEBP') return 'image/webp';
  if (bytes.length>=6 && ['GIF87a','GIF89a'].includes(bytes.subarray(0,6).toString())) return 'image/gif';
  if (bytes.length>=5 && bytes.subarray(0,5).toString()==='%PDF-') return 'application/pdf';
  return null;
}
const PUSH_HOST_SUFFIXES = ['fcm.googleapis.com','android.googleapis.com','updates.push.services.mozilla.com','web.push.apple.com','notify.windows.com','wns.windows.com'];
function validPushEndpoint(endpoint) {
  try {
    const u=new URL(endpoint);
    if (u.protocol!=='https:' || u.username || u.password || (u.port && u.port!=='443')) return false;
    const h=u.hostname.toLowerCase();
    return PUSH_HOST_SUFFIXES.some((x)=>h===x || h.endsWith('.'+x));
  } catch { return false; }
}
const COLLECTIONS = ['clients', 'cases', 'sessions', 'documents', 'tasks', 'files', 'savedDocuments'];

class ApiError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}
const fail = (message, status) => { throw new ApiError(message, status); };

/* ---------- كلمات السر والجلسات ---------- */
// نفس صيغة الحسابات الموجودة: salt:scryptHex — ما كتتبدلش.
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
/* ---------- الكود الثاني في التيليفون (TOTP، تطبيق مصادقة) ---------- */
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
function base32Encode(buf) {
  let bits = 0, val = 0, out = '';
  for (const b of buf) { val = (val << 8) | b; bits += 8;
    while (bits >= 5) { out += B32[(val >>> (bits - 5)) & 31]; bits -= 5; } }
  if (bits > 0) out += B32[(val << (5 - bits)) & 31];
  return out;
}
function base32Decode(str) {
  let bits = 0, val = 0; const out = [];
  for (const ch of String(str).toUpperCase().replace(/[^A-Z2-7]/g, '')) {
    val = (val << 5) | B32.indexOf(ch); bits += 5;
    if (bits >= 8) { out.push((val >>> (bits - 8)) & 255); bits -= 8; }
  }
  return Buffer.from(out);
}
function totpCode(secret, atMs) {
  const counter = Math.floor(atMs / 30000);
  const buf = Buffer.alloc(8); buf.writeBigUInt64BE(BigInt(counter));
  const h = crypto.createHmac('sha1', base32Decode(secret)).update(buf).digest();
  const o = h[h.length - 1] & 15;
  const code = ((h[o] & 127) << 24 | h[o + 1] << 16 | h[o + 2] << 8 | h[o + 3]) % 1000000;
  return String(code).padStart(6, '0');
}
function checkTotp(secret, code) {
  if (!secret || !/^\d{6}$/.test(String(code || ''))) return false;
  const now = Date.now();
  return [-30000, 0, 30000].some((d) => totpCode(secret, now + d) === String(code));
}
const normalizeUsername = (u) => String(u || '').trim().toLowerCase();
const toMs = (v) => {
  if (v === null || v === undefined || v === '') return null;
  if (v instanceof Date) return v.getTime();
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  const t = Date.parse(v);
  return Number.isNaN(t) ? null : t;
};
const isAdminAccount = (a) => !!a && (!!a.is_admin || a.role === 'مدير' || a.role === 'admin');
const professionOf = (a) => {
  if (a.profession === 'lawyer' || a.profession === 'محامي') return 'lawyer';
  if (a.profession === 'clerk' || a.profession === 'كاتب') return 'clerk';
  return a.role === 'محامي' || a.role === 'lawyer' ? 'lawyer' : 'clerk';
};
const arabicRoleOf = (a) => (isAdminAccount(a) ? 'مدير' : professionOf(a) === 'lawyer' ? 'محامي' : 'كاتب');

function accountOut(a) {
  let approvedAt = toMs(a.approved_at);
  // الحسابات القديمة active بلا approved_at: البداية هي created_at (في الرد فقط).
  if (approvedAt === null && a.status === 'active') approvedAt = toMs(a.created_at);
  return {
    id: a.id,
    name: a.name,
    username: a.username,
    profession: professionOf(a),
    role: isAdminAccount(a) ? 'admin' : 'member',
    status: a.status,
    isPrimary: !!a.is_primary,
    createdAt: toMs(a.created_at) || 0,
    lastLoginAt: toMs(a.last_login_at),
    approvedAt,
    trialEndsAt: approvedAt === null ? null : approvedAt + TRIAL_MS,
    paidUntil: toMs(a.paid_until), totpEnabled: !!a.totp_enabled,
    mustChangePassword: !!a.must_change_password,
    passwordNoticeAt: toMs(a.password_notice_at),
    passwordNoticeBy: a.password_notice_by || '',
  };
}
const publicUser = (u) => ({
  id: u.id, name: u.name, username: u.username,
  role: arabicRoleOf(u), is_admin: isAdminAccount(u), status: u.status,
});

/* ---------- طبقة التخزين ---------- */
let sql = null;
let sqlUrl = null;
let tablesReady = null;
function getSql() {
  const url = process.env.DATABASE_URL;
  if (!url) return null;
  if (!sql || sqlUrl !== url) {
    const { neon } = require('@neondatabase/serverless');
    sql = neon(url);
    sqlUrl = url;
    tablesReady = null;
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
      // أعمدة مضافة فقط — بلا مسح ولا تبديل الموجود.
      await q`ALTER TABLE accounts ADD COLUMN IF NOT EXISTS profession TEXT`;
      await q`ALTER TABLE accounts ADD COLUMN IF NOT EXISTS is_primary BOOLEAN NOT NULL DEFAULT FALSE`;
      await q`ALTER TABLE accounts ADD COLUMN IF NOT EXISTS failed_attempts INTEGER NOT NULL DEFAULT 0`;
      await q`ALTER TABLE accounts ADD COLUMN IF NOT EXISTS locked_until TIMESTAMPTZ`;
      await q`ALTER TABLE accounts ADD COLUMN IF NOT EXISTS last_login_at TIMESTAMPTZ`;
      await q`ALTER TABLE accounts ADD COLUMN IF NOT EXISTS approved_at TIMESTAMPTZ`;
      await q`ALTER TABLE accounts ADD COLUMN IF NOT EXISTS paid_until TIMESTAMPTZ`;
      await q`ALTER TABLE accounts ADD COLUMN IF NOT EXISTS totp_secret TEXT`;
      await q`ALTER TABLE accounts ADD COLUMN IF NOT EXISTS totp_enabled BOOLEAN NOT NULL DEFAULT FALSE`;
      // استرجاع كلمة السر من المدير: مؤقتة مهشية، 15 دقيقة، مرة وحدة.
      await q`ALTER TABLE accounts ADD COLUMN IF NOT EXISTS temp_password_hash TEXT`;
      await q`ALTER TABLE accounts ADD COLUMN IF NOT EXISTS temp_expires_at TIMESTAMPTZ`;
      await q`ALTER TABLE accounts ADD COLUMN IF NOT EXISTS must_change_password BOOLEAN NOT NULL DEFAULT FALSE`;
      await q`ALTER TABLE accounts ADD COLUMN IF NOT EXISTS password_notice_at TIMESTAMPTZ`;
      await q`ALTER TABLE accounts ADD COLUMN IF NOT EXISTS password_notice_by TEXT`;
      await q`ALTER TABLE accounts ADD COLUMN IF NOT EXISTS totp_failed_attempts INTEGER NOT NULL DEFAULT 0`;
      // روابط الموكّل الخاصة: غير hash ديال token كيتخزن هنا للبحث السريع.
      // المكتب والفريق: مول المكتب هو صاحب workspace، والأعضاء كيدخلو
      // لبيانات مكتبو بحساباتهم. عضو في مكتب واحد فقط (member_id فريد).
      await q`CREATE TABLE IF NOT EXISTS office_members(
        id SERIAL PRIMARY KEY,
        owner_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
        member_id INTEGER NOT NULL UNIQUE REFERENCES accounts(id) ON DELETE CASCADE,
        team_role TEXT NOT NULL DEFAULT 'clerk',
        created_at TIMESTAMPTZ DEFAULT now())`;
      await q`CREATE TABLE IF NOT EXISTS office_invites(
        code_hash TEXT PRIMARY KEY,
        owner_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
        team_role TEXT NOT NULL DEFAULT 'clerk',
        expires_at TIMESTAMPTZ NOT NULL,
        created_at TIMESTAMPTZ DEFAULT now())`;
      // سجل تدقيق ثابت: حتى واحد ما يقدر يبدل ولا يمسح منو (trigger).
      await q`CREATE TABLE IF NOT EXISTS audit_log(
        id SERIAL PRIMARY KEY,
        owner_id INTEGER NOT NULL,
        actor_id INTEGER,
        actor_name TEXT,
        role TEXT,
        action TEXT,
        entity TEXT,
        entity_id INTEGER,
        detail TEXT,
        before JSONB,
        after JSONB,
        at TIMESTAMPTZ DEFAULT now())`;
      await q`CREATE INDEX IF NOT EXISTS audit_log_owner_at ON audit_log(owner_id, at DESC)`;
      await q`CREATE OR REPLACE FUNCTION audit_log_immutable() RETURNS trigger AS $$
        BEGIN RAISE EXCEPTION 'audit_log is immutable: سجل التدقيق ما كيتبدلش وما كيتمسحش'; END;
        $$ LANGUAGE plpgsql`;
      await q`DO $$ BEGIN
        IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname='audit_log_no_update_delete') THEN
          CREATE TRIGGER audit_log_no_update_delete BEFORE UPDATE OR DELETE ON audit_log
          FOR EACH ROW EXECUTE FUNCTION audit_log_immutable();
        END IF;
        IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname='audit_log_no_truncate') THEN
          CREATE TRIGGER audit_log_no_truncate BEFORE TRUNCATE ON audit_log
          FOR EACH STATEMENT EXECUTE FUNCTION audit_log_immutable();
        END IF;
      END $$`;
      // نسخ احتياطية يومية كاملة (30 يوم) في جدول بوحدو.
      await q`CREATE TABLE IF NOT EXISTS office_backups(
        id SERIAL PRIMARY KEY,
        owner_id INTEGER NOT NULL,
        backup_date DATE NOT NULL,
        at TIMESTAMPTZ DEFAULT now(),
        data JSONB NOT NULL,
        UNIQUE(owner_id, backup_date))`;
      // اشتراكات التنبيهات: Web Push للمتصفح/PWA، وFCM من بعد للـAPK.
      await q`CREATE TABLE IF NOT EXISTS push_subscriptions(
        id SERIAL PRIMARY KEY,
        account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
        provider TEXT NOT NULL DEFAULT 'webpush',
        endpoint TEXT NOT NULL UNIQUE,
        keys JSONB NOT NULL DEFAULT '{}'::jsonb,
        user_agent TEXT,
        created_at TIMESTAMPTZ DEFAULT now(),
        last_seen TIMESTAMPTZ DEFAULT now())`;
      await q`CREATE INDEX IF NOT EXISTS push_subscriptions_account ON push_subscriptions(account_id)`;
      await q`CREATE TABLE IF NOT EXISTS case_shares(
        token_hash TEXT PRIMARY KEY,
        account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
        case_id INTEGER NOT NULL,
        created_at TIMESTAMPTZ DEFAULT now())`;
      await q`ALTER TABLE case_shares ADD COLUMN IF NOT EXISTS expires_at TIMESTAMPTZ`;
      // بوابة الموكّل: حسابات موكّلين منفصلة تماماً على حسابات المكتب،
      // جلسات مهشية، وربط بمكتب+موكّل ما كيتفعل غير بموافقة المحامي.
      await q`CREATE TABLE IF NOT EXISTS client_portal_accounts(
        id SERIAL PRIMARY KEY, name TEXT NOT NULL, phone TEXT UNIQUE NOT NULL,
        password_hash TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'active',
        failed_attempts INTEGER NOT NULL DEFAULT 0, locked_until TIMESTAMPTZ,
        created_at TIMESTAMPTZ DEFAULT now(), last_login_at TIMESTAMPTZ)`;
      await q`CREATE TABLE IF NOT EXISTS client_portal_links(
        id SERIAL PRIMARY KEY,
        portal_account_id INTEGER NOT NULL REFERENCES client_portal_accounts(id) ON DELETE CASCADE,
        owner_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
        client_id INTEGER NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending',
        requested_at TIMESTAMPTZ DEFAULT now(), decided_at TIMESTAMPTZ, decided_by INTEGER,
        UNIQUE(portal_account_id, owner_id, client_id))`;
      await q`CREATE INDEX IF NOT EXISTS client_portal_links_owner ON client_portal_links(owner_id, status)`;
      await q`CREATE TABLE IF NOT EXISTS client_portal_sessions(
        token_hash TEXT PRIMARY KEY,
        portal_account_id INTEGER NOT NULL REFERENCES client_portal_accounts(id) ON DELETE CASCADE,
        created_at TIMESTAMPTZ DEFAULT now(), last_seen TIMESTAMPTZ DEFAULT now())`;
      await q`CREATE TABLE IF NOT EXISTS client_portal_attempts(
        key_hash TEXT NOT NULL, at TIMESTAMPTZ DEFAULT now())`;
      await q`CREATE INDEX IF NOT EXISTS client_portal_attempts_key_at ON client_portal_attempts(key_hash, at DESC)`;
    })().catch((e) => { tablesReady = null; throw e; });
  }
  await tablesReady;
}

// fallback محلي (تطوير/اختبار فقط) — نفس شكل الصفوف ديال Neon.
const localFile = () =>
  process.env.LOCAL_DATA_FILE || path.join(__dirname, '..', 'data', 'local.json');
function localLoad() {
  let db;
  try { db = JSON.parse(fs.readFileSync(localFile(), 'utf8')); }
  catch { db = {}; }
  if (!Array.isArray(db.accounts)) db.accounts = [];
  if (!Array.isArray(db.sessions)) db.sessions = [];
  if (!db.workspaces || typeof db.workspaces !== 'object') db.workspaces = {};
  if (!Array.isArray(db.caseShares)) db.caseShares = [];
  if (!Array.isArray(db.officeMembers)) db.officeMembers = [];
  if (!Array.isArray(db.officeInvites)) db.officeInvites = [];
  if (!Array.isArray(db.auditLog)) db.auditLog = [];
  if (!Array.isArray(db.officeBackups)) db.officeBackups = [];
  if (!Array.isArray(db.pushSubscriptions)) db.pushSubscriptions = [];
  if (!Array.isArray(db.portalAccounts)) db.portalAccounts = [];
  if (!Array.isArray(db.portalLinks)) db.portalLinks = [];
  if (!Array.isArray(db.portalSessions)) db.portalSessions = [];
  if (!Array.isArray(db.portalAttempts)) db.portalAttempts = [];
  if (!db.nextAccountId) {
    db.nextAccountId = db.accounts.reduce((m, a) => Math.max(m, a.id || 0), 0) + 1;
  }
  return db;
}
function localSave(db) {
  const file = localFile();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(db));
  fs.renameSync(tmp, file);
}

const ACCOUNT_COLUMNS = [
  'name', 'username', 'password_hash', 'role', 'is_admin', 'status', 'profession',
  'is_primary', 'failed_attempts', 'locked_until', 'last_login_at', 'approved_at', 'paid_until', 'totp_secret', 'totp_enabled',
  'temp_password_hash', 'temp_expires_at', 'must_change_password', 'password_notice_at', 'password_notice_by', 'totp_failed_attempts',
];
const TIME_COLUMNS = new Set(['locked_until', 'last_login_at', 'approved_at', 'paid_until',
  'temp_expires_at', 'password_notice_at']);
const dbValue = (col, v) => {
  if (v === undefined) return null;
  if (TIME_COLUMNS.has(col)) {
    const ms = toMs(v);
    return ms === null ? null : new Date(ms).toISOString();
  }
  return v;
};

const store = {
  async countAccounts() {
    const q = getSql();
    if (q) { const r = await q`SELECT COUNT(*)::int c FROM accounts`; return r[0].c; }
    return localLoad().accounts.length;
  },
  async hasAdmin() {
    const q = getSql();
    if (q) {
      const r = await q`SELECT COUNT(*)::int c FROM accounts WHERE is_admin=TRUE OR role='مدير'`;
      return r[0].c > 0;
    }
    return localLoad().accounts.some(isAdminAccount);
  },
  async createAccount(fields) {
    const q = getSql();
    const row = {
      name: fields.name, username: fields.username, password_hash: fields.password_hash,
      role: fields.role, is_admin: !!fields.is_admin, status: fields.status,
      profession: fields.profession || null, is_primary: !!fields.is_primary,
      failed_attempts: 0, locked_until: null, last_login_at: null,
      approved_at: fields.approved_at ? new Date(fields.approved_at).toISOString() : null,
      paid_until: null,
    };
    if (q) {
      try {
        const r = await q`INSERT INTO accounts(name,username,password_hash,role,is_admin,status,profession,is_primary,approved_at)
          VALUES(${row.name},${row.username},${row.password_hash},${row.role},${row.is_admin},${row.status},${row.profession},${row.is_primary},${row.approved_at})
          RETURNING *`;
        await q`INSERT INTO workspaces(account_id,data) VALUES(${r[0].id},${JSON.stringify(emptyWs())}::jsonb) ON CONFLICT DO NOTHING`;
        return r[0];
      } catch (e) {
        if (e && e.code === '23505') fail('هاد اسم الدخول مستعمل، اختار واحد آخر');
        throw e;
      }
    }
    const db = localLoad();
    const acc = { id: db.nextAccountId++, ...row, created_at: new Date().toISOString() };
    db.accounts.push(acc);
    db.workspaces[acc.id] = emptyWs();
    localSave(db);
    return acc;
  },
  async byUsername(username) {
    const q = getSql();
    const u = normalizeUsername(username);
    if (q) { const r = await q`SELECT * FROM accounts WHERE lower(username)=${u}`; return r[0] || null; }
    return localLoad().accounts.find((a) => normalizeUsername(a.username) === u) || null;
  },
  async byId(id) {
    const q = getSql();
    if (q) { const r = await q`SELECT * FROM accounts WHERE id=${id}`; return r[0] || null; }
    return localLoad().accounts.find((a) => a.id === id) || null;
  },
  async listAccounts() {
    const q = getSql();
    if (q) return q`SELECT * FROM accounts ORDER BY id`;
    return [...localLoad().accounts].sort((a, b) => a.id - b.id);
  },
  async updateAccount(id, fields) {
    const cols = Object.keys(fields).filter((c) => ACCOUNT_COLUMNS.includes(c));
    if (!cols.length) return;
    const q = getSql();
    if (q) {
      const sets = cols.map((c, i) => `${c}=$${i + 1}`).join(', ');
      await q.query(
        `UPDATE accounts SET ${sets} WHERE id=$${cols.length + 1}`,
        [...cols.map((c) => dbValue(c, fields[c])), id],
      );
      return;
    }
    const db = localLoad();
    const a = db.accounts.find((x) => x.id === id);
    if (a) {
      for (const c of cols) a[c] = TIME_COLUMNS.has(c) ? dbValue(c, fields[c]) : fields[c];
      localSave(db);
    }
  },
  async setPrimary(id) {
    const q = getSql();
    if (q) {
      await q`UPDATE accounts SET is_primary=FALSE`;
      await q`UPDATE accounts SET is_primary=TRUE WHERE id=${id}`;
      return;
    }
    const db = localLoad();
    db.accounts.forEach((a) => { a.is_primary = a.id === id; });
    localSave(db);
  },
  async deleteAccount(id) {
    const q = getSql();
    if (q) {
      await q`DELETE FROM sessions WHERE account_id=${id}`;
      await q`DELETE FROM workspaces WHERE account_id=${id}`;
      await q`DELETE FROM accounts WHERE id=${id}`;
      return;
    }
    const db = localLoad();
    db.accounts = db.accounts.filter((a) => a.id !== id);
    db.sessions = db.sessions.filter((s) => s.account_id !== id);
    db.caseShares = db.caseShares.filter((x) => x.account_id !== id);
    db.officeMembers = db.officeMembers.filter((x) => x.owner_id !== id && x.member_id !== id);
    db.officeInvites = db.officeInvites.filter((x) => x.owner_id !== id);
    db.officeBackups = (db.officeBackups || []).filter((x) => x.owner_id !== id);
    db.pushSubscriptions = (db.pushSubscriptions || []).filter((x) => x.account_id !== id);
    db.portalLinks = (db.portalLinks || []).filter((x) => x.owner_id !== id);
    delete db.workspaces[id];
    localSave(db);
  },
  async createSession(accountId) {
    const token = crypto.randomBytes(32).toString('hex');
    const q = getSql();
    if (q) await q`INSERT INTO sessions(token_hash,account_id) VALUES(${sha(token)},${accountId})`;
    else {
      const db = localLoad();
      const now = new Date().toISOString();
      db.sessions.push({ token_hash: sha(token), account_id: accountId, created_at: now, last_seen: now });
      localSave(db);
    }
    return token;
  },
  // الجلسة كتبقى حتى logout (بلا انتهاء عملي)؛ pending/disabled ما كيدخلوش.
  async sessionAccount(token) {
    if (!token || typeof token !== 'string' || token.length > 200) return null;
    const q = getSql();
    let account = null; let sess = null;
    if (q) {
      const r = await q`SELECT a.*, s.created_at AS session_created_at, s.last_seen AS session_last_seen FROM sessions s JOIN accounts a ON a.id=s.account_id WHERE s.token_hash=${sha(token)}`;
      account = r[0] || null; sess = account;
    } else {
      const db = localLoad();
      const s = db.sessions.find((x) => x.token_hash === sha(token));
      if (s) {
        account = db.accounts.find((a) => a.id === s.account_id) || null;
        sess = { session_created_at: s.created_at, session_last_seen: s.last_seen };
      }
    }
    if (!account || account.status !== 'active') return null;
    const created = toMs(sess.session_created_at), seen = toMs(sess.session_last_seen) || created;
    if (!created || Date.now()-created > SESSION_MAX_MS || Date.now()-seen > SESSION_IDLE_MS) {
      await store.deleteSession(token); return null;
    }
    if (Date.now()-seen > 3600e3) {
      if (q) await q`UPDATE sessions SET last_seen=now() WHERE token_hash=${sha(token)}`;
      else { const db=localLoad(); const s=db.sessions.find((x)=>x.token_hash===sha(token)); if(s){s.last_seen=new Date().toISOString(); localSave(db);} }
    }
    return account;
  },
  async deleteSession(token) {
    if (!token) return;
    const q = getSql();
    if (q) { await q`DELETE FROM sessions WHERE token_hash=${sha(token)}`; return; }
    const db = localLoad();
    db.sessions = db.sessions.filter((s) => s.token_hash !== sha(token));
    localSave(db);
  },
  async deleteAccountSessions(accountId, exceptToken) {
    const q = getSql();
    if (q) {
      if (exceptToken) {
        await q`DELETE FROM sessions WHERE account_id=${accountId} AND token_hash<>${sha(exceptToken)}`;
      } else {
        await q`DELETE FROM sessions WHERE account_id=${accountId}`;
      }
      return;
    }
    const db = localLoad();
    db.sessions = db.sessions.filter(
      (s) => s.account_id !== accountId || (exceptToken && s.token_hash === sha(exceptToken)),
    );
    localSave(db);
  },
  async getWorkspaceRaw(accountId) {
    const q = getSql();
    if (q) {
      const r = await q`SELECT data FROM workspaces WHERE account_id=${accountId}`;
      return r[0] ? r[0].data : null;
    }
    const data = localLoad().workspaces[accountId];
    return data === undefined ? null : data;
  },
  async saveWorkspace(accountId, data) {
    const expected = Number.isInteger(data && data._version) ? data._version : 0;
    const next = { ...data, _version: expected + 1 };
    const q = getSql();
    if (q) {
      const r = await q`INSERT INTO workspaces(account_id,data) VALUES(${accountId},${JSON.stringify(next)}::jsonb)
        ON CONFLICT(account_id) DO UPDATE SET data=EXCLUDED.data
        WHERE COALESCE((workspaces.data->>'_version')::int,0)=${expected}
        RETURNING account_id`;
      if (!r.length) { const e=new Error('workspace conflict'); e.code='WS_CONFLICT'; throw e; }
      data._version = expected + 1;
      return;
    }
    const db = localLoad();
    const cur = db.workspaces[accountId];
    const curVer = cur && Number.isInteger(cur._version) ? cur._version : 0;
    if (cur !== undefined && curVer !== expected) { const e=new Error('workspace conflict'); e.code='WS_CONFLICT'; throw e; }
    db.workspaces[accountId] = next;
    localSave(db);
    data._version = expected + 1;
  },
  async recordLoginFailure(id) {
    const q=getSql();
    if (q) {
      const r=await q`UPDATE accounts SET
        locked_until=CASE WHEN failed_attempts+1>=${MAX_FAILED} THEN now()+(${LOCKOUT_MS}::int * interval '1 millisecond') ELSE locked_until END,
        failed_attempts=CASE WHEN failed_attempts+1>=${MAX_FAILED} THEN 0 ELSE failed_attempts+1 END
        WHERE id=${id} RETURNING failed_attempts, locked_until`;
      return r[0]||null;
    }
    const db=localLoad(); const a=db.accounts.find((x)=>x.id===id); if(!a) return null;
    const failed=(a.failed_attempts||0)+1;
    a.failed_attempts=failed>=MAX_FAILED?0:failed;
    if(failed>=MAX_FAILED) a.locked_until=new Date(Date.now()+LOCKOUT_MS).toISOString();
    localSave(db); return a;
  },
  async recordTotpFailure(id) {
    const q=getSql();
    if (q) {
      const r=await q`UPDATE accounts SET
        locked_until=CASE WHEN totp_failed_attempts+1>=${MAX_FAILED} THEN now()+(${LOCKOUT_MS}::int * interval '1 millisecond') ELSE locked_until END,
        totp_failed_attempts=CASE WHEN totp_failed_attempts+1>=${MAX_FAILED} THEN 0 ELSE totp_failed_attempts+1 END
        WHERE id=${id} RETURNING totp_failed_attempts, locked_until`;
      return r[0]||null;
    }
    const db=localLoad(); const a=db.accounts.find((x)=>x.id===id); if(!a) return null;
    const failed=(a.totp_failed_attempts||0)+1;
    a.totp_failed_attempts=failed>=MAX_FAILED?0:failed;
    if(failed>=MAX_FAILED) a.locked_until=new Date(Date.now()+LOCKOUT_MS).toISOString();
    localSave(db); return a;
  },
  async consumeOfficeInvite(codeHash) {
    const q=getSql();
    if (q) { const r=await q`DELETE FROM office_invites WHERE code_hash=${codeHash} RETURNING *`; return r[0]||null; }
    const db=localLoad(); const i=db.officeInvites.findIndex((x)=>x.code_hash===codeHash);
    if(i<0) return null; const [row]=db.officeInvites.splice(i,1); localSave(db); return row;
  },
  async setCaseShare(tokenHash, accountId, caseId, expiresAt) {
    const q = getSql();
    if (q) {
      await q`DELETE FROM case_shares WHERE account_id=${accountId} AND case_id=${caseId}`;
      await q`INSERT INTO case_shares(token_hash,account_id,case_id,expires_at) VALUES(${tokenHash},${accountId},${caseId},${expiresAt?new Date(expiresAt).toISOString():null})`;
      return;
    }
    const db = localLoad();
    db.caseShares = db.caseShares.filter((x) => !(x.account_id === accountId && x.case_id === caseId));
    db.caseShares.push({ token_hash: tokenHash, account_id: accountId, case_id: caseId, created_at: new Date().toISOString(), expires_at: expiresAt?new Date(expiresAt).toISOString():null });
    localSave(db);
  },
  async deleteCaseShares(accountId, caseIds) {
    const ids = caseIds === null ? null : new Set(caseIds);
    const q = getSql();
    if (q) {
      if (ids === null) await q`DELETE FROM case_shares WHERE account_id=${accountId}`;
      else for (const id of ids) await q`DELETE FROM case_shares WHERE account_id=${accountId} AND case_id=${id}`;
      return;
    }
    const db = localLoad();
    db.caseShares = db.caseShares.filter((x) => x.account_id !== accountId || (ids && !ids.has(x.case_id)));
    localSave(db);
  },
  async findCaseShare(tokenHash) {
    const q = getSql();
    if (q) {
      const r = await q`SELECT account_id, case_id, expires_at FROM case_shares WHERE token_hash=${tokenHash}`;
      return r[0] ? { accountId: r[0].account_id, caseId: r[0].case_id, expiresAt: toMs(r[0].expires_at) } : null;
    }
    const x = localLoad().caseShares.find((y) => y.token_hash === tokenHash);
    return x ? { accountId: x.account_id, caseId: x.case_id, expiresAt: toMs(x.expires_at) } : null;
  },
  async membershipOf(memberId) {
    const q = getSql();
    if (q) {
      const r = await q`SELECT * FROM office_members WHERE member_id=${memberId}`;
      return r[0] || null;
    }
    return localLoad().officeMembers.find((x) => x.member_id === memberId) || null;
  },
  async officeMembers(ownerId) {
    const q = getSql();
    if (q) return q`SELECT * FROM office_members WHERE owner_id=${ownerId} ORDER BY id`;
    return localLoad().officeMembers.filter((x) => x.owner_id === ownerId);
  },
  async addOfficeMember(ownerId, memberId, teamRole) {
    const q = getSql();
    if (q) {
      await q`INSERT INTO office_members(owner_id,member_id,team_role) VALUES(${ownerId},${memberId},${teamRole})
        ON CONFLICT(member_id) DO UPDATE SET owner_id=EXCLUDED.owner_id, team_role=EXCLUDED.team_role`;
      return;
    }
    const db = localLoad();
    db.officeMembers = db.officeMembers.filter((x) => x.member_id !== memberId);
    db.officeMembers.push({ id: db.officeMembers.reduce((m, x) => Math.max(m, x.id || 0), 0) + 1,
      owner_id: ownerId, member_id: memberId, team_role: teamRole, created_at: new Date().toISOString() });
    localSave(db);
  },
  async removeOfficeMember(ownerId, memberId) {
    const q = getSql();
    if (q) { await q`DELETE FROM office_members WHERE owner_id=${ownerId} AND member_id=${memberId}`; return; }
    const db = localLoad();
    db.officeMembers = db.officeMembers.filter((x) => !(x.owner_id === ownerId && x.member_id === memberId));
    localSave(db);
  },
  async setOfficeMemberRole(ownerId, memberId, teamRole) {
    const q = getSql();
    if (q) { await q`UPDATE office_members SET team_role=${teamRole} WHERE owner_id=${ownerId} AND member_id=${memberId}`; return; }
    const db = localLoad();
    const m = db.officeMembers.find((x) => x.owner_id === ownerId && x.member_id === memberId);
    if (m) { m.team_role = teamRole; localSave(db); }
  },
  async createOfficeInvite(codeHash, ownerId, teamRole, expiresAt) {
    const q = getSql();
    if (q) {
      await q`INSERT INTO office_invites(code_hash,owner_id,team_role,expires_at)
        VALUES(${codeHash},${ownerId},${teamRole},${new Date(expiresAt).toISOString()})`;
      return;
    }
    const db = localLoad();
    db.officeInvites.push({ code_hash: codeHash, owner_id: ownerId, team_role: teamRole,
      expires_at: new Date(expiresAt).toISOString(), created_at: new Date().toISOString() });
    localSave(db);
  },
  async findOfficeInvite(codeHash) {
    const q = getSql();
    if (q) {
      const r = await q`SELECT * FROM office_invites WHERE code_hash=${codeHash}`;
      return r[0] || null;
    }
    return localLoad().officeInvites.find((x) => x.code_hash === codeHash) || null;
  },
  async deleteOfficeInvite(codeHash) {
    const q = getSql();
    if (q) { await q`DELETE FROM office_invites WHERE code_hash=${codeHash}`; return; }
    const db = localLoad();
    db.officeInvites = db.officeInvites.filter((x) => x.code_hash !== codeHash);
    localSave(db);
  },
  // إلغاء أكواد الدخول القديمة ديال المدير ملي يتصايب كود جديد.
  async deleteEntryCodes(ownerId) {
    const q = getSql();
    if (q) { await q`DELETE FROM office_invites WHERE owner_id=${ownerId} AND team_role='entry'`; return; }
    const db = localLoad();
    db.officeInvites = db.officeInvites.filter((x) => !(x.owner_id === ownerId && x.team_role === 'entry'));
    localSave(db);
  },
  // سجل التدقيق: غير الزيادة والقراءة — ما كاين حتى update/delete هنا
  // ولا في الـactions، وفي Postgres الـtrigger كيرفضهم حتى من برا.
  async appendAudit(ownerId, entries) {
    if (!entries.length) return;
    const q = getSql();
    if (q) {
      for (const e of entries) {
        await q`INSERT INTO audit_log(owner_id,actor_id,actor_name,role,action,entity,entity_id,detail,before,after,at)
          VALUES(${ownerId},${e.actorId},${e.actorName},${e.role},${e.action},${e.entity},${e.entityId},${e.detail},
          ${e.before === null || e.before === undefined ? null : JSON.stringify(e.before)}::jsonb,
          ${e.after === null || e.after === undefined ? null : JSON.stringify(e.after)}::jsonb,
          ${new Date(e.at || Date.now()).toISOString()})`;
      }
      return;
    }
    const db = localLoad();
    let nextId = db.auditLog.reduce((m, x) => Math.max(m, x.id || 0), 0) + 1;
    for (const e of entries) db.auditLog.push({ id: nextId++, owner_id: ownerId, ...e });
    localSave(db);
  },
  async listAudit(ownerId, limit = 300) {
    const q = getSql();
    if (q) {
      const r = await q`SELECT * FROM audit_log WHERE owner_id=${ownerId} ORDER BY id DESC LIMIT ${limit}`;
      return r.map((x) => ({
        id: x.id, actorId: x.actor_id, actorName: x.actor_name || '', role: x.role || '',
        action: x.action || '', entity: x.entity || '', entityId: x.entity_id,
        detail: x.detail || '', before: x.before ?? null, after: x.after ?? null,
        at: toMs(x.at) || 0,
      }));
    }
    return localLoad().auditLog.filter((x) => x.owner_id === ownerId)
      .slice(-limit).reverse()
      .map(({ owner_id, ...rest }) => ({ before: null, after: null, ...rest }));
  },
  async upsertOfficeBackup(ownerId, date, data) {
    const q = getSql();
    if (q) {
      await q`INSERT INTO office_backups(owner_id,backup_date,at,data)
        VALUES(${ownerId},${date},now(),${JSON.stringify(data)}::jsonb)
        ON CONFLICT(owner_id,backup_date) DO UPDATE SET at=now(), data=EXCLUDED.data`;
      // الاحتفاظ بآخر 30 نسخة فقط.
      await q`DELETE FROM office_backups WHERE owner_id=${ownerId} AND id NOT IN
        (SELECT id FROM office_backups WHERE owner_id=${ownerId} ORDER BY backup_date DESC LIMIT 30)`;
      return;
    }
    const db = localLoad();
    db.officeBackups = db.officeBackups.filter((b) => !(b.owner_id === ownerId && b.date === date));
    db.officeBackups.push({ id: db.officeBackups.reduce((m, x) => Math.max(m, x.id || 0), 0) + 1,
      owner_id: ownerId, date, at: Date.now(), data });
    const mine = db.officeBackups.filter((b) => b.owner_id === ownerId)
      .sort((a, b) => (a.date < b.date ? 1 : -1));
    const keep = new Set(mine.slice(0, 30).map((b) => b.id));
    db.officeBackups = db.officeBackups.filter((b) => b.owner_id !== ownerId || keep.has(b.id));
    localSave(db);
  },
  async listOfficeBackups(ownerId) {
    const q = getSql();
    if (q) {
      const r = await q`SELECT backup_date, at FROM office_backups WHERE owner_id=${ownerId}
        ORDER BY backup_date DESC LIMIT 30`;
      return r.map((x) => ({
        date: x.backup_date instanceof Date ? x.backup_date.toISOString().slice(0, 10) : String(x.backup_date).slice(0, 10),
        at: toMs(x.at) || 0, source: 'table',
      }));
    }
    return localLoad().officeBackups.filter((b) => b.owner_id === ownerId)
      .map((b) => ({ date: b.date, at: b.at, source: 'table' }))
      .sort((a, b) => (a.date < b.date ? 1 : -1)).slice(0, 30);
  },
  async getOfficeBackup(ownerId, date) {
    const q = getSql();
    if (q) {
      const r = await q`SELECT data, at FROM office_backups WHERE owner_id=${ownerId} AND backup_date=${date}`;
      return r[0] ? { date, at: toMs(r[0].at) || 0, data: r[0].data } : null;
    }
    const b = localLoad().officeBackups.find((x) => x.owner_id === ownerId && x.date === date);
    return b ? { date: b.date, at: b.at, data: b.data } : null;
  },
  async upsertPushSubscription(accountId, provider, endpoint, keys, userAgent) {
    const q = getSql();
    if (q) {
      const r=await q`INSERT INTO push_subscriptions(account_id,provider,endpoint,keys,user_agent,last_seen)
        VALUES(${accountId},${provider},${endpoint},${JSON.stringify(keys || {})}::jsonb,${userAgent || ''},now())
        ON CONFLICT(endpoint) DO UPDATE SET provider=EXCLUDED.provider, keys=EXCLUDED.keys,
          user_agent=EXCLUDED.user_agent, last_seen=now()
        WHERE push_subscriptions.account_id=EXCLUDED.account_id RETURNING id`;
      if(!r.length) fail('هاد اشتراك التنبيهات مربوط بحساب آخر',403);
      return;
    }
    const db = localLoad();
    const existing=db.pushSubscriptions.find((x)=>x.endpoint===endpoint);
    if(existing && existing.account_id!==accountId) fail('هاد اشتراك التنبيهات مربوط بحساب آخر',403);
    db.pushSubscriptions = db.pushSubscriptions.filter((x) => x.endpoint !== endpoint);
    db.pushSubscriptions.push({ id: db.pushSubscriptions.reduce((m,x)=>Math.max(m,x.id||0),0)+1,
      account_id: accountId, provider, endpoint, keys: keys || {},
      user_agent: userAgent || '', created_at: new Date().toISOString() });
    localSave(db);
  },
  async deletePushSubscription(endpoint, accountId) {
    const q = getSql();
    if (q) {
      if (accountId) await q`DELETE FROM push_subscriptions WHERE endpoint=${endpoint} AND account_id=${accountId}`;
      else await q`DELETE FROM push_subscriptions WHERE endpoint=${endpoint}`;
      return;
    }
    const db = localLoad();
    db.pushSubscriptions = db.pushSubscriptions.filter(
      (x) => !(x.endpoint === endpoint && (!accountId || x.account_id === accountId)));
    localSave(db);
  },
  async listPushSubscriptions(accountId) {
    const q = getSql();
    if (q) {
      const r = await q`SELECT * FROM push_subscriptions WHERE account_id=${accountId} ORDER BY id`;
      return r.map((x) => ({ id: x.id, accountId: x.account_id, provider: x.provider,
        endpoint: x.endpoint, keys: x.keys || {}, userAgent: x.user_agent || '' }));
    }
    return localLoad().pushSubscriptions.filter((x) => x.account_id === accountId)
      .map((x) => ({ id: x.id, accountId: x.account_id, provider: x.provider,
        endpoint: x.endpoint, keys: x.keys || {}, userAgent: x.user_agent || '' }));
  },
  /* ---------- بوابة الموكّل ---------- */
  async portalByPhone(phone) {
    const q = getSql();
    if (q) { const r = await q`SELECT * FROM client_portal_accounts WHERE phone=${phone}`; return r[0] || null; }
    return localLoad().portalAccounts.find((a) => a.phone === phone) || null;
  },
  async portalById(id) {
    const q = getSql();
    if (q) { const r = await q`SELECT * FROM client_portal_accounts WHERE id=${id}`; return r[0] || null; }
    return localLoad().portalAccounts.find((a) => a.id === id) || null;
  },
  async createPortalAccount({ name, phone, passwordHash }) {
    const q = getSql();
    if (q) {
      try {
        const r = await q`INSERT INTO client_portal_accounts(name,phone,password_hash)
          VALUES(${name},${phone},${passwordHash}) RETURNING *`;
        return r[0];
      } catch (e) { if (e && e.code === '23505') fail('هاد الرقم مسجل ديجا، سجل الدخول بكلمة السر ديالك'); throw e; }
    }
    const db = localLoad();
    if (db.portalAccounts.some((a) => a.phone === phone)) fail('هاد الرقم مسجل ديجا، سجل الدخول بكلمة السر ديالك');
    const acc = { id: db.portalAccounts.reduce((m,a)=>Math.max(m,a.id||0),0)+1, name, phone,
      password_hash: passwordHash, status: 'active', failed_attempts: 0, locked_until: null,
      created_at: new Date().toISOString(), last_login_at: null };
    db.portalAccounts.push(acc); localSave(db); return acc;
  },
  async updatePortalAccount(id, fields) {
    const cols = ['failed_attempts','locked_until','last_login_at','status'].filter((c)=>c in fields);
    if (!cols.length) return;
    const q = getSql();
    if (q) {
      const sets = cols.map((c,i)=>`${c}=$${i+1}`).join(', ');
      const vals = cols.map((c)=> (c==='locked_until'||c==='last_login_at') && fields[c] ? new Date(fields[c]).toISOString() : fields[c]);
      await q.query(`UPDATE client_portal_accounts SET ${sets} WHERE id=$${cols.length+1}`, [...vals, id]);
      return;
    }
    const db = localLoad(); const a = db.portalAccounts.find((x)=>x.id===id);
    if (a) { for (const c of cols) a[c] = (c==='locked_until'||c==='last_login_at') && fields[c] ? new Date(fields[c]).toISOString() : fields[c]; localSave(db); }
  },
  async createPortalSession(portalId) {
    const token = crypto.randomBytes(32).toString('hex');
    const q = getSql();
    if (q) await q`INSERT INTO client_portal_sessions(token_hash,portal_account_id) VALUES(${sha(token)},${portalId})`;
    else { const db=localLoad(); const now=new Date().toISOString();
      db.portalSessions.push({ token_hash: sha(token), portal_account_id: portalId, created_at: now, last_seen: now }); localSave(db); }
    return token;
  },
  async portalSessionAccount(token) {
    if (!token || typeof token !== 'string' || token.length > 200) return null;
    const q = getSql(); let account=null, sess=null;
    if (q) {
      const r = await q`SELECT a.*, s.created_at AS session_created_at, s.last_seen AS session_last_seen
        FROM client_portal_sessions s JOIN client_portal_accounts a ON a.id=s.portal_account_id
        WHERE s.token_hash=${sha(token)}`;
      account = r[0] || null; sess = account;
    } else {
      const db = localLoad(); const s = db.portalSessions.find((x)=>x.token_hash===sha(token));
      if (s) { account = db.portalAccounts.find((a)=>a.id===s.portal_account_id)||null;
        sess = { session_created_at: s.created_at, session_last_seen: s.last_seen }; }
    }
    if (!account || account.status !== 'active') return null;
    const created = toMs(sess.session_created_at), seen = toMs(sess.session_last_seen) || created;
    if (!created || Date.now()-created > SESSION_MAX_MS || Date.now()-seen > SESSION_IDLE_MS) {
      await store.deletePortalSession(token); return null;
    }
    return account;
  },
  async deletePortalSession(token) {
    if (!token) return;
    const q = getSql();
    if (q) { await q`DELETE FROM client_portal_sessions WHERE token_hash=${sha(token)}`; return; }
    const db=localLoad(); db.portalSessions=db.portalSessions.filter((s)=>s.token_hash!==sha(token)); localSave(db);
  },
  async deletePortalSessions(portalId) {
    const q = getSql();
    if (q) { await q`DELETE FROM client_portal_sessions WHERE portal_account_id=${portalId}`; return; }
    const db=localLoad(); db.portalSessions=db.portalSessions.filter((s)=>s.portal_account_id!==portalId); localSave(db);
  },
  async upsertPortalLink(portalId, ownerId, clientId) {
    const q = getSql();
    if (q) {
      const r = await q`INSERT INTO client_portal_links(portal_account_id,owner_id,client_id,status)
        VALUES(${portalId},${ownerId},${clientId},'pending')
        ON CONFLICT(portal_account_id,owner_id,client_id) DO UPDATE SET
          status=CASE WHEN client_portal_links.status='approved' THEN 'approved' ELSE 'pending' END,
          requested_at=CASE WHEN client_portal_links.status='approved' THEN client_portal_links.requested_at ELSE now() END
        RETURNING *`;
      return r[0];
    }
    const db=localLoad();
    let link = db.portalLinks.find((x)=>x.portal_account_id===portalId && x.owner_id===ownerId && x.client_id===clientId);
    if (!link) {
      link = { id: db.portalLinks.reduce((m,x)=>Math.max(m,x.id||0),0)+1, portal_account_id: portalId,
        owner_id: ownerId, client_id: clientId, status: 'pending',
        requested_at: new Date().toISOString(), decided_at: null, decided_by: null };
      db.portalLinks.push(link);
    } else if (link.status !== 'approved') { link.status='pending'; link.requested_at=new Date().toISOString(); }
    localSave(db); return link;
  },
  async portalLinksForOwner(ownerId) {
    const q = getSql();
    if (q) return q`SELECT * FROM client_portal_links WHERE owner_id=${ownerId} ORDER BY id DESC`;
    return localLoad().portalLinks.filter((x)=>x.owner_id===ownerId).sort((a,b)=>b.id-a.id);
  },
  async portalLinksForAccount(portalId) {
    const q = getSql();
    if (q) return q`SELECT * FROM client_portal_links WHERE portal_account_id=${portalId} ORDER BY id`;
    return localLoad().portalLinks.filter((x)=>x.portal_account_id===portalId);
  },
  async portalLinkById(id) {
    const q = getSql();
    if (q) { const r=await q`SELECT * FROM client_portal_links WHERE id=${id}`; return r[0]||null; }
    return localLoad().portalLinks.find((x)=>x.id===id)||null;
  },
  async setPortalLinkStatus(id, status, decidedBy) {
    const q = getSql();
    if (q) { await q`UPDATE client_portal_links SET status=${status}, decided_at=now(), decided_by=${decidedBy} WHERE id=${id}`; return; }
    const db=localLoad(); const l=db.portalLinks.find((x)=>x.id===id);
    if (l) { l.status=status; l.decided_at=new Date().toISOString(); l.decided_by=decidedBy; localSave(db); }
  },
  async findPortalOffice(codeHash) {
    const q = getSql();
    if (q) {
      const r = await q`SELECT account_id FROM workspaces WHERE data->'clientPortal'->>'codeHash'=${codeHash} LIMIT 1`;
      return r[0] ? r[0].account_id : null;
    }
    const db=localLoad();
    for (const [id, data] of Object.entries(db.workspaces)) {
      if (data && data.clientPortal && data.clientPortal.codeHash === codeHash) return Number(id);
    }
    return null;
  },
  // حد المحاولات: كيتسجل hash المفتاح (IP+رقم) بلا بيانات شخصية صريحة.
  async portalAttempt(key, limit, windowMs) {
    const keyHash = sha(key); const since = Date.now()-windowMs;
    const q = getSql();
    if (q) {
      await q`DELETE FROM client_portal_attempts WHERE at < now() - interval '1 day'`;
      const r = await q`SELECT COUNT(*)::int c FROM client_portal_attempts
        WHERE key_hash=${keyHash} AND at > ${new Date(since).toISOString()}`;
      if (r[0].c >= limit) return false;
      await q`INSERT INTO client_portal_attempts(key_hash) VALUES(${keyHash})`;
      return true;
    }
    const db=localLoad();
    db.portalAttempts = db.portalAttempts.filter((x)=>toMs(x.at) > Date.now()-86400e3);
    const count = db.portalAttempts.filter((x)=>x.key_hash===keyHash && toMs(x.at)>since).length;
    if (count >= limit) { localSave(db); return false; }
    db.portalAttempts.push({ key_hash: keyHash, at: new Date().toISOString() });
    localSave(db); return true;
  },
  async listWorkspaceOwnerIds() {
    const q = getSql();
    if (q) {
      const r = await q`SELECT account_id FROM workspaces ORDER BY account_id`;
      return r.map((x) => x.account_id);
    }
    return Object.keys(localLoad().workspaces).map(Number).filter(Boolean);
  },
};

/* ---------- صيغة workspace v2 والترحيل من القديمة ---------- */
// رقم الملف الكامل في mahakim.ma: الرقم الترتيبي/الرمز/السنة (مثال 2645/2503/2024).
function parseCaseNumberParts(caseNumber) {
  const m = /^\s*(\d+)\s*\/\s*(\d+)\s*\/\s*(\d{4})\s*$/.exec(String(caseNumber || ''));
  return m ? { caseSeq: m[1], caseCode: m[2], caseYear: m[3] } : { caseSeq: '', caseCode: '', caseYear: '' };
}
function composeCaseNumber(seq, code, year, fallback) {
  const parts = [String(seq || '').trim(), String(code || '').trim(), String(year || '').trim()];
  return parts.every(Boolean) ? parts.join('/') : String(fallback || '').trim();
}
function emptyWs() {
  return {
    v: 2, _version: 0, idempotency: {}, clients: [], cases: [], sessions: [], documents: [], tasks: [],
    files: [], savedDocuments: [], deadlines: [], procedures: [], originals: [], audit: [], backups: [], notifications: [],
    // الأتعاب: خاصة بمول المكتب وحدو، مقفولة بـPIN، وما كترجعش في getAll.
    officeIdentity: { name: '', logo: '', unlocked: false, codeHash: '', codeExpiresAt: null },
    clientPortal: { codeHash: '' },
    fees: { enabled: false, pinHash: '', failed: 0, lockedUntil: null, entries: [], expenses: [], clientFunds: [] },
    nextIds: { clients: 1, cases: 1, sessions: 1, documents: 1, tasks: 1, files: 1, savedDocuments: 1, caseUpdates: 1, fees: 1, feePayments: 1, deadlines: 1, procedures: 1, originals: 1, audit: 1, feeExpenses: 1, clientFunds: 1, notifications: 1 },
  };
}
const str = (v) => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '');
const intOrNull = (v) => {
  const n = typeof v === 'string' && /^\d+$/.test(v) ? Number(v) : v;
  return Number.isInteger(n) && n > 0 ? n : null;
};
const arr = (v) => (Array.isArray(v) ? v : []);
// سنة الأرشيف: سنة الوثيقة نفسها (قديمة ولا جديدة)، ماشي بالضرورة سنة الرفع.
// الوثائق القديمة بلا هاد الحقل كتاخد سنة تاريخ إضافتها، بلا ما تضيع.
function archiveYearOf(v, createdAt) {
  const n = typeof v === 'string' && /^\d{4}$/.test(v.trim()) ? Number(v) : v;
  if (Number.isInteger(n) && n >= 1900 && n <= 2100) return n;
  const d = new Date(createdAt || Date.now());
  return Number.isNaN(d.getTime()) ? new Date().getFullYear() : d.getFullYear();
}
function archiveYearField(args) {
  if (args.archiveYear === undefined || args.archiveYear === null || args.archiveYear === '') {
    return new Date().getFullYear();
  }
  const n = typeof args.archiveYear === 'string' && /^\d{4}$/.test(args.archiveYear.trim())
    ? Number(args.archiveYear) : args.archiveYear;
  if (!Number.isInteger(n) || n < 1900 || n > 2100) fail('سنة الأرشيف خاصها تكون سنة صحيحة، مثال 2019');
  return n;
}

function parseDataUrl(dataUrl) {
  const m = /^data:([^;,]*)?(;base64)?,([\s\S]*)$/.exec(str(dataUrl));
  if (!m) return null;
  const contentType = (m[1] || 'application/octet-stream').toLowerCase();
  let dataBase64;
  if (m[2]) dataBase64 = m[3].replace(/\s/g, '');
  else {
    try { dataBase64 = Buffer.from(decodeURIComponent(m[3]), 'utf8').toString('base64'); }
    catch { dataBase64 = Buffer.from(m[3], 'utf8').toString('base64'); }
  }
  let sizeBytes = 0;
  try { sizeBytes = Buffer.from(dataBase64, 'base64').length; } catch { /* يبقى 0 */ }
  return { contentType, dataBase64, sizeBytes };
}

// كتحول أي شكل قديم/ناقص لصيغة v2 كاملة بلا ما تمسح والو.
// القديم (public/app.js): clients[{id,name,phone,notes}]
// cases[{id,clientId,courtType,court,number,sessions:[تواريخ],checklist:[{label,done}],notes}]
// tasks[{id,title,date,done}] uploads[{id,clientId,name,dataUrl}] nextId واحد.

const LOGO_MAX_BYTES = 512 * 1024;
function validOfficeLogo(v) {
  const parsed = parseDataUrl(v);
  if (!parsed || !['image/png','image/jpeg','image/webp'].includes(parsed.contentType)) return '';
  const bytes = Buffer.from(parsed.dataBase64, 'base64');
  if (!bytes.length || bytes.length > LOGO_MAX_BYTES) return '';
  if (detectUploadType(bytes) !== parsed.contentType) return '';
  return `data:${parsed.contentType};base64,${parsed.dataBase64}`;
}
function officeIdentityOf(ws) {
  const id = ws && ws.officeIdentity && typeof ws.officeIdentity === 'object' ? ws.officeIdentity : {};
  return { name: str(id.name).slice(0,80), logo: validOfficeLogo(id.logo), unlocked: !!id.unlocked };
}
function normalizeWs(raw) {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const isV2 = src.v === 2;
  const ws = emptyWs();
  ws._version = Number.isInteger(src._version) ? src._version : 0;
  ws.idempotency = src.idempotency && typeof src.idempotency==='object' && !Array.isArray(src.idempotency) ? src.idempotency : {};
  const srcId = src.officeIdentity && typeof src.officeIdentity==='object' && !Array.isArray(src.officeIdentity) ? src.officeIdentity : {};
  ws.officeIdentity = { name: str(srcId.name).slice(0,80), logo: validOfficeLogo(srcId.logo),
    unlocked: !!srcId.unlocked, codeHash: str(srcId.codeHash), codeExpiresAt: toMs(srcId.codeExpiresAt) };
  ws.clientPortal = { codeHash: str(src.clientPortal && src.clientPortal.codeHash) };
  const oldNext = intOrNull(src.nextId) || 1;
  const alloc = {};
  ws.nextIds.caseUpdates = Math.max(
    (src.nextIds && intOrNull(src.nextIds.caseUpdates)) || 1,
    arr(src.cases).reduce((m, c) => Math.max(m, ...arr(c && c.updates).map((u) => intOrNull(u && u.id) || 0)), 0) + 1,
  );
  alloc.caseUpdates = () => ws.nextIds.caseUpdates++;
  for (const k of COLLECTIONS) {
    const maxId = arr(src[k]).reduce((m, x) => Math.max(m, intOrNull(x && x.id) || 0), 0);
    const declared = src.nextIds && intOrNull(src.nextIds[k]);
    ws.nextIds[k] = Math.max(declared || 1, maxId + 1, isV2 ? 1 : oldNext);
    alloc[k] = () => ws.nextIds[k]++;
  }
  const idOf = (k, x) => intOrNull(x && x.id) || alloc[k]();

  ws.clients = arr(src.clients).map((c) => ({
    id: idOf('clients', c),
    name: str(c.name) || [str(c.firstName), str(c.lastName)].filter(Boolean).join(' '),
    firstName: str(c.firstName), lastName: str(c.lastName),
    phone: str(c.phone), cin: str(c.cin), address: str(c.address), notes: str(c.notes),
    clientType: c.clientType === 'company' ? 'company' : 'person', ice: str(c.ice), email: str(c.email), createdById: intOrNull(c.createdById),
  }));

  const embeddedSessions = [];
  const embeddedDocuments = [];
  ws.cases = arr(src.cases).map((c) => {
    const id = idOf('cases', c);
    const caseNumber = str(c.caseNumber) || str(c.number);
    let court = str(c.court);
    const courtType = str(c.courtType);
    if (courtType && court && !court.includes(courtType)) court = `المحكمة ${courtType} بـ${court}`;
    else if (!court && courtType) court = courtType;
    // جلسات مضمنة في الملف القديم: تواريخ نصية ولا objects.
    for (const s of arr(c.sessions)) {
      if (typeof s === 'string') {
        if (s) embeddedSessions.push({ id: alloc.sessions(), caseId: id, date: s, time: '', courtroom: '', result: '', done: false, postponeReason: '' });
      } else if (s && typeof s === 'object' && str(s.date)) {
        embeddedSessions.push({
          id: alloc.sessions(), caseId: id, date: str(s.date), time: str(s.time),
          courtroom: str(s.courtroom), result: str(s.result), done: !!s.done, postponeReason: str(s.postponeReason),
        });
      }
    }
    // وثائق مضمنة: docs نصية (missing) ولا checklist [{label,done}].
    const docItems = [...arr(c.docs), ...arr(c.checklist), ...arr(c.documents)];
    for (const d of docItems) {
      if (typeof d === 'string') {
        if (d.trim()) embeddedDocuments.push({ id: alloc.documents(), caseId: id, name: d, status: 'missing', notes: '' });
      } else if (d && typeof d === 'object') {
        const name = str(d.name) || str(d.label);
        if (!name) continue;
        const status = ['missing', 'received', 'filed'].includes(d.status)
          ? d.status : d.done ? 'received' : 'missing';
        embeddedDocuments.push({ id: alloc.documents(), caseId: id, name, status, notes: str(d.notes) });
      }
    }
    const parsedParts = parseCaseNumberParts(caseNumber);
    const caseSeq = str(c.caseSeq) || parsedParts.caseSeq;
    const caseCode = str(c.caseCode) || parsedParts.caseCode;
    const caseYear = str(c.caseYear) || parsedParts.caseYear;
    return {
      id, clientId: intOrNull(c.clientId) || 0,
      subject: str(c.subject) || (caseNumber ? `ملف ${caseNumber}` : ''),
      caseNumber: composeCaseNumber(caseSeq, caseCode, caseYear, caseNumber),
      caseSeq, caseCode, caseYear, court,
      updates: arr(c.updates).map((u) => ({
        id: intOrNull(u && u.id) || alloc.caseUpdates(),
        action: str(u && u.action),
        nextSessionDate: /^\d{4}-\d{2}-\d{2}$/.test(str(u && u.nextSessionDate)) ? str(u.nextSessionDate) : '',
        note: str(u && u.note),
        createdAt: toMs(u && u.createdAt) || Date.now(),
      })).filter((u) => u.action || u.nextSessionDate || u.note)
        .sort((a, b) => b.createdAt - a.createdAt),
      shareToken: /^[A-Za-z0-9_-]{32,}$/.test(str(c.shareToken)) ? str(c.shareToken) : '', shareExpiresAt: toMs(c.shareExpiresAt),
      opponent: str(c.opponent), opponentLawyer: str(c.opponentLawyer),
      officeNumber: str(c.officeNumber), chamber: str(c.chamber), judge: str(c.judge),
      stage: ['ابتدائي','استئناف','نقض','تنفيذ'].includes(c.stage) ? c.stage : 'ابتدائي',
      caseType: str(c.caseType) || 'مدني',
      status: ['open', 'judged', 'closed'].includes(c.status) ? c.status : 'open',
      // «انتهاء الملف»: الملف منتهي مؤرشف بلا حذف — ما يبانش في
      // النشيطة/الجلسات/التنبيهات، ويرجع بضغطة. البيانات كاملة كتبقى.
      archived: !!c.archived,
      archivedAt: c.archived ? (toMs(c.archivedAt) || null) : null,
      // إسناد الملف لعضو في الفريق (الكاتب/المساعد كيشوف غير المسند ليه).
      assignedToId: intOrNull(c.assignedToId),
      // أجل الملف الواضح بالتاريخ والساعة (اختياري للملفات القديمة،
      // الواجهة كتطلبو في الملفات الجديدة وكتبين الناقص بالأحمر).
      deadlineDate: /^\d{4}-\d{2}-\d{2}$/.test(str(c.deadlineDate)) ? str(c.deadlineDate) : '',
      deadlineTime: /^([01]\d|2[0-3]):[0-5]\d$/.test(str(c.deadlineTime)) ? str(c.deadlineTime) : '',
      deadlineHandledAt: toMs(c.deadlineHandledAt), deadlineHandledById: intOrNull(c.deadlineHandledById),
      notes: str(c.notes),
    };
  });

  ws.sessions = [
    ...arr(src.sessions).map((s) => ({
      id: idOf('sessions', s), caseId: intOrNull(s.caseId) || 0, date: str(s.date),
      time: str(s.time), courtroom: str(s.courtroom), result: str(s.result), done: !!s.done, postponeReason: str(s.postponeReason),
      handledAt: toMs(s.handledAt), handledById: intOrNull(s.handledById),
    })),
    ...embeddedSessions,
  ];
  ws.documents = [
    ...arr(src.documents).map((d) => ({
      id: idOf('documents', d), caseId: intOrNull(d.caseId) || 0, name: str(d.name) || str(d.label),
      status: ['missing', 'received', 'filed'].includes(d.status) ? d.status : 'missing',
      notes: str(d.notes),
    })),
    ...embeddedDocuments,
  ];
  ws.tasks = arr(src.tasks).map((t) => ({
    id: idOf('tasks', t), title: str(t.title), date: str(t.date), time: str(t.time),
    place: str(t.place), caseId: intOrNull(t.caseId), notes: str(t.notes), done: !!t.done,
    assigneeId: intOrNull(t.assigneeId), createdById: intOrNull(t.createdById),
    doneById: intOrNull(t.doneById), doneAt: toMs(t.doneAt), doneNote: str(t.doneNote),
    handledAt: toMs(t.handledAt), handledById: intOrNull(t.handledById),
  }));

  const fileOf = (f, fromUpload) => {
    let contentType = str(f.contentType).toLowerCase();
    let dataBase64 = str(f.dataBase64).replace(/\s/g, '');
    let sizeBytes = Number.isInteger(f.sizeBytes) ? f.sizeBytes : 0;
    if (!dataBase64 && f.dataUrl) {
      const parsed = parseDataUrl(f.dataUrl);
      if (parsed) ({ contentType, dataBase64, sizeBytes } = parsed);
    }
    if (!sizeBytes && dataBase64) {
      try { sizeBytes = Buffer.from(dataBase64, 'base64').length; } catch { /* 0 */ }
    }
    const title = str(f.title) || str(f.name) || str(f.fileName) || 'وثيقة';
    const createdAt = toMs(f.createdAt) || toMs(f.created_at) || Date.now();
    return {
      id: idOf('files', f),
      clientId: intOrNull(f.clientId) || 0,
      caseId: intOrNull(f.caseId),
      title,
      category: str(f.category) || 'وثيقة',
      contentType: contentType || 'application/octet-stream',
      fileName: str(f.fileName) || (fromUpload ? str(f.name) : ''),
      sizeBytes, notes: str(f.notes), dataBase64,
      archiveYear: archiveYearOf(f.archiveYear, createdAt),
      uploadedById: intOrNull(f.uploadedById),
      uploadedByName: str(f.uploadedByName),
      createdAt,
    };
  };
  ws.files = [
    ...arr(src.files).map((f) => fileOf(f, false)),
    ...arr(src.uploads).map((u) => fileOf(u, true)),
  ];
  // الأتعاب: كنحافظو عليها كيف ما هي (PIN مهشّى، بلا ما تبان في getAll).
  const srcFees = src.fees && typeof src.fees === 'object' && !Array.isArray(src.fees) ? src.fees : {};
  const money = (v) => {
    const n = typeof v === 'string' ? Number(v.replace(',', '.')) : v;
    return typeof n === 'number' && Number.isFinite(n) && n >= 0 ? Math.round(n * 100) / 100 : 0;
  };
  ws.fees = {
    enabled: !!srcFees.enabled,
    pinHash: str(srcFees.pinHash),
    failed: Number.isInteger(srcFees.failed) ? srcFees.failed : 0,
    lockedUntil: toMs(srcFees.lockedUntil),
    entries: arr(srcFees.entries).map((e) => ({
      id: intOrNull(e && e.id) || (ws.nextIds.fees = Math.max(ws.nextIds.fees || 1, 1), ws.nextIds.fees++),
      caseId: intOrNull(e && e.caseId) || 0,
      agreed: money(e && e.agreed),
      payments: arr(e && e.payments).map((pay) => ({
        id: intOrNull(pay && pay.id) || (ws.nextIds.feePayments = Math.max(ws.nextIds.feePayments || 1, 1), ws.nextIds.feePayments++),
        date: /^\d{4}-\d{2}-\d{2}$/.test(str(pay && pay.date)) ? str(pay.date) : '',
        amount: money(pay && pay.amount),
        method: ['cash', 'bank'].includes(pay && pay.method) ? pay.method : 'cash',
        note: str(pay && pay.note),
      })).filter((pay) => pay.amount > 0),
    })).filter((e) => e.caseId > 0),
  };
  const allocFeeExp = (() => { ws.nextIds.feeExpenses = Math.max((src.nextIds && intOrNull(src.nextIds.feeExpenses)) || 1, arr(srcFees.expenses).reduce((m,x)=>Math.max(m,intOrNull(x&&x.id)||0),0)+1); return () => ws.nextIds.feeExpenses++; })();
  ws.fees.expenses = arr(srcFees.expenses).map((e) => ({
    id: intOrNull(e && e.id) || allocFeeExp(), caseId: intOrNull(e && e.caseId) || 0,
    date: /^\d{4}-\d{2}-\d{2}$/.test(str(e && e.date)) ? str(e.date) : '',
    kind: ['الرسوم','المفوض القضائي','الخبير','أخرى'].includes(e && e.kind) ? e.kind : 'أخرى',
    amount: money(e && e.amount), note: str(e && e.note),
  })).filter((e) => e.caseId > 0 && e.amount > 0);
  const allocFund = (() => { ws.nextIds.clientFunds = Math.max((src.nextIds && intOrNull(src.nextIds.clientFunds)) || 1, arr(srcFees.clientFunds).reduce((m,x)=>Math.max(m,intOrNull(x&&x.id)||0),0)+1); return () => ws.nextIds.clientFunds++; })();
  ws.fees.clientFunds = arr(srcFees.clientFunds).map((e) => ({
    id: intOrNull(e && e.id) || allocFund(), caseId: intOrNull(e && e.caseId) || 0,
    date: /^\d{4}-\d{2}-\d{2}$/.test(str(e && e.date)) ? str(e.date) : '',
    direction: (e && e.direction) === 'out' ? 'out' : 'in',
    amount: money(e && e.amount), note: str(e && e.note),
  })).filter((e) => e.caseId > 0 && e.amount > 0);
  ws.nextIds.fees = Math.max((src.nextIds && intOrNull(src.nextIds.fees)) || 1,
    ws.fees.entries.reduce((m, e) => Math.max(m, e.id), 0) + 1);
  ws.nextIds.feePayments = Math.max((src.nextIds && intOrNull(src.nextIds.feePayments)) || 1,
    ws.fees.entries.reduce((m, e) => Math.max(m, ...e.payments.map((pay) => pay.id), 0), 0) + 1);
  const allocNew = (k, list) => {
    ws.nextIds[k] = Math.max((src.nextIds && intOrNull(src.nextIds[k])) || 1,
      list.reduce((m, x) => Math.max(m, intOrNull(x && x.id) || 0), 0) + 1);
    return () => ws.nextIds[k]++;
  };
  const allocDeadline = allocNew('deadlines', arr(src.deadlines));
  ws.deadlines = arr(src.deadlines).map((d) => ({
    id: intOrNull(d && d.id) || allocDeadline(), caseId: intOrNull(d && d.caseId) || 0,
    kind: ['استئناف','تعرض','نقض','تقادم','أخرى'].includes(d && d.kind) ? d.kind : 'أخرى',
    date: /^\d{4}-\d{2}-\d{2}$/.test(str(d && d.date)) ? str(d.date) : '',
    time: /^([01]\d|2[0-3]):[0-5]\d$/.test(str(d && d.time)) ? str(d.time) : '23:59',
    note: str(d && d.note), confirmed: !!(d && d.confirmed),
    done: !!(d && d.done), doneAt: toMs(d && d.doneAt), doneById: intOrNull(d && d.doneById),
    handledAt: toMs(d && d.handledAt), handledById: intOrNull(d && d.handledById),
    createdById: intOrNull(d && d.createdById), createdAt: toMs(d && d.createdAt) || Date.now(),
  })).filter((d) => d.caseId > 0 && d.date);
  const allocNotification = allocNew('notifications', arr(src.notifications));
  ws.notifications = arr(src.notifications).map((x) => ({
    id: intOrNull(x && x.id) || allocNotification(),
    recipientId: intOrNull(x && x.recipientId) || 0,
    kind: str(x && x.kind), sourceId: intOrNull(x && x.sourceId),
    caseId: intOrNull(x && x.caseId), stage: str(x && x.stage),
    title: str(x && x.title), body: str(x && x.body),
    dueAt: toMs(x && x.dueAt), dedupKey: str(x && x.dedupKey),
    readAt: toMs(x && x.readAt), createdAt: toMs(x && x.createdAt) || Date.now(),
    pushSentAt: toMs(x && x.pushSentAt),
  })).filter((x) => x.recipientId > 0 && x.dedupKey).slice(-500);
  const allocProcedure = allocNew('procedures', arr(src.procedures));
  ws.procedures = arr(src.procedures).map((d) => ({
    id: intOrNull(d && d.id) || allocProcedure(), caseId: intOrNull(d && d.caseId) || 0,
    kind: ['التبليغ','المفوض القضائي','الخبرة','التنفيذ','أخرى'].includes(d && d.kind) ? d.kind : 'أخرى',
    date: /^\d{4}-\d{2}-\d{2}$/.test(str(d && d.date)) ? str(d.date) : '',
    status: ['كتتسنى','جارية','سالات'].includes(d && d.status) ? d.status : 'جارية',
    note: str(d && d.note), createdById: intOrNull(d && d.createdById),
    createdAt: toMs(d && d.createdAt) || Date.now(),
  })).filter((d) => d.caseId > 0);
  const allocOriginal = allocNew('originals', arr(src.originals));
  ws.originals = arr(src.originals).map((d) => ({
    id: intOrNull(d && d.id) || allocOriginal(), caseId: intOrNull(d && d.caseId),
    clientId: intOrNull(d && d.clientId) || 0, title: str(d && d.title),
    direction: (d && d.direction) === 'returned' ? 'returned' : 'received',
    date: /^\d{4}-\d{2}-\d{2}$/.test(str(d && d.date)) ? str(d.date) : '',
    signature: str(d && d.signature).slice(0, 400000), note: str(d && d.note),
    createdById: intOrNull(d && d.createdById), createdAt: toMs(d && d.createdAt) || Date.now(),
  })).filter((d) => d.title);
  const allocAudit = allocNew('audit', arr(src.audit));
  ws.audit = arr(src.audit).map((d) => ({
    id: intOrNull(d && d.id) || allocAudit(), actorId: intOrNull(d && d.actorId),
    actorName: str(d && d.actorName), role: str(d && d.role),
    action: str(d && d.action), entity: str(d && d.entity),
    entityId: intOrNull(d && d.entityId), detail: str(d && d.detail).slice(0, 300),
    before: d && d.before !== undefined ? d.before : null,
    after: d && d.after !== undefined ? d.after : null,
    at: toMs(d && d.at) || Date.now(),
  })).slice(-2000);
  ws.backups = arr(src.backups).filter((b) => b && typeof b === 'object' && str(b.date))
    .map((b) => ({ date: str(b.date), at: toMs(b.at) || Date.now(), data: b.data || {} })).slice(-7);
  ws.savedDocuments = arr(src.savedDocuments).map((d) => ({
    id: idOf('savedDocuments', d),
    clientId: intOrNull(d.clientId), caseId: intOrNull(d.caseId),
    templateKey: str(d.templateKey), title: str(d.title),
    fieldsJson: typeof d.fieldsJson === 'string' ? d.fieldsJson : '{}',
    // «وثيقة واجدة»: مول المكتب كيسدها، الكاتب ما يبدلها ما يمسحها.
    finalized: !!(d && d.finalized),
    updatedAt: toMs(d.updatedAt) || Date.now(),
  }));
  return { ws, migrated: !isV2 };
}

async function loadWs(accountId) {
  const { ws, migrated } = normalizeWs(await store.getWorkspaceRaw(accountId));
  if (migrated) await store.saveWorkspace(accountId, ws); // الترحيل كيتحفظ عند أول قراءة
  return ws;
}
/* ---------- سجل التدقيق الثابت: diff قبل/بعد ----------
   كل mutateWs كيقارن المجموعات قبل وبعد وكيكتب في audit_log
   شكون/إمتى/شنو تبدل (قبل ← بعد)، بلا أسرار: dataBase64 ديال
   الوثائق، shareToken، توقيع الأصول، وPIN/الأتعاب ما كيدخلوش. */
const AUDIT_COLLECTIONS = {
  clients: 'موكّل', cases: 'ملف', sessions: 'جلسة', documents: 'وثيقة',
  tasks: 'مهمة', files: 'وثيقة مصورة', savedDocuments: 'وثيقة محفوظة',
  deadlines: 'أجل', procedures: 'إجراء', originals: 'أصل',
};
const AUDIT_STRIP = new Set(['dataBase64', 'shareToken', 'pinHash', 'signature']);
function auditClean(v) {
  if (Array.isArray(v)) return v.map(auditClean);
  if (v && typeof v === 'object') {
    const out = {};
    for (const [k, val] of Object.entries(v)) {
      if (!AUDIT_STRIP.has(k)) out[k] = auditClean(val);
    }
    return out;
  }
  if (typeof v === 'string' && v.length > 2000) return v.slice(0, 2000) + '…';
  return v;
}
function auditSnapshot(ws) {
  const snap = {};
  for (const k of Object.keys(AUDIT_COLLECTIONS)) {
    snap[k] = new Map((ws[k] || []).map((row) => [row.id, auditClean(JSON.parse(JSON.stringify(row)))]));
  }
  const fees = ws.fees || {};
  snap.__fees = new Map([
    ...(fees.entries||[]).map((r)=>['entry:'+r.id,{kind:'أتعاب متفق عليها',...auditClean(JSON.parse(JSON.stringify(r)))}]),
    ...(fees.expenses||[]).map((r)=>['expense:'+r.id,{kind:'مصروف ملف',...auditClean(JSON.parse(JSON.stringify(r)))}]),
    ...(fees.clientFunds||[]).map((r)=>['fund:'+r.id,{kind:'فلوس الموكّل',...auditClean(JSON.parse(JSON.stringify(r)))}]),
  ]);
  return snap;
}
function auditDiffEntries(before, ws, actor) {
  const entries = [];
  const at = Date.now();
  const feeNow = auditSnapshot(ws).__fees;
  for (const [k, entity] of [...Object.entries(AUDIT_COLLECTIONS), ['__fees','أتعاب']]) {
    const prev = before[k];
    const now = k==='__fees' ? feeNow : new Map((ws[k] || []).map((row) => [row.id, auditClean(JSON.parse(JSON.stringify(row)))]));
    for (const [id, after] of now) {
      if (!prev.has(id)) {
        entries.push({ action: 'زاد', entity, entityId: Number(String(id).split(':').pop())||null, detail: '', before: null, after, at });
      } else if (JSON.stringify(prev.get(id)) !== JSON.stringify(after)) {
        entries.push({ action: 'بدل', entity, entityId: Number(String(id).split(':').pop())||null, detail: '', before: prev.get(id), after, at });
      }
    }
    for (const [id, b] of prev) {
      if (!now.has(id)) {
        entries.push({ action: 'مسح', entity, entityId: Number(String(id).split(':').pop())||null, detail: '', before: b, after: null, at });
      }
    }
  }
  return entries.map((e) => ({
    actorId: actor.account.id, actorName: actor.account.name,
    role: actor.office.myRole, ...e,
  }));
}
async function flushAuditEntries(entries) {
  const byOwner = new Map();
  for (const e of entries) {
    const { ownerId, ...rest } = e;
    if (!byOwner.has(ownerId)) byOwner.set(ownerId, []);
    byOwner.get(ownerId).push(rest);
  }
  for (const [ownerId, list] of byOwner) {
    try { await store.appendAudit(ownerId, list); }
    catch (err) { console.error('audit_log write failed', err); }
  }
}
async function flushAuditQueue() {
  const ctx = auditCtx.getStore();
  if (!ctx || !ctx.queue.length) return;
  await flushAuditEntries(ctx.queue.splice(0));
}
async function mutateWs(accountId, fn) {
  for (let attempt=0; attempt<6; attempt++) {
    const ws = await loadWs(accountId);
    const ctx = auditCtx.getStore();
    const queueStart = ctx ? ctx.queue.length : 0;
    const before = ctx && ctx.actor && ctx.actor.ownerId === accountId ? auditSnapshot(ws) : null;
    let result;
    try { result = fn(ws); }
    catch (e) { if (ctx) ctx.queue.length = queueStart; throw e; }
    try { await store.saveWorkspace(accountId, ws); }
    catch (e) {
      if (ctx) ctx.queue.length = queueStart;
      if (e && e.code==='WS_CONFLICT' && attempt<5) continue;
      if (e && e.code==='WS_CONFLICT') fail('تبدلات البيانات في نفس الوقت من عضو آخر، عاود المحاولة باش ما تضيع حتى خدمة',409);
      throw e;
    }
    if (ctx && ctx.actor && ctx.actor.ownerId === accountId) {
      const diff = before ? auditDiffEntries(before, ws, ctx.actor) : [];
      const explicit = ctx.queue.splice(queueStart);
      for (const e of explicit) {
        const d = diff.find((x) => x.entity === e.entity && x.entityId === e.entityId);
        if (d && e.detail) d.detail = e.detail;
      }
      const kept = explicit.filter((e) => !diff.some((d) => d.entity === e.entity && d.entityId === e.entityId));
      await flushAuditEntries([...kept, ...diff.map((d) => ({ ownerId: accountId, ...d }))]);
    }
    return result;
  }
}
function idempotencyKey(args, action, accountId) {
  const k = typeof args.clientRequestId==='string' ? args.clientRequestId.trim() : '';
  if (!k) return '';
  if (!/^[A-Za-z0-9_-]{8,100}$/.test(k)) fail('بيانات ما صحيحة، عاود المحاولة');
  return `${action}:${accountId}:${k}`;
}
function idempotentResult(ws,key){ return key && ws.idempotency && ws.idempotency[key] ? JSON.parse(JSON.stringify(ws.idempotency[key])) : null; }
function rememberIdempotent(ws,key,result){
  if(!key) return result;
  if(!ws.idempotency || typeof ws.idempotency!=='object') ws.idempotency={};
  ws.idempotency[key]=JSON.parse(JSON.stringify(result));
  const keys=Object.keys(ws.idempotency);
  if(keys.length>500) for(const k of keys.slice(0,keys.length-500)) delete ws.idempotency[k];
  return result;
}
function conflictMatches(ws, values, excludeId) {
  const name=normName(values.name), cin=String(values.cin||'').trim().toUpperCase(), ice=String(values.ice||'').trim();
  return ws.clients.filter((c)=>c.id!==excludeId && ((name&&normName(c.name)===name)||(cin&&String(c.cin||'').trim().toUpperCase()===cin)||(ice&&String(c.ice||'').trim()===ice)));
}
function requireConflictConfirm(ws, values, excludeId, confirmed) {
  const m=conflictMatches(ws,values,excludeId);
  if(m.length && !confirmed) fail(`تنبيه تضارب/تكرار: كاين موكّل بنفس الاسم ولا البطاقة ولا ICE (${m.map((x)=>x.name).join('، ')}). قلب أولا، وإلا متأكد علم تأكيد التضارب وعاود الحفظ`,409);
  return m;
}

/* ---------- التحقق من المدخلات (نفس رسائل الأصلي) ---------- */
function strField(args, key, { min = 0, max = 100000, minMsg, def } = {}) {
  let v = args[key];
  if (v === undefined) {
    if (def !== undefined) return def;
    v = '';
  }
  if (typeof v !== 'string') fail(minMsg || 'بيانات ما صحيحة، عاود المحاولة');
  v = v.trim();
  if (v.length < min) fail(minMsg || 'بيانات ما صحيحة، عاود المحاولة');
  if (v.length > max) fail('شي خانة طويلة بزاف، نقص منها');
  return v;
}
const usernameField = (args) =>
  strField(args, 'username', {
    min: 3, max: 30,
    minMsg: 'اسم الدخول خاصو يكون 3 ديال الحروف ولا الأرقام على الأقل',
  });
function passwordField(args, key = 'password') {
  const v = args[key];
  if (typeof v !== 'string' || v.length < 8 || !/[A-Za-z\u0600-\u06FF]/.test(v) || !/\d/.test(v)) {
    fail('كلمة السر خاصها تكون قوية: 8 ديال الحروف على الأقل، فيهم حرف ورقم');
  }
  if (v.length > 64) fail('كلمة السر طويلة بزاف');
  return v;
}
function professionField(args) {
  const v = args.profession === undefined ? 'clerk' : args.profession;
  if (v !== 'lawyer' && v !== 'clerk') fail('خاص تختار محامي ولا كاتب');
  return v;
}
function enumField(args, key, values, def, msg) {
  const v = args[key] === undefined ? def : args[key];
  if (!values.includes(v)) fail(msg || 'بيانات ما صحيحة، عاود المحاولة');
  return v;
}
function idField(args, key, { nullable = false } = {}) {
  const v = args[key];
  if (v === undefined || v === null) {
    if (nullable) return null;
    fail('بيانات ما صحيحة، عاود المحاولة');
  }
  const id = intOrNull(v);
  if (!id) fail('بيانات ما صحيحة، عاود المحاولة');
  return id;
}
function boolField(args, key, def) {
  const v = args[key];
  if (v === undefined) {
    if (def !== undefined) return def;
    fail('بيانات ما صحيحة، عاود المحاولة');
  }
  if (typeof v === 'boolean') return v;
  if (v === 0 || v === 1) return !!v;
  fail('بيانات ما صحيحة، عاود المحاولة');
}
function dateField(args, key = 'date') {
  const v = args[key];
  if (!validCalendarDate(v)) fail('خاص التاريخ يكون صحيح في التقويم');
  return v;
}
function timeField(args, key = 'time') {
  const v = args[key] === undefined ? '' : args[key];
  if (typeof v !== 'string' || (v !== '' && !/^([01]\d|2[0-3]):[0-5]\d$/.test(v))) {
    fail('خاص الوقت يكون صحيح');
  }
  return v;
}
const tokenOf = (args, ctx) => {
  const t = typeof args.token === 'string' && args.token.length <= 200 ? args.token : '';
  return t || ctx.cookieToken || '';
};

/* ---------- حسابات: إنشاء/دخول/صلاحيات ---------- */
async function createAccount({ name, username, password, profession, role, status, makePrimary }) {
  const uname = normalizeUsername(username);
  if (!/^[\p{L}\p{N}][\p{L}\p{N}._-]*$/u.test(uname)) {
    fail('اسم الدخول خاصو يكون حروف وأرقام بلا فراغات، مثال: ahmed.lawyer');
  }
  if (await store.byUsername(uname)) fail('هاد اسم الدخول مستعمل، اختار واحد آخر');
  const account = await store.createAccount({
    name: name.trim(), username: uname, password_hash: hashPass(password),
    role: role === 'admin' ? 'مدير' : profession === 'lawyer' ? 'محامي' : 'كاتب',
    is_admin: role === 'admin', status, profession,
    is_primary: !!makePrimary,
    approved_at: status === 'active' ? Date.now() : null,
  });
  if (makePrimary) await store.setPrimary(account.id);
  return account;
}
async function requireAccount(args, ctx) {
  const account = await store.sessionAccount(tokenOf(args, ctx));
  if (!account) fail('خاص تسجل الدخول بحسابك أولا');
  return account;
}
async function requireAdmin(args, ctx) {
  const account = await store.sessionAccount(tokenOf(args, ctx));
  if (!account || !isAdminAccount(account)) fail('هادشي غير للمدير');
  return account;
}
/* ---------- المكتب والفريق ---------- */
// كل حساب مول مكتب ديالو (workspace ديالو هي بيانات المكتب). إلا كان عضو
// في فريق مكتب آخر، كيخدم على بيانات داك المكتب وبياناتو الشخصية كتبقى
// محفوظة عندو حتى يخرج/يتحيد من الفريق. العزل: مكتب واحد لكل دخول.
const TEAM_ROLES = ['clerk', 'assistant', 'trainee'];
function teamRoleField(args) {
  const v = args.teamRole === undefined ? 'clerk' : args.teamRole;
  if (!TEAM_ROLES.includes(v)) fail('خاص تختار صفة العضو: كاتب، مساعد ولا محامي متدرب');
  return v;
}
async function officeOf(account) {
  const membership = await store.membershipOf(account.id);
  const ownerId = membership ? membership.owner_id : account.id;
  const owner = ownerId === account.id ? account : await store.byId(ownerId);
  const memberRows = await store.officeMembers(ownerId);
  const members = [];
  if (owner) {
    members.push({ id: owner.id, name: owner.name, username: owner.username,
      teamRole: 'owner', isOwner: true, profession: professionOf(owner) });
  }
  for (const m of memberRows) {
    const a = await store.byId(m.member_id);
    if (a && a.status === 'active') {
      members.push({ id: a.id, name: a.name, username: a.username,
        teamRole: TEAM_ROLES.includes(m.team_role) ? m.team_role : 'clerk',
        isOwner: false, profession: professionOf(a) });
    }
  }
  return {
    ownerId, owner, ownerName: owner ? owner.name : '', isOwner: ownerId === account.id,
    myRole: membership ? (TEAM_ROLES.includes(membership.team_role) ? membership.team_role : 'clerk') : 'owner',
    members,
  };
}
async function requireOffice(args, ctx) {
  const account = await requireAccount(args, ctx);
  const office = await officeOf(account);
  if (!isAdminAccount(account) && subscriptionExpired(office.owner)) fail(SUBSCRIPTION_EXPIRED_MSG,403);
  setAuditActor(account, office);
  return { account, office, ownerId: office.ownerId };
}
async function requireFeesOwner(args, ctx) {
  const r = await requireOfficeOwner(args, ctx);
  if (professionOf(r.account) !== 'lawyer') fail('الأتعاب غير للمحامي مول المكتب، ماشي للكاتب',403);
  return r;
}
async function verifyFeesPin(ownerId, pin, { requireEnabled=false }={}) {
  const ws=await loadWs(ownerId); const fees=ws.fees;
  if(!fees.pinHash) fail('الأتعاب باقي ما تفعلاتش');
  if(requireEnabled && !fees.enabled) fail('الأتعاب ما مفعّلاش');
  if(fees.lockedUntil && fees.lockedUntil>Date.now()) fail('محاولات كثيرة غالطة في رمز الأتعاب، تسنى شوية وعاود',429);
  if(!/^\d{4,8}$/.test(pin) || !checkPass(pin,fees.pinHash)) {
    // mutateWs كيعاود المحاولة عند التعارض باش ما تضيعش محاولة غالطة
    await mutateWs(ownerId,(w)=>{
      w.fees.failed=(w.fees.failed||0)+1;
      if(w.fees.failed>=MAX_FAILED){w.fees.failed=0;w.fees.lockedUntil=Date.now()+LOCKOUT_MS;}
      return {ok:true};
    });
    fail('رمز الأتعاب غالط',401);
  }
  if(fees.failed||fees.lockedUntil) await mutateWs(ownerId,(w)=>{w.fees.failed=0;w.fees.lockedUntil=null;return{ok:true};});
  return ws;
}
async function requireOfficeOwner(args, ctx) {
  const r = await requireOffice(args, ctx);
  if (!r.office.isOwner) fail('هادشي غير لمول المكتب (المحامي)', 403);
  return r;
}
/* ---------- صلاحيات الكاتب/المساعد: غير الملفات المسندة ليه ----------
   مول المكتب (المحامي) كلشي. المتمرن كيبقى بالوصول الواسع اللي كان
   عندو (الأتعاب بوحدها مسدودة عليه بحال الكل). الكاتب والمساعد:
   غير الملفات اللي assignedToId ديالها هو، وكلشي مربوط بيها. */
const RESTRICTED_ROLES = ['clerk', 'assistant'];
const isRestricted = (office) =>
  !!office && !office.isOwner && RESTRICTED_ROLES.includes(office.myRole);
const assignedCaseIds = (ws, accountId) =>
  new Set(ws.cases.filter((c) => c.assignedToId === accountId).map((c) => c.id));
const assignedClientIds = (ws, accountId) => {
  const ids = assignedCaseIds(ws, accountId);
  const out = new Set(ws.cases.filter((c) => ids.has(c.id)).map((c) => c.clientId));
  for (const c of ws.clients) if (c.createdById===accountId) out.add(c.id);
  return out;
};
function guardCase(ws, office, account, caseId) {
  if (isRestricted(office) && !assignedCaseIds(ws, account.id).has(caseId)) {
    fail('هاد الملف ماشي مسند ليك، هضر مع مول المكتب إلا خاصك تخدم عليه', 403);
  }
}
function guardClient(ws, office, account, clientId) {
  if (isRestricted(office) && !assignedClientIds(ws, account.id).has(clientId)) {
    fail('هاد الموكّل ما عندو حتى ملف مسند ليك', 403);
  }
}
// وثيقة/أصل مربوط بملف ولا بموكّل: يكفي واحد فيهم يكون مسند.
function guardLinked(ws, office, account, caseId, clientId) {
  if (!isRestricted(office)) return;
  const cases = assignedCaseIds(ws, account.id);
  const clients = assignedClientIds(ws, account.id);
  if ((caseId && cases.has(caseId)) || (clientId && clients.has(clientId))) return;
  fail('هادشي ماشي مربوط بملف مسند ليك', 403);
}
const inviteCodeHash = (code) => sha(String(code || '').trim().toUpperCase().replace(/\s/g, ''));
async function redeemInvite(account, code) {
  const hash = inviteCodeHash(code);
  const invite = await store.findOfficeInvite(hash);
  if (!invite || toMs(invite.expires_at) < Date.now()) {
    if (invite) await store.deleteOfficeInvite(hash);
    fail('رمز الدعوة ما صالحش ولا سالات مدتو، طلب رمز جديد من مول المكتب');
  }
  if (invite.team_role === 'entry') fail('هادا كود دخول كيستعمل غير ملي تصايب حساب جديد');
  if (invite.owner_id === account.id) fail('ما تقدرش تدخل لمكتبك انت برمز دعوة');
  if (await store.membershipOf(account.id)) fail('انت ديجا عضو في فريق مكتب آخر، خرج منو أولا');
  if ((await store.officeMembers(account.id)).length > 0) {
    fail('عندك فريق في مكتبك، ما تقدرش تدخل لفريق مكتب آخر حتى تحيد أعضاءك');
  }
  const owner = await store.byId(invite.owner_id);
  if (!owner || owner.status !== 'active') fail('مول هاد المكتب ما بقاش مفعل، هضر معاه');
  const consumed = await store.consumeOfficeInvite(hash);
  if (!consumed) fail('رمز الدعوة تستعمل ديجا، طلب رمز جديد من مول المكتب');
  await store.addOfficeMember(invite.owner_id, account.id,
    TEAM_ROLES.includes(invite.team_role) ? invite.team_role : 'clerk');
  return invite;
}
async function getAccountOrFail(id) {
  const account = await store.byId(id);
  if (!account) fail('هاد الحساب ما كاينش');
  return account;
}
// عزل كامل: صف حساب آخر = ما كاينش (البيانات أصلاً غير في workspace ديالو).
const own = (list, id, msg) => {
  const row = list.find((x) => x.id === id);
  if (!row) fail(msg);
  return row;
};
const ownClient = (ws, id) => own(ws.clients, id, 'هاد الموكّل ما كاينش في حسابك');
const ownCase = (ws, id) => own(ws.cases, id, 'هاد الملف ما كاينش في حسابك');

function deleteClientFromWs(ws, id) {
  ownClient(ws, id);
  const caseIds = new Set(ws.cases.filter((c) => c.clientId === id).map((c) => c.id));
  ws.sessions = ws.sessions.filter((s) => !caseIds.has(s.caseId));
  ws.documents = ws.documents.filter((d) => !caseIds.has(d.caseId));
  ws.tasks = ws.tasks.filter((t) => !caseIds.has(t.caseId));
  ws.deadlines = (ws.deadlines || []).filter((d) => !caseIds.has(d.caseId));
  ws.procedures = (ws.procedures || []).filter((d) => !caseIds.has(d.caseId));
  ws.originals = (ws.originals || []).filter((d) => d.clientId !== id);
  if (ws.fees) { ws.fees.expenses = (ws.fees.expenses || []).filter((e) => !caseIds.has(e.caseId)); ws.fees.clientFunds = (ws.fees.clientFunds || []).filter((e) => !caseIds.has(e.caseId)); }
  ws.files = ws.files.filter((f) => f.clientId !== id);
  ws.savedDocuments = ws.savedDocuments.filter((d) => d.clientId !== id);
  if (ws.fees) ws.fees.entries = ws.fees.entries.filter((e) => !caseIds.has(e.caseId));
  ws.cases = ws.cases.filter((c) => c.clientId !== id);
  ws.clients = ws.clients.filter((c) => c.id !== id);
}
function deleteCaseFromWs(ws, id) {
  ownCase(ws, id);
  ws.sessions = ws.sessions.filter((s) => s.caseId !== id);
  ws.documents = ws.documents.filter((d) => d.caseId !== id);
  ws.tasks = ws.tasks.filter((t) => t.caseId !== id);
  ws.deadlines = (ws.deadlines || []).filter((d) => d.caseId !== id);
  ws.procedures = (ws.procedures || []).filter((d) => d.caseId !== id);
  (ws.originals || []).forEach((d) => { if (d.caseId === id) d.caseId = null; });
  if (ws.fees) { ws.fees.expenses = (ws.fees.expenses || []).filter((e) => e.caseId !== id); ws.fees.clientFunds = (ws.fees.clientFunds || []).filter((e) => e.caseId !== id); }
  // الملفات المصورة والوثائق المحفوظة كتبقى عند الموكّل بلا ملف.
  ws.files.forEach((f) => { if (f.caseId === id) f.caseId = null; });
  ws.savedDocuments.forEach((d) => { if (d.caseId === id) d.caseId = null; });
  if (ws.fees) ws.fees.entries = ws.fees.entries.filter((e) => e.caseId !== id);
  ws.cases = ws.cases.filter((c) => c.id !== id);
}

/* ---------- سجل التدقيق + نسخة احتياطية يومية ---------- */
function audit(ws, account, office, action, entity, entityId, detail) {
  if (!Array.isArray(ws.audit)) ws.audit = [];
  const entry = {
    id: (ws.nextIds.audit = Math.max(ws.nextIds.audit || 1, 1), ws.nextIds.audit++),
    actorId: account ? account.id : null, actorName: account ? account.name : '',
    role: office ? office.myRole : '', action, entity,
    entityId: entityId || null, detail: String(detail || '').slice(0, 300),
    before: null, after: null, at: Date.now(),
  };
  ws.audit.push(entry); // النسخة القديمة في workspace كتبقى مقروءة
  if (ws.audit.length > 2000) ws.audit = ws.audit.slice(-2000);
  const ctx = auditCtx.getStore();
  if (ctx && office) {
    const { id, ...rest } = entry;
    ctx.queue.push({ ownerId: office.ownerId, ...rest });
  }
}
// قراءة السجل: الجديد من audit_log الثابت + القديم من workspace
// (قبل هاد النسخة) مدموجين بلا تضويب، الأحدث أولا، آخر 300.
async function mergedAudit(ownerId, ws) {
  const table = await store.listAudit(ownerId, 300);
  const legacy = [...(ws.audit || [])].map((a) => ({ before: null, after: null, ...a }));
  const fresh = legacy.filter((a) => !table.some((t) =>
    t.actorId === a.actorId && t.action === a.action && t.entity === a.entity &&
    t.entityId === a.entityId && Math.abs((t.at || 0) - (a.at || 0)) < 5000 &&
    t.before === null && t.after === null));
  return [...table, ...fresh].sort((a, b) => (b.at || 0) - (a.at || 0)).slice(0, 300);
}
function dailyBackup(ws) {
  const today = new Date().toISOString().slice(0, 10);
  if (!Array.isArray(ws.backups)) ws.backups = [];
  if (ws.backups.some((b) => b.date === today)) return false;
  const { backups, audit: _a, files, fees, ...rest } = ws;
  ws.backups.push({ date: today, at: Date.now(), data: {
    ...JSON.parse(JSON.stringify(rest)),
    filesMeta: (files || []).map(({ dataBase64, ...f }) => f),
    fees: { enabled: !!fees?.enabled, entries: fees?.entries || [],
      expenses: fees?.expenses || [], clientFunds: fees?.clientFunds || [] },
  } });
  ws.backups = ws.backups.slice(-7);
  return true;
}
/* نسخة كاملة في office_backups (30 يوم، بالوثائق المصورة كاملة).
   رمز الأتعاب ما كيدخلش في النسخة: الاسترجاع كيحافظ على الرمز
   الحالي. سجل التدقيق ما كيترجعش فوق الثابت أبداً.
   حد صادق: النسخة في نفس قاعدة البيانات عند نفس المزود — كتحمي
   من الغلط/المسح، ماشي من ضياع الحساب عند المزود. التصدير
   اليدوي «صدّر نسخة» هو اللي خاصو يتخزن برا. */
function snapshotData(ws) {
  const clone = JSON.parse(JSON.stringify(ws));
  clone.audit = [];
  clone.backups = [];
  if (clone.fees) clone.fees.pinHash = '';
  if (clone.clientPortal) clone.clientPortal.codeHash = ''; // كود QR ما يدخلش في النسخ
  return clone;
}
const snapshotCache = new Map(); // ownerId -> date (بلا استعلام في كل getAll)
async function snapshotDailyIfNeeded(ownerId, ws) {
  const today = new Date().toISOString().slice(0, 10);
  if (snapshotCache.get(ownerId) === today) return false;
  const existing = await store.listOfficeBackups(ownerId);
  if (existing.some((b) => b.date === today)) {
    snapshotCache.set(ownerId, today);
    return false;
  }
  await store.upsertOfficeBackup(ownerId, today, snapshotData(ws));
  snapshotCache.set(ownerId, today);
  return true;
}
async function mergedBackupList(ownerId, ws) {
  const table = await store.listOfficeBackups(ownerId);
  const seen = new Set(table.map((b) => b.date));
  const legacy = (ws.backups || [])
    .filter((b) => !seen.has(b.date))
    .map((b) => ({ date: b.date, at: b.at, source: 'legacy' }));
  return [...table, ...legacy].sort((a, b) => (a.date < b.date ? 1 : -1)).slice(0, 30);
}
const normName = (v) => String(v || '').trim().toLowerCase()
  .replace(/[أإآ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي').replace(/\s+/g, ' ');
/* مطابقة الموكّل: السمية كيف في لاكارط ناسيونال، مع تطبيع الحركات
   والهمزات وة/ه وى/ي واللكنات الفرنسية وترتيب الكلمات. المطابقة
   بوحدها ما كتعطي حتى دخول — موافقة المحامي هي القفلة. */
const normPortalName = (v) => String(v || '')
  .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
  .replace(/[\u064b-\u0652\u0670\u0640]/g, '')
  .toLowerCase()
  .replace(/[أإآٱ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي')
  .replace(/ؤ/g, 'و').replace(/ئ/g, 'ي').replace(/ء/g, '')
  .replace(/[^\p{L}\p{N}]+/gu, ' ').trim().split(/\s+/).filter(Boolean).sort().join(' ');
const normPortalPhone = (v) => {
  let d = String(v || '').replace(/[٠-٩]/g, (c) => String(c.charCodeAt(0)-0x660))
    .replace(/[۰-۹]/g, (c) => String(c.charCodeAt(0)-0x6f0)).replace(/\D/g, '');
  if (d.startsWith('00212')) d = '0' + d.slice(5);
  else if (d.startsWith('212') && d.length === 12) d = '0' + d.slice(3);
  return d;
};
const portalTokenOf = (args, ctx) => {
  const t = typeof args.portalToken === 'string' && args.portalToken.length <= 200 ? args.portalToken : '';
  return t || (ctx && ctx.portalCookieToken) || '';
};
async function requirePortalAccount(args, ctx) {
  const account = await store.portalSessionAccount(portalTokenOf(args, ctx));
  if (!account) fail('خاص تسجل الدخول بحساب الموكّل أولا', 401);
  return account;
}
// عرض الموكّل: قائمة بيضاء صريحة — بلا أتعاب، بلا ملاحظات داخلية،
// بلا CIN/عنوان/هاتف، بلا تدقيق، بلا ملفات ناس آخرين.
function portalCaseOut(ws, c) {
  const today = new Date().toISOString().slice(0, 10);
  const next = ws.sessions.filter((x) => x.caseId === c.id && !x.done && x.date >= today)
    .sort((a,b)=>(a.date+a.time).localeCompare(b.date+b.time))[0];
  const updates = [...(c.updates || [])].sort((a,b)=>b.createdAt-a.createdAt);
  return {
    subject: c.subject, caseNumber: c.caseNumber, court: c.court,
    caseType: c.caseType, stage: c.stage, status: c.archived ? 'closed' : c.status,
    nextSessionDate: next ? next.date : (updates[0]?.nextSessionDate || ''),
    nextSessionTime: next ? next.time : '',
    nextSessionCourtroom: next ? next.courtroom : '',
    latestUpdate: updates[0] ? { action: updates[0].action, createdAt: updates[0].createdAt } : null,
    requestedDocuments: ws.documents.filter((d)=>d.caseId===c.id && d.status==='missing').map((d)=>d.name),
  };
}

/* ---------- الآجال والتنبيهات: 7 أيام / 48 ساعة / 24 ساعة ----------
   المصادر: أجل الملف، الجلسات، الآجال القانونية، والمهام المسندة.
   التوقيت المحلي Africa/Casablanca كيتحول لـUTC (رمضان محسوب بـIntl).
   التنبيه كيتولد مرة وحدة لكل مرحلة/مستقبل (dedupKey)، كيبان في
   مركز التنبيهات داخل التطبيق، وكيتصيفط Web Push إلا كان مضبوط.
   الفات وما تسدش: كيبقى أحمر حتى يتعامل معاه مول المكتب بنفسو. */
const ALERT_STAGES = [
  { key: 'overdue', maxMs: 0, label: 'فات الأجل' },
  { key: '24h', maxMs: 24 * 3600e3, label: 'بقات 24 ساعة ولا قل' },
  { key: '48h', maxMs: 48 * 3600e3, label: 'بقات 48 ساعة ولا قل' },
  { key: '7d', maxMs: 7 * 24 * 3600e3, label: 'بقات سيمانة ولا قل' },
];
function casablancaToUtcMs(date, time) {
  if (!validCalendarDate(date)) return null;
  const t = /^([01]\d|2[0-3]):[0-5]\d$/.test(time || '') ? time : '23:59';
  const [y, mo, d] = date.split('-').map(Number);
  const [hh, mm] = t.split(':').map(Number);
  let utc = Date.UTC(y, mo - 1, d, hh, mm);
  const fmt = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Africa/Casablanca', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  });
  for (let i = 0; i < 3; i++) {
    const parts = {};
    for (const part of fmt.formatToParts(new Date(utc))) parts[part.type] = part.value;
    const asUtc = Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour % 24, +parts.minute);
    const diff = Date.UTC(y, mo - 1, d, hh, mm) - asUtc;
    if (!diff) break;
    utc += diff;
  }
  return utc;
}
function deadlineStageOf(dueMs, now = Date.now()) {
  if (dueMs === null || dueMs === undefined) return null;
  const left = dueMs - now;
  for (const st of ALERT_STAGES) if (left <= st.maxMs) return st;
  return null;
}
function requirePastConfirm(date, time, confirmedPast, label) {
  const due = casablancaToUtcMs(date, time);
  if (due !== null && due < Date.now() && !confirmedPast) {
    fail(`تنبيه: ${label} فايت ديجا (${date} ${time || '23:59'}). إلا متأكد، علم «عارف أنه فايت» وعاود الحفظ`);
  }
  return due;
}
function alertSources(ws) {
  const out = [];
  const caseById = new Map(ws.cases.map((c) => [c.id, c]));
  const clientById = new Map(ws.clients.map((c) => [c.id, c]));
  const label = (caseId) => {
    const c = caseById.get(caseId);
    if (!c) return '';
    const cl = clientById.get(c.clientId);
    return [cl && cl.name, c.subject].filter(Boolean).join(' — ');
  };
  for (const c of ws.cases) {
    if (c.archived || c.status === 'closed' || !c.deadlineDate || c.deadlineHandledAt) continue;
    out.push({ kind: 'case', sourceId: c.id, caseId: c.id,
      date: c.deadlineDate, time: c.deadlineTime || '23:59',
      title: `أجل الملف: ${label(c.id)}`, assignedId: c.assignedToId });
  }
  for (const x of ws.sessions) {
    const c = caseById.get(x.caseId);
    if (!c || c.archived || x.done || x.handledAt || !x.date) continue;
    out.push({ kind: 'session', sourceId: x.id, caseId: x.caseId,
      date: x.date, time: x.time || '23:59',
      title: `جلسة: ${label(x.caseId)}`, assignedId: c.assignedToId });
  }
  for (const d of ws.deadlines || []) {
    const c = caseById.get(d.caseId);
    if (!c || c.archived || d.done || d.handledAt || !d.date) continue;
    out.push({ kind: 'deadline', sourceId: d.id, caseId: d.caseId,
      date: d.date, time: d.time || '23:59',
      title: `أجل ${d.kind}: ${label(d.caseId)}`, assignedId: c.assignedToId });
  }
  for (const t of ws.tasks) {
    if (t.done || t.handledAt || !t.date) continue;
    const c = t.caseId ? caseById.get(t.caseId) : null;
    if (c && c.archived) continue;
    out.push({ kind: 'task', sourceId: t.id, caseId: t.caseId || null,
      date: t.date, time: t.time || '23:59',
      title: `مهمة: ${t.title}`, assignedId: t.assigneeId || (c && c.assignedToId) });
  }
  return out;
}
/* كيولد تنبيهات جديدة فقط (بلا تكرار) لمول المكتب + المسند ليه.
   كيرجع الجداد باش يتصيفطو Push. ما كيحفظش بوحدو. */
function generateDeadlineAlerts(ws, ownerId, now = Date.now()) {
  if (!Array.isArray(ws.notifications)) ws.notifications = [];
  if (!ws.nextIds.notifications) {
    ws.nextIds.notifications = ws.notifications.reduce((m, x) => Math.max(m, x.id || 0), 0) + 1;
  }
  const seen = new Set(ws.notifications.map((x) => x.dedupKey));
  const fresh = [];
  for (const src of alertSources(ws)) {
    const dueMs = casablancaToUtcMs(src.date, src.time);
    const stage = deadlineStageOf(dueMs, now);
    if (!stage) continue;
    const recipients = [...new Set([ownerId, src.assignedId].filter(Boolean))];
    for (const recipientId of recipients) {
      const dedupKey = `${src.kind}:${src.sourceId}:${dueMs}:${stage.key}:${recipientId}`;
      if (seen.has(dedupKey)) continue;
      seen.add(dedupKey);
      const row = {
        id: ws.nextIds.notifications++, recipientId, kind: src.kind,
        sourceId: src.sourceId, caseId: src.caseId, stage: stage.key,
        title: src.title,
        body: `${stage.label} — الأجل ${src.date} مع ${src.time}`,
        dueAt: dueMs, dedupKey, readAt: null, createdAt: now, pushSentAt: null,
      };
      ws.notifications.push(row);
      fresh.push(row);
    }
  }
  if (ws.notifications.length > 500) ws.notifications = ws.notifications.slice(-500);
  return fresh;
}

/* ---------- Web Push (VAPID) بلا مكتبة خارجية ----------
   المفاتيح غير من البيئة: VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY /
   VAPID_SUBJECT (mailto: ولا https:). بلا بيهم التطبيق خدام عادي
   بالتنبيهات الداخلية. المفتاح الخاص ما كيدخلش للريبو ولا للشات.
   توليد المفاتيح (مرة وحدة، عند المالك):
   node -e "const c=require('crypto');const {publicKey,privateKey}=c.generateKeyPairSync('ec',{namedCurve:'prime256v1'});const j=privateKey.export({format:'jwk'});const pub=Buffer.concat([Buffer.from([4]),Buffer.from(j.x,'base64url'),Buffer.from(j.y,'base64url')]);console.log('VAPID_PUBLIC_KEY='+pub.toString('base64url'));console.log('VAPID_PRIVATE_KEY='+j.d)"
   الـAPK (WebView) ما فيهش Web Push: خاصو FCM (Firebase) — طبقة
   المزود لتحت مهيأة ليه: provider='fcm' + FCM_SERVICE_ACCOUNT_JSON
   في البيئة + google-services.json في بناء الـAPK. */
const b64url = (buf) => Buffer.from(buf).toString('base64url');
const fromB64url = (s) => Buffer.from(String(s || ''), 'base64url');
function vapidConfig() {
  const publicKey = process.env.VAPID_PUBLIC_KEY || '';
  const privateKey = process.env.VAPID_PRIVATE_KEY || '';
  const subject = process.env.VAPID_SUBJECT || '';
  if (!publicKey || !privateKey || !subject) return null;
  try {
    if (fromB64url(publicKey).length !== 65 || fromB64url(privateKey).length !== 32) return null;
  } catch { return null; }
  return { publicKey, privateKey, subject };
}
function vapidJwt(endpoint, cfg) {
  const aud = new URL(endpoint).origin;
  const pub = fromB64url(cfg.publicKey);
  const key = crypto.createPrivateKey({ format: 'jwk', key: {
    kty: 'EC', crv: 'P-256',
    x: b64url(pub.subarray(1, 33)), y: b64url(pub.subarray(33, 65)),
    d: cfg.privateKey,
  } });
  const head = b64url(JSON.stringify({ typ: 'JWT', alg: 'ES256' }));
  const body = b64url(JSON.stringify({
    aud, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: cfg.subject,
  }));
  const sig = crypto.sign('sha256', Buffer.from(`${head}.${body}`),
    { key, dsaEncoding: 'ieee-p1363' });
  return `${head}.${body}.${b64url(sig)}`;
}
function hkdfExpand(prk, info, len) {
  const out = [];
  let t = Buffer.alloc(0);
  for (let i = 1; Buffer.concat(out).length < len; i++) {
    t = crypto.createHmac('sha256', prk)
      .update(Buffer.concat([t, info, Buffer.from([i])])).digest();
    out.push(t);
  }
  return Buffer.concat(out).subarray(0, len);
}
/* تشفير aes128gcm (RFC 8291) لحمولة Web Push. */
function encryptWebPushPayload(subscription, payload) {
  const uaPublic = fromB64url(subscription.keys && subscription.keys.p256dh);
  const authSecret = fromB64url(subscription.keys && subscription.keys.auth);
  if (uaPublic.length !== 65 || authSecret.length < 16) throw new Error('bad subscription keys');
  const ecdh = crypto.createECDH('prime256v1');
  ecdh.generateKeys();
  const asPublic = ecdh.getPublicKey();
  const shared = ecdh.computeSecret(uaPublic);
  const salt = crypto.randomBytes(16);
  const prkKey = crypto.createHmac('sha256', authSecret).update(shared).digest();
  const keyInfo = Buffer.concat([
    Buffer.from('WebPush: info\0'), uaPublic, asPublic,
  ]);
  const ikm = hkdfExpand(prkKey, keyInfo, 32);
  const prk = crypto.createHmac('sha256', salt).update(ikm).digest();
  const cek = hkdfExpand(prk, Buffer.from('Content-Encoding: aes128gcm\0'), 16);
  const nonce = hkdfExpand(prk, Buffer.from('Content-Encoding: nonce\0'), 12);
  const cipher = crypto.createCipheriv('aes-128-gcm', cek, nonce);
  const plain = Buffer.concat([Buffer.from(payload, 'utf8'), Buffer.from([2])]);
  const encrypted = Buffer.concat([cipher.update(plain), cipher.final(), cipher.getAuthTag()]);
  const header = Buffer.alloc(21);
  salt.copy(header, 0);
  header.writeUInt32BE(4096, 16);
  header[20] = asPublic.length;
  return Buffer.concat([header, asPublic, encrypted]);
}
async function sendWebPush(subscription, payloadObj, fetchFn) {
  const cfg = vapidConfig();
  if (!cfg) return { skipped: 'vapid-not-configured' };
  const body = encryptWebPushPayload(subscription, JSON.stringify(payloadObj));
  const doFetch = fetchFn || globalThis.fetch;
  const res = await doFetch(subscription.endpoint, {
    method: 'POST',
    headers: {
      Authorization: `vapid t=${vapidJwt(subscription.endpoint, cfg)}, k=${cfg.publicKey}`,
      'Content-Encoding': 'aes128gcm',
      'Content-Type': 'application/octet-stream',
      TTL: '86400', Urgency: 'high',
    },
    body, signal: AbortSignal.timeout(5000),
  });
  return { status: res.status };
}
/* طبقة المزود: webpush دابا، fcm مهيأ (خاص إعداد Firebase عند المالك). */
const pushProviders = {
  async webpush(sub, payload, fetchFn) { return sendWebPush(sub, payload, fetchFn); },
  async fcm() {
    if (!process.env.FCM_SERVICE_ACCOUNT_JSON) return { skipped: 'fcm-not-configured' };
    return { skipped: 'fcm-not-implemented-yet' };
  },
};
async function dispatchPushForNotifications(rows, fetchFn) {
  let sent = 0, cleaned = 0, skipped = 0;
  for (const row of rows) {
    const subs = await store.listPushSubscriptions(row.recipientId);
    const payload = {
      title: row.title, body: row.body, tag: row.dedupKey,
      url: '/?tab=deadlines', stage: row.stage, kind: row.kind,
    };
    let delivered = false;
    for (const sub of subs) {
      if (sub.provider==='webpush' && !validPushEndpoint(sub.endpoint)) { skipped++; continue; }
      const provider = pushProviders[sub.provider] || pushProviders.webpush;
      try {
        const r = await provider(sub, payload, fetchFn);
        if (r && (r.status === 404 || r.status === 410)) {
          await store.deletePushSubscription(sub.endpoint);
          cleaned++;
        } else if (r && r.status >= 200 && r.status < 300) { sent++; delivered = true; }
        else skipped++;
      } catch { skipped++; }
    }
    if (delivered) row.pushSentAt = Date.now();
  }
  return { sent, cleaned, skipped };
}
/* توليد + حفظ + Push لمكتب واحد. كيتستعمل في getAll والكرون. */
async function refreshDeadlineAlerts(ownerId, fetchFn) {
  const ws = await loadWs(ownerId);
  const fresh = generateDeadlineAlerts(ws, ownerId);
  if (fresh.length) {
    await store.saveWorkspace(ownerId, ws);
    const r = await dispatchPushForNotifications(fresh, fetchFn);
    if (fresh.some((x) => x.pushSentAt)) await store.saveWorkspace(ownerId, ws);
    return { fresh: fresh.length, ...r };
  }
  return { fresh: 0, sent: 0, cleaned: 0, skipped: 0 };
}

/* ---------- الـactions (28 الأصلية + adminSetPaidUntil) ---------- */
const actions = {
  async getAll(args, ctx) {
    const account = await store.sessionAccount(tokenOf(args, ctx));
    const office = account ? await officeOf(account) : null;
    // إدارة الحسابات للمدير مول مكتبو فقط: العضو ما كيشوفهاش.
    const isAdmin = !!account && isAdminAccount(account) && office.isOwner;
    const all = isAdmin ? await store.listAccounts() : [];
    const needsSetup = (await store.countAccounts()) === 0;
    const accounts = all.map(accountOut);
    const base = {
      sessionToken: '', needsSetup, isPlatformOwner: false, isAdmin,
      account: account ? accountOut(account) : null,
      office, accounts, legacyUnclaimed: false,
      pendingCount: accounts.filter((a) => a.status === 'pending').length,
    };
    if (!account) {
      return {
        ...base, locked: true, clients: [], cases: [], sessions: [],
        documents: [], tasks: [], files: [], savedDocuments: [], deadlines: [], procedures: [], originals: [], audit: [], backups: [], notifications: [],
        feesEnabled: false, feesHasPin: false, officeIdentity: { name:'', logo:'', unlocked:false }, clientPortal: { enabled:false, pendingCount:0 },
      };
    }
    if (account && !isAdminAccount(account) && subscriptionExpired(office.owner)) {
      return { ...base, locked:true, subscriptionExpired:true, subscriptionMessage:SUBSCRIPTION_EXPIRED_MSG,
        clients:[],cases:[],sessions:[],documents:[],tasks:[],files:[],savedDocuments:[],deadlines:[],procedures:[],originals:[],audit:[],backups:[],notifications:[],feesEnabled:false,feesHasPin:false, officeIdentity:{name:'',logo:'',unlocked:false}, clientPortal:{enabled:false,pendingCount:0} };
    }
    if (account.must_change_password) {
      // دخل بكلمة مؤقتة: حتى بيانات ما كتبان حتى يبدل كلمة السر.
      return {
        ...base, locked: false, clients: [], cases: [], sessions: [],
        documents: [], tasks: [], files: [], savedDocuments: [], deadlines: [], procedures: [], originals: [], audit: [], backups: [], notifications: [],
        feesEnabled: false, feesHasPin: false, officeIdentity: { name:'', logo:'', unlocked:false }, clientPortal: { enabled:false, pendingCount:0 },
      };
    }
    // توليد تنبيهات الآجال عند الفتح (الكرون كيديرها والتطبيق مسدود).
    try { await refreshDeadlineAlerts(office.ownerId); }
    catch (e) { console.error('deadline alerts failed', e); }
    const ws = await loadWs(office.ownerId);
    setAuditActor(account, office);
    if (dailyBackup(ws)) await store.saveWorkspace(office.ownerId, ws);
    // نسخة كاملة ديال اليوم في الجدول (القديمة في workspace كتبقى fallback).
    try { await snapshotDailyIfNeeded(office.ownerId, ws); }
    catch (e) { console.error('daily snapshot failed', e); }
    // الكاتب/المساعد: غير المسند ليه وكلشي مربوط بيه.
    const restricted = isRestricted(office);
    const myCases = restricted ? assignedCaseIds(ws, account.id) : null;
    const myClients = restricted ? assignedClientIds(ws, account.id) : null;
    const inScope = {
      clients: restricted ? ws.clients.filter((c) => myClients.has(c.id)) : ws.clients,
      cases: restricted ? ws.cases.filter((c) => myCases.has(c.id)) : ws.cases,
      sessions: restricted ? ws.sessions.filter((x) => myCases.has(x.caseId)) : ws.sessions,
      documents: restricted ? ws.documents.filter((x) => myCases.has(x.caseId)) : ws.documents,
      tasks: restricted
        ? ws.tasks.filter((t) => t.assigneeId === account.id || (t.caseId && myCases.has(t.caseId)))
        : ws.tasks,
      files: restricted
        ? ws.files.filter((f) => (f.caseId && myCases.has(f.caseId)) || myClients.has(f.clientId))
        : ws.files,
      savedDocuments: restricted
        ? ws.savedDocuments.filter((d) => (d.caseId && myCases.has(d.caseId)) ||
            (d.clientId && myClients.has(d.clientId)))
        : ws.savedDocuments,
      deadlines: restricted ? (ws.deadlines || []).filter((d) => myCases.has(d.caseId)) : (ws.deadlines || []),
      procedures: restricted ? (ws.procedures || []).filter((d) => myCases.has(d.caseId)) : (ws.procedures || []),
      originals: restricted
        ? (ws.originals || []).filter((d) => (d.caseId && myCases.has(d.caseId)) || myClients.has(d.clientId))
        : (ws.originals || []),
    };
    const byName = (a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
    const byDateTime = (a, b) =>
      a.date < b.date ? -1 : a.date > b.date ? 1 : a.time < b.time ? -1 : a.time > b.time ? 1 : 0;
    return {
      ...base, locked: false,
      clients: [...inScope.clients].sort(byName),
      cases: [...inScope.cases].sort((a,b)=>a.id-b.id).map((c)=>({ ...c, shareToken: office.isOwner ? c.shareToken : '', shareExpiresAt: office.isOwner ? (c.shareExpiresAt||null) : null })),
      sessions: [...inScope.sessions].sort(byDateTime),
      documents: [...inScope.documents].sort((a, b) => a.id - b.id),
      tasks: [...inScope.tasks].sort(byDateTime),
      files: [...inScope.files].sort((a, b) => a.id - b.id).map((f) => ({
        id: f.id, clientId: f.clientId, caseId: f.caseId, title: f.title,
        category: f.category, contentType: f.contentType, fileName: f.fileName,
        sizeBytes: f.sizeBytes, notes: f.notes,
        archiveYear: archiveYearOf(f.archiveYear, f.createdAt),
        uploadedById: f.uploadedById ?? null,
        uploadedByName: f.uploadedByName || '',
        url: `data:${f.contentType};base64,${f.dataBase64}`,
        createdAt: f.createdAt,
      })),
      savedDocuments: [...inScope.savedDocuments].sort((a, b) => a.id - b.id),
      deadlines: [...inScope.deadlines].sort(byDateTime),
      procedures: [...inScope.procedures].sort((a, b) => a.id - b.id),
      originals: [...inScope.originals].sort((a, b) => b.id - a.id),
      notifications: (ws.notifications || [])
        .filter((x) => x.recipientId === account.id)
        .sort((a, b) => b.createdAt - a.createdAt).slice(0, 100),
      pushConfigured: !!vapidConfig(),
      audit: office.isOwner ? await mergedAudit(office.ownerId, ws) : [],
      backups: office.isOwner ? await mergedBackupList(office.ownerId, ws) : [],
      // الأتعاب: غير علم التفعيل لمول المكتب؛ المبالغ ما كتخرجش من هنا أبداً.
      feesEnabled: office.isOwner && professionOf(account)==='lawyer' ? !!ws.fees?.enabled : false,
      feesHasPin: office.isOwner && professionOf(account)==='lawyer' ? !!ws.fees?.pinHash : false,
      officeIdentity: officeIdentityOf(ws),
      clientPortal: office.isOwner
        ? { enabled: !!ws.clientPortal?.codeHash,
            pendingCount: (await store.portalLinksForOwner(office.ownerId)).filter((l)=>l.status==='pending').length }
        : { enabled: false, pendingCount: 0 },
    };
  },

  async setupFirstAdmin(args, ctx) {
    const name = strField(args, 'name', { min: 1, max: 80, minMsg: 'خاص الاسم' });
    const username = usernameField(args);
    const password = passwordField(args);
    const profession = professionField(args);
    const claimLegacy = boolField(args, 'claimLegacy', false);
    if ((await store.countAccounts()) > 0) fail('الحسابات بدات صافي، سجل الدخول بحسابك');
    const account = await createAccount({
      name, username, password, profession, role: 'admin', status: 'active',
      makePrimary: claimLegacy,
    });
    const token = await store.createSession(account.id);
    ctx.setCookie(token);
    return { token };
  },

  async register(args) {
    const name = strField(args, 'name', { min: 1, max: 80, minMsg: 'خاص الاسم والاسم العائلي' });
    const username = usernameField(args);
    const password = passwordField(args);
    const profession = professionField(args);
    const inviteCode = strField(args, 'inviteCode', { max: 40, def: '' });
    if (!inviteCode) {
      await createAccount({ name, username, password, profession, role: 'member', status: 'pending' });
      return { ok: true };
    }
    // برمز دعوة من مول مكتب: الحساب كيتفعل نيشان وكيدخل لفريق المكتب.
    const hash = inviteCodeHash(inviteCode);
    const invite = await store.findOfficeInvite(hash);
    if (!invite || toMs(invite.expires_at) < Date.now()) {
      if (invite) await store.deleteOfficeInvite(hash);
      fail('رمز الدعوة ما صالحش ولا سالات مدتو، طلب رمز جديد من مول المكتب');
    }
    if (await store.byUsername(username)) fail('هاد اسم الدخول مستعمل، اختار واحد آخر');
    if (invite.team_role === 'entry') {
      const consumed = await store.consumeOfficeInvite(hash);
      if (!consumed) fail('كود الدخول تستعمل ديجا، طلب كود جديد');
      await createAccount({ name, username, password, profession, role: 'member', status: 'active' });
      return { ok: true };
    }
    const account = await createAccount({ name, username, password, profession, role: 'member', status: 'active' });
    await redeemInvite(account, inviteCode);
    return { ok: true, joinedOffice: true };
  },

  /* ---------- المكتب والفريق ---------- */

  /* هوية المكتب (إضافة مدفوعة 1000 درهم): مول التطبيق كيولد كود
     لمكتب معين من بعد الخلاص، الكود مربوط بداك المكتب بوحدو،
     استعمال واحد، وكيتحفظ غير الهاش ديالو في workspace المكتب. */
  async adminGenerateIdentityCode(args, ctx) {
    await requireAdmin(args, ctx);
    const targetId = intOrNull(args.accountId);
    if (!targetId) fail('خاص تختار المكتب');
    const target = await getAccountOrFail(targetId);
    if (await store.membershipOf(targetId)) fail('هاد الحساب عضو في مكتب آخر، الكود كيتصايب لمول المكتب');
    const part = () => crypto.randomBytes(3).toString('hex').toUpperCase();
    const code = `ID-${part()}-${part()}`;
    const expiresAt = Date.now() + 30 * 24 * 60 * 60 * 1000;
    await mutateWs(targetId, (ws) => {
      ws.officeIdentity.codeHash = inviteCodeHash(code);
      ws.officeIdentity.codeExpiresAt = expiresAt;
      return { ok: true };
    });
    return { code, expiresAt, officeName: target.name };
  },

  async redeemIdentityCode(args, ctx) {
    const code = strField(args, 'code', { min: 4, max: 40, minMsg: 'دخل كود تفعيل الهوية' });
    const { account, office } = await requireOfficeOwner(args, ctx);
    if (professionOf(account) !== 'lawyer') fail('هوية المكتب غير للمحامي مول المكتب', 403);
    return mutateWs(office.ownerId, (ws) => {
      if (ws.officeIdentity.unlocked) fail('هوية المكتب مفعلة ديجا عندك');
      if (!ws.officeIdentity.codeHash || inviteCodeHash(code) !== ws.officeIdentity.codeHash
          || (ws.officeIdentity.codeExpiresAt && ws.officeIdentity.codeExpiresAt < Date.now()))
        fail('كود تفعيل الهوية ما صالحش لهاد المكتب، تأكد منو ولا طلب كود جديد', 403);
      ws.officeIdentity.unlocked = true;
      ws.officeIdentity.codeHash = '';
      ws.officeIdentity.codeExpiresAt = null;
      audit(ws, account, office, 'فعل', 'هوية المكتب', null, 'تفعلات هوية المكتب بكود');
      return { ok: true, officeIdentity: officeIdentityOf(ws) };
    });
  },

  async setOfficeIdentity(args, ctx) {
    const { account, office } = await requireOfficeOwner(args, ctx);
    if (professionOf(account) !== 'lawyer') fail('هوية المكتب غير للمحامي مول المكتب', 403);
    const name = strField(args, 'name', { max: 80, def: '' }).trim();
    let logo; // undefined = خليه كيف ما هو، '' = حيدو
    if (args.logo !== undefined) {
      if (args.logo === '') logo = '';
      else {
        logo = validOfficeLogo(args.logo);
        if (!logo) fail('اللوغو خاصو يكون صورة PNG ولا JPEG ولا WebP، ما تفوتش 512KB');
      }
    }
    return mutateWs(office.ownerId, (ws) => {
      if (!ws.officeIdentity.unlocked)
        fail('هوية المكتب إضافة مدفوعة (1000 درهم) باقي ما تفعلاتش عندك، دخل كود التفعيل أولا', 403);
      ws.officeIdentity.name = name;
      if (logo !== undefined) ws.officeIdentity.logo = logo;
      audit(ws, account, office, 'بدل', 'هوية المكتب', null, name);
      return { ok: true, officeIdentity: officeIdentityOf(ws) };
    });
  },

  /* ---------- بوابة الموكّل (QR + موافقة المحامي) ---------- */
  async portalGenerateCode(args, ctx) {
    const { account, office } = await requireOfficeOwner(args, ctx);
    if (professionOf(account) !== 'lawyer') fail('بوابة الموكّل غير للمحامي مول المكتب', 403);
    const part = () => crypto.randomBytes(3).toString('hex').toUpperCase();
    const code = `MOUKIL-${part()}-${part()}`;
    await mutateWs(office.ownerId, (ws) => {
      ws.clientPortal = { codeHash: inviteCodeHash(code) };
      audit(ws, account, office, 'صايب', 'بوابة الموكّل', null, 'تصايب/تبدل كود QR ديال بوابة الموكّل');
      return { ok: true };
    });
    return { ok: true, code };
  },

  async portalRegister(args, ctx) {
    const name = strField(args, 'name', { min: 3, max: 120, minMsg: 'كتب الاسم الكامل كيف ما هو في لاكارط ناسيونال' });
    const phone = normPortalPhone(strField(args, 'phone', { min: 9, max: 20, minMsg: 'دخل رقم التيليفون' }));
    if (!/^0[5-7]\d{8}$/.test(phone)) fail('رقم التيليفون ما صحيحش، مثال: 0612345678');
    const password = passwordField(args);
    const officeCode = strField(args, 'officeCode', { min: 4, max: 40, minMsg: 'خاص كود المكتب من QR ديال المحامي' });
    const ip = (ctx && ctx.ip) || 'unknown';
    if (!(await store.portalAttempt(`reg:${ip}:${phone}`, 5, 3600e3)) ||
        !(await store.portalAttempt(`regip:${ip}`, 30, 3600e3)))
      fail('محاولات كثيرة، تسنى شوية وعاود', 429);
    const ownerId = await store.findPortalOffice(inviteCodeHash(officeCode));
    const owner = ownerId ? await store.byId(ownerId) : null;
    if (!owner || owner.status !== 'active' || subscriptionExpired(owner))
      fail('هاد الكود ما صالحش، طلب QR جديد من المحامي ديالك', 403);
    let portal = await store.portalByPhone(phone);
    if (portal) {
      // رقم مسجل: خاص كلمة السر ديالو باش ما يتسرقش الحساب، والسمية تطابق.
      if (!checkPass(password, portal.password_hash) || normPortalName(portal.name) !== normPortalName(name))
        fail('هاد الرقم مسجل ديجا بسمية ولا كلمة سر مختلفة، سجل الدخول ولا هضر مع المحامي', 403);
    } else {
      portal = await store.createPortalAccount({ name: name.trim(), phone, passwordHash: hashPass(password) });
    }
    // المطابقة: السمية المطبعة + الرقم، غير داخل مكتب هاد QR.
    const ws = await loadWs(ownerId);
    const matches = ws.clients.filter((c) =>
      normPortalName(c.name) === normPortalName(name) && normPortalPhone(c.phone) === phone);
    for (const c of matches) await store.upsertPortalLink(portal.id, ownerId, c.id);
    const token = await store.createPortalSession(portal.id);
    if (ctx && ctx.setPortalCookie) ctx.setPortalCookie(token);
    // جواب واحد كيف ما كانت المطابقة: حتى معلومة ما كتتسرب قبل الموافقة.
    return { ok: true, token,
      message: 'تسجل حسابك. إلا كان ملفك عند هاد المحامي، غادي يوصلو طلب ويوافق عليه بنفسو عاد يبان ليك ملفك.' };
  },

  async portalLogin(args, ctx) {
    const phone = normPortalPhone(strField(args, 'phone', { min: 9, max: 20, minMsg: 'دخل رقم التيليفون' }));
    const password = typeof args.password === 'string' ? args.password : '';
    if (!password || password.length > 64) fail('دخل كلمة السر');
    const ip = (ctx && ctx.ip) || 'unknown';
    if (!(await store.portalAttempt(`login:${ip}:${phone}`, 10, 3600e3)))
      fail('محاولات كثيرة، تسنى شوية وعاود', 429);
    const portal = await store.portalByPhone(phone);
    if (!portal || portal.status !== 'active') fail('الرقم ولا كلمة السر غالطين', 401);
    if (toMs(portal.locked_until) && toMs(portal.locked_until) > Date.now())
      fail('محاولات كثيرة غالطة، تسنى شوية وعاود', 429);
    if (!checkPass(password, portal.password_hash)) {
      const failed = (portal.failed_attempts || 0) + 1;
      await store.updatePortalAccount(portal.id, failed >= MAX_FAILED
        ? { failed_attempts: 0, locked_until: Date.now() + LOCKOUT_MS }
        : { failed_attempts: failed });
      fail('الرقم ولا كلمة السر غالطين', 401);
    }
    await store.updatePortalAccount(portal.id, { failed_attempts: 0, locked_until: null, last_login_at: Date.now() });
    const token = await store.createPortalSession(portal.id);
    if (ctx && ctx.setPortalCookie) ctx.setPortalCookie(token);
    return { ok: true, token };
  },

  async portalLogout(args, ctx) {
    await store.deletePortalSession(portalTokenOf(args, ctx));
    if (ctx && ctx.clearPortalCookie) ctx.clearPortalCookie();
    return { ok: true };
  },

  async portalMe(args, ctx) {
    const portal = await requirePortalAccount(args, ctx);
    const links = (await store.portalLinksForAccount(portal.id)).filter((l) => l.status === 'approved');
    const offices = [];
    for (const link of links) {
      const owner = await store.byId(link.owner_id);
      if (!owner || owner.status !== 'active' || subscriptionExpired(owner)) continue;
      const ws = await loadWs(link.owner_id);
      const client = ws.clients.find((c) => c.id === link.client_id);
      if (!client) continue;
      offices.push({
        officeName: officeIdentityOf(ws).name || owner.name,
        officeLogo: officeIdentityOf(ws).logo,
        clientName: client.name,
        cases: ws.cases.filter((c) => c.clientId === link.client_id).map((c) => portalCaseOut(ws, c)),
      });
    }
    // بلا موافقة: نفس الجواب كيف ما كان الطلب (كاين ولا ما كاينش).
    return { ok: true, name: portal.name, status: offices.length ? 'approved' : 'waiting', offices };
  },

  async portalRequests(args, ctx) {
    const { account, office } = await requireOfficeOwner(args, ctx);
    if (professionOf(account) !== 'lawyer') fail('بوابة الموكّل غير للمحامي مول المكتب', 403);
    const ws = await loadWs(office.ownerId);
    const links = await store.portalLinksForOwner(office.ownerId);
    const out = [];
    for (const l of links.filter((x) => x.status === 'pending' || x.status === 'approved')) {
      const portal = await store.portalById(l.portal_account_id);
      const client = ws.clients.find((c) => c.id === l.client_id);
      if (!portal || !client) continue;
      out.push({
        id: l.id, status: l.status, requestedAt: toMs(l.requested_at),
        portalName: portal.name, portalPhone: portal.phone,
        clientId: client.id, clientName: client.name, clientPhone: client.phone,
        cases: ws.cases.filter((c) => c.clientId === client.id)
          .map((c) => ({ subject: c.subject, caseNumber: c.caseNumber })),
      });
    }
    return { ok: true, enabled: !!ws.clientPortal?.codeHash, requests: out };
  },

  async portalDecide(args, ctx) {
    const linkId = idField(args, 'linkId');
    const decision = enumField(args, 'decision', ['approve', 'reject', 'revoke'], null, 'خاص تختار الموافقة ولا الرفض ولا الإلغاء');
    const { account, office } = await requireOfficeOwner(args, ctx);
    if (professionOf(account) !== 'lawyer') fail('بوابة الموكّل غير للمحامي مول المكتب', 403);
    const link = await store.portalLinkById(linkId);
    if (!link || link.owner_id !== office.ownerId) fail('هاد الطلب ما كاينش في مكتبك', 403);
    if (decision === 'approve') {
      if (link.status !== 'pending') fail('هاد الطلب ما بقاش كيتسنى');
      await store.setPortalLinkStatus(link.id, 'approved', account.id);
      // ملفات مكررة لنفس الشخص: المحامي اختار واحد، الباقي كيترفض.
      const others = (await store.portalLinksForOwner(office.ownerId)).filter((x) =>
        x.id !== link.id && x.portal_account_id === link.portal_account_id && x.status === 'pending');
      for (const o of others) await store.setPortalLinkStatus(o.id, 'rejected', account.id);
    } else if (decision === 'reject') {
      if (link.status !== 'pending') fail('هاد الطلب ما بقاش كيتسنى');
      await store.setPortalLinkStatus(link.id, 'rejected', account.id);
    } else {
      if (link.status !== 'approved') fail('هاد الدخول ما مفعلش');
      await store.setPortalLinkStatus(link.id, 'revoked', account.id);
      await store.deletePortalSessions(link.portal_account_id); // الجلسة كتسالي في الحين
    }
    await mutateWs(office.ownerId, (ws) => {
      audit(ws, account, office,
        decision === 'approve' ? 'وافق' : decision === 'reject' ? 'رفض' : 'لغى',
        'بوابة الموكّل', link.client_id, `طلب بوابة الموكّل ${decision}`);
      return { ok: true };
    });
    return { ok: true };
  },

  async officeCreateMember(args, ctx) {
    const name = strField(args, 'name', { min: 1, max: 80, minMsg: 'خاص الاسم والاسم العائلي' });
    const username = usernameField(args);
    const password = passwordField(args);
    const teamRole = teamRoleField(args);
    const { account } = await requireOfficeOwner(args, ctx);
    const member = await createAccount({
      name, username, password,
      profession: teamRole === 'trainee' ? 'lawyer' : 'clerk',
      role: 'member', status: 'active',
    });
    await store.addOfficeMember(account.id, member.id, teamRole);
    return { id: member.id };
  },

  async officeCreateInvite(args, ctx) {
    const teamRole = teamRoleField(args);
    const { account } = await requireOfficeOwner(args, ctx);
    const part = () => crypto.randomBytes(3).toString('hex').toUpperCase();
    const code = `DALIL-${part()}-${part()}`;
    const expiresAt = Date.now() + 7 * 24 * 60 * 60 * 1000;
    await store.createOfficeInvite(inviteCodeHash(code), account.id, teamRole, expiresAt);
    return { code, expiresAt };
  },

  /* كود دخول عام من المدير: يصيفطو لأي واحد بغا يدخل، يكتبو في
     تصايب الحساب ويدخل نيشان بلا انتظار القبول. كل مرة كود جديد
     مختلف، استعمال واحد، كيسالي في 15 دقيقة، وملي
     يتصايب كود جديد الأكواد القديمة اللي ما تستعملاتش كتلغى نيشان.
     كيتخزن غير الهاش ديالو. */
  async adminCreateEntryCode(args, ctx) {
    const account = await requireAdmin(args, ctx);
    await store.deleteEntryCodes(account.id);
    const part = () => crypto.randomBytes(3).toString('hex').toUpperCase();
    const code = `DALIL-${part()}-${part()}`;
    const expiresAt = Date.now() + 15 * 60 * 1000;
    await store.createOfficeInvite(inviteCodeHash(code), account.id, 'entry', expiresAt);
    return { code, expiresAt };
  },

  async officeJoin(args, ctx) {
    const inviteCode = strField(args, 'inviteCode', { min: 4, max: 40, minMsg: 'دخل رمز الدعوة' });
    const account = await requireAccount(args, ctx);
    await redeemInvite(account, inviteCode);
    return { ok: true };
  },

  async officeRemoveMember(args, ctx) {
    const memberId = idField(args, 'memberId');
    const { account, office } = await requireOfficeOwner(args, ctx);
    if (memberId === account.id) fail('ما تقدرش تحيد راسك من مكتبك');
    const membership = await store.membershipOf(memberId);
    if (!membership || membership.owner_id !== account.id) fail('هاد العضو ما كاينش في فريق مكتبك',403);
    const member = await store.byId(memberId);
    if (member && isAdminAccount(member)) fail('ما تقدرش تحيد حساب المدير',403);
    await store.removeOfficeMember(account.id, memberId);
    // الجلسات ديالو كتسد نيشان: التوكن اللي عندو ما يبقاش خدام.
    await store.deleteAccountSessions(memberId);
    for (const sub of await store.listPushSubscriptions(memberId)) {
      await store.deletePushSubscription(sub.endpoint, memberId);
    }
    const ws = await loadWs(account.id);
    audit(ws, account, office, 'حيد عضو من الفريق وسد جلساتو', 'عضو', memberId,
      member ? member.name : '');
    await store.saveWorkspace(account.id, ws);
    return { ok: true };
  },

  // إسناد ملف لعضو (مول المكتب وحدو): الكاتب/المساعد كيشوف غير المسند ليه.
  async assignCase(args, ctx) {
    const caseId = idField(args, 'caseId');
    const assignedToId = idField(args, 'assignedToId', { nullable: true });
    const { account, office, ownerId } = await requireOfficeOwner(args, ctx);
    if (assignedToId && !office.members.some((m) => m.id === assignedToId)) {
      fail('هاد العضو ما كاينش في فريق المكتب');
    }
    return mutateWs(ownerId, (ws) => {
      const c = ownCase(ws, caseId);
      c.assignedToId = assignedToId;
      audit(ws, account, office, 'أسند الملف', 'ملف', caseId,
        assignedToId ? (office.members.find((m) => m.id === assignedToId)?.name || '') : 'بلا إسناد');
      return { ok: true, assignedToId };
    });
  },

  // سجل التدقيق الثابت: مول المكتب وحدو، الكاتب 403.
  async auditList(args, ctx) {
    const { ownerId } = await requireOfficeOwner(args, ctx);
    const ws = await loadWs(ownerId);
    return { audit: await mergedAudit(ownerId, ws) };
  },

  async officeSetMemberRole(args, ctx) {
    const memberId = idField(args, 'memberId');
    const teamRole = teamRoleField(args);
    const { account, office } = await requireOfficeOwner(args, ctx);
    const membership = await store.membershipOf(memberId);
    if (!membership || membership.owner_id !== account.id) fail('هاد العضو ما كاينش في فريق مكتبك',403);
    const member = await store.byId(memberId);
    if (member && isAdminAccount(member)) fail('ما تقدرش تبدل صفة المدير',403);
    await store.setOfficeMemberRole(account.id, memberId, teamRole);
    const ws=await loadWs(account.id); audit(ws,account,office,'بدل صفة عضو','عضو',memberId,teamRole); await store.saveWorkspace(account.id,ws);
    return { ok: true };
  },

  async officeLeave(args, ctx) {
    const account = await requireAccount(args, ctx);
    const membership = await store.membershipOf(account.id);
    if (!membership) fail('انت ماشي عضو في فريق حتى مكتب آخر');
    await store.removeOfficeMember(membership.owner_id, account.id);
    return { ok: true };
  },

  async login(args, ctx) {
    const username = strField(args, 'username', { min: 1, max: 30, minMsg: 'دخل اسم الدخول' });
    const password = args.password;
    if (typeof password !== 'string' || password.length < 1) fail('دخل كلمة السر');
    if (password.length > 64) fail('كلمة السر طويلة بزاف');
    const account = await store.byUsername(username);
    if (!account) fail('اسم الدخول ولا كلمة السر غالطين', 401);
    const lockedUntil = toMs(account.locked_until);
    if (lockedUntil && lockedUntil > Date.now()) fail('محاولات كثيرة غالطة، تسنى شوية وعاود');
    // كلمة مؤقتة من المدير: 15 دقيقة، مرة وحدة، ومن بعد تبديل إجباري.
    if (account.temp_password_hash && checkPass(password, account.temp_password_hash)) {
      if (account.status === 'pending') {
        fail('حسابك باقي كيتسنى موافقة المدير، ملي يوافق غادي تقدر تدخل');
      }
      if (account.status === 'disabled') fail('هاد الحساب موقف، هضر مع المدير');
      if (account.totp_enabled && !checkTotp(account.totp_secret, args.totp)) {
        await store.recordTotpFailure(account.id);
        fail('خاص كود التيليفون: دخل الكود ديال 6 أرقام من تطبيق المصادقة', 401);
      }
      if (!toMs(account.temp_expires_at) || toMs(account.temp_expires_at) < Date.now()) {
        await store.updateAccount(account.id, {
          temp_password_hash: null, temp_expires_at: null,
        });
        fail('سالات مدة كلمة السر المؤقتة (15 دقيقة)، طلب وحدة جديدة من الإدارة', 401);
      }
      // كتستهلك نيشان: نفس المؤقتة ما تعاودش تخدم.
      await store.updateAccount(account.id, {
        temp_password_hash: null, temp_expires_at: null,
        failed_attempts: 0, locked_until: null, last_login_at: Date.now(),
      });
      const tempToken = await store.createSession(account.id);
      ctx.setCookie(tempToken);
      return { token: tempToken, mustChangePassword: true };
    }
    if (!checkPass(password, account.password_hash)) {
      await store.recordLoginFailure(account.id);
      fail('اسم الدخول ولا كلمة السر غالطين', 401);
    }
    if (account.status === 'pending') {
      fail('حسابك باقي كيتسنى موافقة المدير، ملي يوافق غادي تقدر تدخل');
    }
    if (account.status === 'disabled') fail('هاد الحساب موقف، هضر مع المدير');
    if (account.totp_enabled && !checkTotp(account.totp_secret, args.totp)) {
      await store.recordTotpFailure(account.id);
      fail('خاص كود التيليفون: دخل الكود ديال 6 أرقام من تطبيق المصادقة', 401);
    }
    await store.updateAccount(account.id, {
      failed_attempts: 0, totp_failed_attempts: 0, locked_until: null, last_login_at: Date.now(),
    });
    const token = await store.createSession(account.id);
    ctx.setCookie(token);
    return { token };
  },

  async logout(args, ctx) {
    await store.deleteSession(tokenOf(args, ctx));
    ctx.clearCookie();
    return { ok: true };
  },


  /* ---------- الأتعاب (مول المكتب وحدو + PIN) ----------
     الكاتب/الفريق ما كيشوفو حتى المبالغ: getAll ما كيرجعهاش، وكل
     action هنا كتطلب مول المكتب + PIN صحيح في كل مرة (بلا token فتح).
     5 محاولات غالطة = قفل 5 دقائق. */
  async feesUnlock(args, ctx) {
    const { ownerId } = await requireFeesOwner(args, ctx);
    const pin = typeof args.pin === 'string' ? args.pin : '';
    const ws = await verifyFeesPin(ownerId, pin);
    return { enabled: !!ws.fees.enabled, entries: ws.fees.entries, expenses: ws.fees.expenses || [], clientFunds: ws.fees.clientFunds || [] };
  },

  async feesSetup(args, ctx) {
    // أول تفعيل: PIN جديد. تبديل PIN: خاص القديم.
    const { ownerId } = await requireFeesOwner(args, ctx);
    const pin = typeof args.pin === 'string' ? args.pin : '';
    if (!/^\d{4,8}$/.test(pin)) fail('رمز الأتعاب خاصو يكون من 4 حتى 8 ديال الأرقام');
    const existing = await loadWs(ownerId);
    if (existing.fees.pinHash) await verifyFeesPin(ownerId, typeof args.oldPin==='string'?args.oldPin:'');
    return mutateWs(ownerId, (ws) => {
      if (ws.fees.pinHash) {
        const oldPin = typeof args.oldPin === 'string' ? args.oldPin : '';
        if (!checkPass(oldPin, ws.fees.pinHash)) fail('الرمز القديم غالط', 401);
      }
      ws.fees.pinHash = hashPass(pin);
      ws.fees.enabled = true;
      ws.fees.failed = 0; ws.fees.lockedUntil = null;
      return { ok: true, enabled: true };
    });
  },

  async feesSetEnabled(args, ctx) {
    const enabled = boolField(args, 'enabled');
    const { ownerId } = await requireFeesOwner(args, ctx);
    const pin = typeof args.pin === 'string' ? args.pin : '';
    await verifyFeesPin(ownerId, pin);
    return mutateWs(ownerId, (ws) => {
      if (!ws.fees.pinHash) fail('فعل الأتعاب أولا برمز خاص بيها');
      ws.fees.enabled = enabled;
      return { ok: true, enabled };
    });
  },

  async feesSaveEntry(args, ctx) {
    const caseId = idField(args, 'caseId');
    const agreedRaw = typeof args.agreed === 'string' ? Number(args.agreed.replace(',', '.')) : args.agreed;
    if (typeof agreedRaw !== 'number' || !Number.isFinite(agreedRaw) || agreedRaw < 0 || agreedRaw > 1e9) {
      fail('دخل مبلغ الأتعاب المتفق عليها صحيح');
    }
    const agreed = Math.round(agreedRaw * 100) / 100;
    const { ownerId } = await requireFeesOwner(args, ctx);
    const pin = typeof args.pin === 'string' ? args.pin : '';
    await verifyFeesPin(ownerId, pin, { requireEnabled: true });
    return mutateWs(ownerId, (ws) => {
      if (!ws.fees.enabled) fail('الأتعاب ما مفعّلاش');
      ownCase(ws, caseId);
      let entry = ws.fees.entries.find((e) => e.caseId === caseId);
      if (!entry) {
        entry = { id: ws.nextIds.fees++, caseId, agreed, payments: [] };
        ws.fees.entries.push(entry);
      } else entry.agreed = agreed;
      return { ok: true, entries: ws.fees.entries, expenses: ws.fees.expenses || [], clientFunds: ws.fees.clientFunds || [] };
    });
  },

  async feesAddPayment(args, ctx) {
    const caseId = idField(args, 'caseId');
    const date = dateField(args, 'date');
    const amountRaw = typeof args.amount === 'string' ? Number(args.amount.replace(',', '.')) : args.amount;
    if (typeof amountRaw !== 'number' || !Number.isFinite(amountRaw) || amountRaw <= 0 || amountRaw > 1e9) {
      fail('دخل مبلغ الدفعة صحيح');
    }
    const method = enumField(args, 'method', ['cash', 'bank'], 'cash', 'خاص تختار كاش ولا بنك');
    const note = strField(args, 'note', { max: 200, def: '' });
    const { ownerId } = await requireFeesOwner(args, ctx);
    const pin = typeof args.pin === 'string' ? args.pin : '';
    await verifyFeesPin(ownerId, pin, { requireEnabled: true });
    return mutateWs(ownerId, (ws) => {
      if (!ws.fees.enabled) fail('الأتعاب ما مفعّلاش');
      ownCase(ws, caseId);
      let entry = ws.fees.entries.find((e) => e.caseId === caseId);
      if (!entry) {
        entry = { id: ws.nextIds.fees++, caseId, agreed: 0, payments: [] };
        ws.fees.entries.push(entry);
      }
      entry.payments.push({
        id: ws.nextIds.feePayments++, date,
        amount: Math.round(amountRaw * 100) / 100, method, note,
      });
      entry.payments.sort((a, b) => (a.date < b.date ? -1 : 1));
      return { ok: true, entries: ws.fees.entries, expenses: ws.fees.expenses || [], clientFunds: ws.fees.clientFunds || [] };
    });
  },

  async feesDeletePayment(args, ctx) {
    const entryId = idField(args, 'entryId');
    const paymentId = idField(args, 'paymentId');
    const { ownerId } = await requireFeesOwner(args, ctx);
    const pin = typeof args.pin === 'string' ? args.pin : '';
    await verifyFeesPin(ownerId, pin, { requireEnabled: true });
    return mutateWs(ownerId, (ws) => {
      if (!ws.fees.enabled) fail('الأتعاب ما مفعّلاش');
      const entry = ws.fees.entries.find((e) => e.id === entryId);
      if (!entry) fail('هاد الأتعاب ما كايناش');
      entry.payments = entry.payments.filter((pay) => pay.id !== paymentId);
      return { ok: true, entries: ws.fees.entries, expenses: ws.fees.expenses || [], clientFunds: ws.fees.clientFunds || [] };
    });
  },

  async feesDeleteEntry(args, ctx) {
    const entryId = idField(args, 'entryId');
    const { ownerId } = await requireFeesOwner(args, ctx);
    const pin = typeof args.pin === 'string' ? args.pin : '';
    await verifyFeesPin(ownerId, pin, { requireEnabled: true });
    return mutateWs(ownerId, (ws) => {
      if (!ws.fees.enabled) fail('الأتعاب ما مفعّلاش');
      ws.fees.entries = ws.fees.entries.filter((e) => e.id !== entryId);
      return { ok: true, entries: ws.fees.entries, expenses: ws.fees.expenses || [], clientFunds: ws.fees.clientFunds || [] };
    });
  },

  async changeMyPassword(args, ctx) {
    const currentPassword = typeof args.currentPassword === 'string' ? args.currentPassword : '';
    if (currentPassword.length > 64) fail('كلمة السر طويلة بزاف');
    const newPassword = passwordField(args, 'newPassword');
    const token = tokenOf(args, ctx);
    const account = await store.sessionAccount(token);
    if (!account) fail('خاص تسجل الدخول بحسابك أولا');
    // اللي دخل بالمؤقتة ما عندوش القديمة (تحرقات ملي تصايبات المؤقتة):
    // الجلسة ديالو بوحدها كافية باش يبدل، وكلشي آخر مسدود عليه حتى يبدل.
    if (!account.must_change_password &&
        !checkPass(currentPassword, account.password_hash)) {
      fail('كلمة السر الحالية غالطة');
    }
    await store.updateAccount(account.id, {
      password_hash: hashPass(newPassword), failed_attempts: 0, locked_until: null,
      must_change_password: false, temp_password_hash: null, temp_expires_at: null,
      password_notice_at: null, password_notice_by: null,
    });
    await store.deleteAccountSessions(account.id, token); // الأجهزة الأخرى كتخرج
    return { ok: true };
  },

  async adminCreateAccount(args, ctx) {
    const name = strField(args, 'name', { min: 1, max: 80, minMsg: 'خاص الاسم والاسم العائلي' });
    const username = usernameField(args);
    const password = passwordField(args);
    const profession = professionField(args);
    const role = enumField(args, 'role', ['admin', 'member'], 'member');
    const claimLegacy = boolField(args, 'claimLegacy', false);
    const makePrimary = boolField(args, 'makePrimary', false);
    await requireAdmin(args, ctx);
    const account = await createAccount({
      name, username, password, profession, role, status: 'active',
      makePrimary: claimLegacy || makePrimary,
    });
    return { id: account.id };
  },

  async adminSetAccountStatus(args, ctx) {
    const accountId = idField(args, 'accountId');
    const status = enumField(args, 'status', ['active', 'disabled'], undefined);
    const me = await requireAdmin(args, ctx);
    const target = await getAccountOrFail(accountId);
    if (me.id === target.id && status === 'disabled') fail('ما تقدرش توقف حسابك انت');
    const fields = { status };
    if (status === 'active' && !toMs(target.approved_at)) fields.approved_at = Date.now();
    await store.updateAccount(target.id, fields);
    if (status === 'disabled') await store.deleteAccountSessions(target.id);
    return { ok: true };
  },

  /* استرجاع كلمة السر: المدير كيصايب كلمة مؤقتة (15 دقيقة، مرة وحدة)
     غير من بعد ما يكتب اسم الحساب بالضبط ويعلم «تحققت من الهوية».
     كلمة السر الأصلية عمرها ما كتتشاف ولا كتتخزن (غير الهاش).
     القديمة كتحرق، الجلسات كتسد، والدخول بالمؤقتة كيفرض التبديل. */
  async adminResetPassword(args, ctx) {
    const accountId = idField(args, 'accountId');
    const admin = await requireAdmin(args, ctx);
    const target = await getAccountOrFail(accountId);
    if (target.id === admin.id) fail('ما تقدرش تصايب كلمة مؤقتة لحسابك انت');
    if (target.status !== 'active') fail('هاد الحساب ماشي مفعل، فعلو أولا');
    if (args.identityVerified !== true) {
      fail('خاص تعلم «تحققت من هوية صاحب الحساب» قبل ما تصايب كلمة مؤقتة');
    }
    if (typeof args.confirmName !== 'string' || args.confirmName.trim() !== target.name) {
      fail('كتب اسم الحساب بالضبط كيف ما هو باش تأكد الاسترجاع');
    }
    const part = () => crypto.randomBytes(2).toString('hex').toUpperCase();
    const tempPassword = `Tmp-${part()}-${part()}-${part()}-${crypto.randomInt(10,99)}`;
    const expiresAt = Date.now() + 15 * 60 * 1000;
    await store.updateAccount(target.id, {
      // القديمة كتحرق: حتى واحد ما يدخل بيها من دابا.
      password_hash: hashPass(crypto.randomBytes(32).toString('hex')),
      temp_password_hash: hashPass(tempPassword),
      temp_expires_at: expiresAt,
      must_change_password: true,
      password_notice_at: Date.now(),
      password_notice_by: admin.name,
      failed_attempts: 0, locked_until: null,
    });
    await store.deleteAccountSessions(target.id);
    // الحدث في سجل التدقيق الثابت ديال مكتب صاحب الحساب.
    const targetOffice = await officeOf(target);
    const ws = await loadWs(targetOffice.ownerId);
    audit(ws, admin, { ownerId: targetOffice.ownerId, myRole: 'admin' },
      'صايب كلمة سر مؤقتة للاسترجاع', 'حساب', target.id,
      `${target.name} (${target.username}) — كتسالي في 15 دقيقة`);
    await store.saveWorkspace(targetOffice.ownerId, ws);
    // المؤقتة كتبان مرة وحدة للمدير باش يوصلها لصاحبها.
    return { ok: true, tempPassword, expiresAt };
  },

  async adminDeleteAccount(args, ctx) {
    const accountId = idField(args, 'accountId');
    const me = await requireAdmin(args, ctx);
    const target = await getAccountOrFail(accountId);
    if (me.id === target.id) fail('ما تقدرش تحيد حسابك انت');
    await store.deleteAccount(target.id);
    return { ok: true };
  },

  async adminClaimLegacy(args, ctx) {
    const accountId = idField(args, 'accountId');
    await requireAdmin(args, ctx);
    const target = await getAccountOrFail(accountId);
    if (target.status !== 'active') fail('خاص الحساب يكون مفعل أولا');
    await store.setPrimary(target.id); // ما كاينة خدمة قديمة بلا حساب هنا
    return { ok: true };
  },

  async adminSetPrimary(args, ctx) {
    const accountId = idField(args, 'accountId');
    await requireAdmin(args, ctx);
    const target = await getAccountOrFail(accountId);
    await store.setPrimary(target.id);
    return { ok: true };
  },

  async adminSetPaidUntil(args, ctx) {
    const accountId = idField(args, 'accountId');
    let paidUntil = args.paidUntil;
    if (typeof paidUntil === 'string' && /^\d+$/.test(paidUntil)) paidUntil = Number(paidUntil);
    if (paidUntil !== null && !(typeof paidUntil === 'number' && Number.isFinite(paidUntil) && paidUntil > 0)) {
      fail('خاص تاريخ الخلاص يكون صحيح');
    }
    await requireAdmin(args, ctx);
    const target = await getAccountOrFail(accountId);
    await store.updateAccount(target.id, { paid_until: paidUntil });
    return { ok: true };
  },

  async saveClient(args, ctx) {
    const id = idField(args, 'id', { nullable: true });
    const values = {
      name: strField(args, 'name', { max: 120, def: '' }),
      firstName: strField(args, 'firstName', { max: 60, def: '' }),
      lastName: strField(args, 'lastName', { max: 60, def: '' }),
      phone: strField(args, 'phone', { max: 30, def: '' }),
      cin: strField(args, 'cin', { max: 30, def: '' }),
      address: strField(args, 'address', { max: 200, def: '' }),
      notes: strField(args, 'notes', { max: 1000, def: '' }),
      clientType: enumField(args, 'clientType', ['person', 'company'], 'person', 'نوع الموكّل ما صحيح'),
      ice: strField(args, 'ice', { max: 30, def: '' }),
      email: strField(args, 'email', { max: 120, def: '' }),
    };
    const { account, office, ownerId } = await requireOffice(args, ctx);
    const composed = [values.firstName, values.lastName].filter(Boolean).join(' ').trim();
    values.name = composed || values.name;
    if (!values.name) fail('خاص اسم الموكّل');
    const idemKey = idempotencyKey(args,'saveClient',account.id);
    const conflictConfirmed = boolField(args,'conflictConfirmed',false);
    return mutateWs(ownerId, (ws) => {
      const prior=idempotentResult(ws,idemKey); if(prior) return prior;
      requireConflictConfirm(ws,values,id,conflictConfirmed);
      if (id) { guardClient(ws, office, account, id);
        Object.assign(ownClient(ws, id), values);
        audit(ws, account, office, 'بدل', 'موكّل', id, values.name); return { id }; }
      const newId = ws.nextIds.clients++;
      ws.clients.push({ id: newId, ...values, createdById: account.id });
      audit(ws, account, office, 'زاد', 'موكّل', newId, values.name);
      return rememberIdempotent(ws,idemKey,{ id: newId });
    });
  },

  async deleteClient(args, ctx) {
    const id = idField(args, 'id');
    const { account, office, ownerId } = await requireOfficeOwner(args, ctx);
    let caseIds = [];
    const result = await mutateWs(ownerId, (ws) => {
      caseIds = ws.cases.filter((c) => c.clientId === id).map((c) => c.id);
      audit(ws, account, office, 'مسح', 'موكّل', id, ownClient(ws, id).name);
      deleteClientFromWs(ws, id);
      return { ok: true };
    });
    await store.deleteCaseShares(ownerId, caseIds);
    return result;
  },

  async saveCase(args, ctx) {
    const id = idField(args, 'id', { nullable: true });
    const values = {
      clientId: idField(args, 'clientId'),
      subject: strField(args, 'subject', { min: 1, max: 200, minMsg: 'خاص موضوع القضية' }),
      caseNumber: strField(args, 'caseNumber', { max: 60, def: '' }),
      caseSeq: strField(args, 'caseSeq', { max: 20, def: '' }),
      caseCode: strField(args, 'caseCode', { max: 20, def: '' }),
      caseYear: strField(args, 'caseYear', { max: 4, def: '' }),
      court: strField(args, 'court', { max: 120, def: '' }),
      opponent: strField(args, 'opponent', { max: 120, def: '' }),
      opponentLawyer: strField(args, 'opponentLawyer', { max: 120, def: '' }),
      officeNumber: strField(args, 'officeNumber', { max: 40, def: '' }),
      chamber: strField(args, 'chamber', { max: 80, def: '' }),
      judge: strField(args, 'judge', { max: 120, def: '' }),
      stage: enumField(args, 'stage', ['ابتدائي', 'استئناف', 'نقض', 'تنفيذ'], 'ابتدائي', 'مرحلة الملف ما صحيحة'),
      caseType: strField(args, 'caseType', { max: 40, def: 'مدني' }),
      status: enumField(args, 'status', ['open', 'judged', 'closed'], 'open', 'حالة الملف ما صحيحة'),
      notes: strField(args, 'notes', { max: 2000, def: '' }),
    };
    for (const k of ['caseSeq', 'caseCode']) {
      if (values[k] && !/^\d+$/.test(values[k])) fail('رقم الملف ورمزه خاصهم يكونو أرقام');
    }
    if (values.caseYear && !/^\d{4}$/.test(values.caseYear)) fail('سنة الملف خاصها تكون 4 أرقام');
    const parsed = parseCaseNumberParts(values.caseNumber);
    values.caseSeq = values.caseSeq || parsed.caseSeq;
    values.caseCode = values.caseCode || parsed.caseCode;
    values.caseYear = values.caseYear || parsed.caseYear;
    values.caseNumber = composeCaseNumber(values.caseSeq, values.caseCode, values.caseYear, values.caseNumber);
    const { account, office, ownerId } = await requireOffice(args, ctx);
    const deadlineArg = args.deadlineDate === undefined && args.deadlineTime === undefined
      ? undefined : {
        date: strField(args, 'deadlineDate', { max: 10, def: '' }),
        time: timeField(args, 'deadlineTime'),
      };
    if (deadlineArg) {
      if (!!deadlineArg.date !== !!deadlineArg.time) {
        fail('أجل الملف خاصو التاريخ والساعة بجوج، ولا خليه خاوي بجوج');
      }
      if (deadlineArg.date && !validCalendarDate(deadlineArg.date)) fail('خاص تاريخ أجل الملف يكون صحيح');
      if (deadlineArg.date) requirePastConfirm(deadlineArg.date, deadlineArg.time,
        boolField(args, 'confirmedPast', false), 'أجل الملف');
    }
    const deadlineReason = strField(args, 'deadlineChangeReason', { max: 500, def: '' });
    const assignedArg = args.assignedToId === undefined
      ? undefined : idField(args, 'assignedToId', { nullable: true });
    if (assignedArg && !office.members.some((m) => m.id === assignedArg)) {
      fail('هاد العضو ما كاينش في فريق المكتب');
    }
    const idemKey = idempotencyKey(args,'saveCase',account.id);
    const conflictConfirmed = boolField(args,'conflictConfirmed',false);
    return mutateWs(ownerId, (ws) => {
      const prior=idempotentResult(ws,idemKey); if(prior) return prior;
      ownClient(ws, values.clientId);
      if (!id && isRestricted(office)) guardClient(ws,office,account,values.clientId);
      if (values.opponent && !conflictConfirmed && ws.clients.some((c)=>c.id!==values.clientId && normName(c.name)===normName(values.opponent))) {
        fail('تنبيه تضارب المصالح: الخصم موكّل قديم عندك. قلب أولا، وإلا متأكد علم تأكيد التضارب وعاود الحفظ',409);
      }
      if (id) {
        guardCase(ws, office, account, id);
        const row = ownCase(ws, id);
        if (deadlineArg && (row.deadlineDate || '') !== deadlineArg.date ||
            deadlineArg && (row.deadlineTime || '') !== deadlineArg.time) {
          if ((row.deadlineDate || row.deadlineTime) && !deadlineReason) {
            fail('تبديل ولا تحييد أجل الملف خاصو سبب يتسجل في سجل التغييرات');
          }
          row.deadlineDate = deadlineArg.date;
          row.deadlineTime = deadlineArg.time;
          row.deadlineHandledAt = null; row.deadlineHandledById = null;
          audit(ws, account, office, 'بدل أجل الملف', 'ملف', id,
            `علاش: ${deadlineReason || 'أجل جديد'}`);
        }
        Object.assign(row, values);
        // الإسناد قرار مول المكتب وحدو؛ الكاتب ما يعاودش يسند راسو ولا غيرو.
        if (office.isOwner && assignedArg !== undefined) row.assignedToId = assignedArg;
        audit(ws, account, office, 'بدل', 'ملف', id, values.subject); return { id };
      }
      const newId = ws.nextIds.cases++;
      ws.cases.push({ id: newId, ...values, updates: [], shareToken: '', archived: false, archivedAt: null,
        deadlineDate: deadlineArg ? deadlineArg.date : '',
        deadlineTime: deadlineArg ? deadlineArg.time : '',
        deadlineHandledAt: null, deadlineHandledById: null,
        // الكاتب ملي يصايب ملف كيتسند ليه نيشان باش يقدر يخدم عليه.
        assignedToId: isRestricted(office) ? account.id
          : office.isOwner && assignedArg !== undefined ? assignedArg : null });
      audit(ws, account, office, 'زاد', 'ملف', newId, values.subject);
      return rememberIdempotent(ws,idemKey,{ id: newId });
    });
  },

  async deleteCase(args, ctx) {
    const id = idField(args, 'id');
    const { account, office, ownerId } = await requireOfficeOwner(args, ctx);
    const result = await mutateWs(ownerId, (ws) => {
      audit(ws, account, office, 'مسح', 'ملف', id, ownCase(ws, id).subject);
      deleteCaseFromWs(ws, id); return { ok: true }; });
    await store.deleteCaseShares(ownerId, [id]);
    return result;
  },

  // «انتهاء الملف» / «رجعو للنشيطة»: أرشفة على مستوى الملف
  // بضغطة وحدة، بلا حذف أي بيانات/وثائق/أتعاب. الموكّل يبقى ظاهر
  // بملفاتو النشيطة الأخرى.
  async setCaseArchived(args, ctx) {
    const id = idField(args, 'id');
    const archived = boolField(args, 'archived');
    const { account, office, ownerId } = await requireOffice(args, ctx);
    return mutateWs(ownerId, (ws) => {
      guardCase(ws, office, account, id);
      const c = ownCase(ws, id);
      audit(ws, account, office, archived ? 'سد الملف (انتهاء)' : 'رجع الملف للنشيطة', 'ملف', id, c.subject);
      c.archived = archived;
      c.archivedAt = archived ? Date.now() : null;
      return { ok: true, archived };
    });
  },

  // سجل «جديد الملف»: آخر إجراء من mahakim.ma + الجلسة الجاية.
  async addCaseUpdate(args, ctx) {
    const caseId = idField(args, 'caseId');
    const action = strField(args, 'action', { min: 1, max: 500, minMsg: 'كتب آخر إجراء وصل ليه الملف' });
    const nextSessionDate = strField(args, 'nextSessionDate', { max: 10, def: '' });
    if (nextSessionDate && !validCalendarDate(nextSessionDate)) fail('خاص تاريخ الجلسة الجاية يكون صحيح');
    const note = strField(args, 'note', { max: 1000, def: '' });
    const { account, office, ownerId } = await requireOffice(args, ctx);
    return mutateWs(ownerId, (ws) => {
      guardCase(ws, office, account, caseId);
      const c = ownCase(ws, caseId);
      if (!Array.isArray(c.updates)) c.updates = [];
      const id = ws.nextIds.caseUpdates++;
      c.updates.unshift({ id, action, nextSessionDate, note, createdAt: Date.now() });
      return { id };
    });
  },

  async deleteCaseUpdate(args, ctx) {
    const caseId = idField(args, 'caseId');
    const id = idField(args, 'id');
    const { account, office, ownerId } = await requireOffice(args, ctx);
    return mutateWs(ownerId, (ws) => {
      guardCase(ws, office, account, caseId);
      const c = ownCase(ws, caseId);
      c.updates = (c.updates || []).filter((u) => u.id !== id);
      return { ok: true };
    });
  },

  // رابط خاص بالموكّل: إنشاء/تجديد (token جديد) ولا إلغاء.
  async setCaseShare(args, ctx) {
    const caseId = idField(args, 'caseId');
    const mode = enumField(args, 'mode', ['create', 'revoke'], 'create');
    const { account, office, ownerId } = await requireOfficeOwner(args, ctx);
    if (mode === 'revoke') {
      await mutateWs(ownerId, (ws) => {
        const c=ownCase(ws, caseId); c.shareToken=''; c.shareExpiresAt=null;
        audit(ws, account, office, 'لغى رابط الموكّل', 'ملف', caseId, '');
        return { ok: true };
      });
      await store.deleteCaseShares(ownerId, [caseId]);
      return { ok: true, token: '' };
    }
    const token = crypto.randomBytes(32).toString('base64url');
    const expiresAt = Date.now()+SHARE_LINK_MS;
    await mutateWs(ownerId, (ws) => {
      const c=ownCase(ws, caseId); c.shareToken=token; c.shareExpiresAt=expiresAt;
      audit(ws, account, office, 'صايب رابط الموكّل', 'ملف', caseId, 'صالح 30 يوم');
      return { ok: true };
    });
    await store.setCaseShare(sha(token), ownerId, caseId, expiresAt);
    return { ok: true, token, expiresAt };
  },

  async saveSession(args, ctx) {
    const id = idField(args, 'id', { nullable: true });
    const values = {
      caseId: idField(args, 'caseId'),
      date: dateField(args),
      time: timeField(args),
      courtroom: strField(args, 'courtroom', { max: 60, def: '' }),
      result: strField(args, 'result', { max: 1000, def: '' }),
      done: boolField(args, 'done', false),
      postponeReason: strField(args, 'postponeReason', { max: 500, def: '' }),
    };
    const { account, office, ownerId } = await requireOffice(args, ctx);
    const changeReason = strField(args, 'changeReason', { max: 500, def: '' });
    const confirmedPast = boolField(args, 'confirmedPast', false);
    return mutateWs(ownerId, (ws) => {
      guardCase(ws, office, account, values.caseId);
      const old = id ? own(ws.sessions, id, 'هاد الجلسة ما كايناش في حسابك') : null;
      if (old) guardCase(ws, office, account, old.caseId);
      ownCase(ws, values.caseId);
      const dateTimeChanged = !old || old.date !== values.date || (old.time || '') !== values.time;
      if (!values.time && dateTimeChanged) fail('الجلسة خاصها ساعة واضحة مع التاريخ');
      if (old && dateTimeChanged && !changeReason) {
        fail('تبديل تاريخ ولا ساعة الجلسة خاصو سبب يتسجل في سجل التغييرات');
      }
      if (!values.done && dateTimeChanged) {
        requirePastConfirm(values.date, values.time, confirmedPast, 'تاريخ الجلسة');
      }
      audit(ws, account, office, id ? 'بدل' : 'زاد', 'جلسة', id,
        changeReason ? `${values.date} ${values.time} — علاش: ${changeReason}` : values.date);
      if (id) {
        Object.assign(old, values);
        if (dateTimeChanged) { old.handledAt = null; old.handledById = null; }
        return { id };
      }
      const newId = ws.nextIds.sessions++;
      ws.sessions.push({ id: newId, ...values, handledAt: null, handledById: null });
      return { id: newId };
    });
  },

  async deleteSession(args, ctx) {
    const id = idField(args, 'id');
    const reason = strField(args, 'reason', { max: 500, def: '' });
    if (!reason) fail('تحييد الجلسة (أجل) خاصو سبب يتسجل في سجل التغييرات');
    const { account, office, ownerId } = await requireOffice(args, ctx);
    return mutateWs(ownerId, (ws) => {
      const old = own(ws.sessions, id, 'هاد الجلسة ما كايناش في حسابك');
      guardCase(ws, office, account, old.caseId);
      audit(ws, account, office, 'مسح', 'جلسة', id,
        `${old.date} ${old.time || ''} — علاش: ${reason}`);
      ws.sessions = ws.sessions.filter((s) => s.id !== id);
      return { ok: true };
    });
  },

  async saveDocument(args, ctx) {
    const id = idField(args, 'id', { nullable: true });
    const values = {
      caseId: idField(args, 'caseId'),
      name: strField(args, 'name', { min: 1, max: 160, minMsg: 'خاص اسم الوثيقة' }),
      status: enumField(args, 'status', ['missing', 'received', 'filed'], 'missing', 'حالة الوثيقة ما صحيحة'),
      notes: strField(args, 'notes', { max: 500, def: '' }),
    };
    const { account, office, ownerId } = await requireOffice(args, ctx);
    return mutateWs(ownerId, (ws) => {
      guardCase(ws, office, account, values.caseId);
      if (id) guardCase(ws, office, account,
        own(ws.documents, id, 'هاد الوثيقة ما كايناش في حسابك').caseId);
      ownCase(ws, values.caseId);
      if (id) {
        Object.assign(own(ws.documents, id, 'هاد الوثيقة ما كايناش في حسابك'), values);
        return { id };
      }
      const newId = ws.nextIds.documents++;
      ws.documents.push({ id: newId, ...values });
      return { id: newId };
    });
  },

  async deleteDocument(args, ctx) {
    const id = idField(args, 'id');
    const { account, office, ownerId } = await requireOffice(args, ctx);
    return mutateWs(ownerId, (ws) => {
      guardCase(ws, office, account,
        own(ws.documents, id, 'هاد الوثيقة ما كايناش في حسابك').caseId);
      ws.documents = ws.documents.filter((d) => d.id !== id);
      return { ok: true };
    });
  },

  async saveTask(args, ctx) {
    const id = idField(args, 'id', { nullable: true });
    const values = {
      title: strField(args, 'title', { min: 1, max: 200, minMsg: 'خاص شنو غادي تدير' }),
      date: dateField(args),
      time: timeField(args),
      place: strField(args, 'place', { max: 120, def: '' }),
      caseId: idField(args, 'caseId', { nullable: true }),
      notes: strField(args, 'notes', { max: 1000, def: '' }),
      done: boolField(args, 'done', false),
      assigneeId: idField(args, 'assigneeId', { nullable: true }),
    };
    const { account, office, ownerId } = await requireOffice(args, ctx);
    const changeReason = strField(args, 'changeReason', { max: 500, def: '' });
    const confirmedPast = boolField(args, 'confirmedPast', false);
    if (values.assigneeId && !office.members.some((m) => m.id === values.assigneeId)) {
      fail('هاد العضو ما كاينش في فريق المكتب');
    }
    if (isRestricted(office)) values.assigneeId = account.id;
    return mutateWs(ownerId, (ws) => {
      if (values.caseId) { guardCase(ws, office, account, values.caseId); ownCase(ws, values.caseId); }
      if (id) {
        const task = own(ws.tasks, id, 'هاد المهمة ما كايناش في حسابك');
        if (task.caseId) guardCase(ws, office, account, task.caseId);
        if (!office.isOwner && task.assigneeId && task.assigneeId !== account.id &&
            task.createdById !== account.id) {
          fail('هاد المهمة مسندة لعضو آخر، غير مول المكتب ولا صاحبها يبدلها', 403);
        }
        if (isRestricted(office) && task.assigneeId !== account.id &&
            !(task.caseId && assignedCaseIds(ws, account.id).has(task.caseId))) {
          fail('هاد المهمة ماشي مسندة ليك', 403);
        }
        const dateTimeChanged = task.date !== values.date || (task.time || '') !== values.time;
        if (dateTimeChanged && !changeReason) {
          fail('تبديل أجل المهمة خاصو سبب يتسجل في سجل التغييرات');
        }
        if (!values.done && dateTimeChanged) {
          requirePastConfirm(values.date, values.time || '23:59', confirmedPast, 'أجل المهمة');
        }
        if (dateTimeChanged) {
          audit(ws, account, office, 'بدل أجل المهمة', 'مهمة', id,
            `${values.date} ${values.time} — علاش: ${changeReason}`);
          task.handledAt = null; task.handledById = null;
        }
        Object.assign(task, values);
        if (!values.done) { task.doneById = null; task.doneAt = null; task.doneNote = ''; }
        return { id };
      }
      if (!values.done) {
        requirePastConfirm(values.date, values.time || '23:59', confirmedPast, 'أجل المهمة');
      }
      const newId = ws.nextIds.tasks++;
      ws.tasks.push({ id: newId, ...values, handledAt: null, handledById: null, createdById: account.id,
        doneById: values.done ? account.id : null,
        doneAt: values.done ? Date.now() : null, doneNote: '' });
      return { id: newId };
    });
  },

  async toggleTask(args, ctx) {
    const id = idField(args, 'id');
    const done = boolField(args, 'done');
    const doneNote = strField(args, 'doneNote', { max: 1000, def: '' });
    const { account, office, ownerId } = await requireOffice(args, ctx);
    return mutateWs(ownerId, (ws) => {
      const task = own(ws.tasks, id, 'هاد المهمة ما كايناش في حسابك');
      if (task.caseId) guardCase(ws, office, account, task.caseId);
      if (!office.isOwner && task.assigneeId && task.assigneeId !== account.id) {
        fail('هاد المهمة مسندة لعضو آخر، هو اللي يعلمها سالات', 403);
      }
      if (isRestricted(office) && task.assigneeId !== account.id &&
          !(task.caseId && assignedCaseIds(ws, account.id).has(task.caseId))) {
        fail('هاد المهمة ماشي مسندة ليك', 403);
      }
      if (done && !office.isOwner &&
          casablancaToUtcMs(task.date, task.time || '23:59') < Date.now()) {
        fail('المهمة فات أجلها: غير مول المكتب (المحامي) يقدر يتعامل معاها ويسدها', 403);
      }
      task.done = done;
      task.doneById = done ? account.id : null;
      task.doneAt = done ? Date.now() : null;
      task.doneNote = done ? doneNote : '';
      return { ok: true };
    });
  },

  async deleteTask(args, ctx) {
    const id = idField(args, 'id');
    const reason = strField(args, 'reason', { max: 500, def: '' });
    if (!reason) fail('تحييد المهمة (أجل) خاصو سبب يتسجل في سجل التغييرات');
    const { account, office, ownerId } = await requireOffice(args, ctx);
    return mutateWs(ownerId, (ws) => {
      const task = own(ws.tasks, id, 'هاد المهمة ما كايناش في حسابك');
      if (task.caseId) guardCase(ws, office, account, task.caseId);
      if (!office.isOwner && task.createdById !== account.id) {
        fail('غير مول المكتب ولا اللي كتب المهمة يقدر يحيدها', 403);
      }
      audit(ws, account, office, 'مسح', 'مهمة', id,
        `${task.date} ${task.time || ''} — علاش: ${reason}`);
      ws.tasks = ws.tasks.filter((t) => t.id !== id);
      return { ok: true };
    });
  },

  async uploadClientFile(args, ctx) {
    const p = {
      clientId: idField(args, 'clientId', { nullable: true }),
      newClientFirstName: strField(args, 'newClientFirstName', { max: 60, def: '' }),
      newClientLastName: strField(args, 'newClientLastName', { max: 60, def: '' }),
      newClientPhone: strField(args, 'newClientPhone', { max: 30, def: '' }),
      newClientCin: strField(args, 'newClientCin', { max: 30, def: '' }),
      caseId: idField(args, 'caseId', { nullable: true }),
      newCaseSubject: strField(args, 'newCaseSubject', { max: 200, def: '' }),
      newCaseCourt: strField(args, 'newCaseCourt', { max: 120, def: '' }),
      title: strField(args, 'title', { max: 160, def: '' }),
      category: strField(args, 'category', { max: 60, def: 'صورة وثيقة' }),
      notes: strField(args, 'notes', { max: 1000, def: '' }),
      archiveYear: archiveYearField(args),
      fileName: strField(args, 'fileName', { max: 200, def: '' }),
      mimeType: strField(args, 'mimeType', { max: 80, def: '' }).toLowerCase(),
    };
    const dataBase64Raw = args.dataBase64;
    if (typeof dataBase64Raw !== 'string' || dataBase64Raw.length < 1) fail('الملف خاوي، عاود صيفطو');
    if (dataBase64Raw.length > 15_000_000) fail('الملف كبير بزاف، صغرو ولا قسمو على صفحات');
    const allowed = ['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'application/pdf'];
    if (!allowed.includes(p.mimeType)) fail('هاد النوع ما مدعومش: صيفط صورة (JPG/PNG) ولا PDF');
    const dataBase64 = dataBase64Raw.replace(/\s/g, '');
    if (!/^[A-Za-z0-9+/]+={0,2}$/.test(dataBase64)) fail('الملف ما وصلش مزيان، عاود صيفطو');
    const bytes = Buffer.from(dataBase64, 'base64');
    if (bytes.length === 0) fail('الملف خاوي، عاود صيفطو');
    if (bytes.length > MAX_FILE_BYTES) fail('الملف كبير بزاف، صغرو ولا قسمو على صفحات');
    const detected = detectUploadType(bytes);
    if (!detected || detected !== p.mimeType) fail('نوع الملف ما مطابقش المحتوى ديالو: صيفط صورة ولا PDF صحيح');

    const { account, office, ownerId } = await requireOffice(args, ctx);
    const idemKey=idempotencyKey(args,'uploadClientFile',account.id);
    const conflictConfirmed=boolField(args,'conflictConfirmed',false);
    return mutateWs(ownerId, (ws) => {
      const prior=idempotentResult(ws,idemKey); if(prior) return prior;
      const officeBytes=(ws.files||[]).reduce((sum,f)=>sum+(f.sizeBytes||0),0);
      if (officeBytes+bytes.length>MAX_OFFICE_FILE_BYTES) fail('وصلتي لحد تخزين الوثائق ديال المكتب (200MB)، صدّر نسخة ولا هضر مع الإدارة',413);
      if (p.caseId) guardCase(ws, office, account, p.caseId);
      else if (p.clientId) guardClient(ws, office, account, p.clientId);
      let clientId = p.clientId;
      if (clientId) {
        ownClient(ws, clientId);
      } else {
        const name = [p.newClientFirstName, p.newClientLastName].filter(Boolean).join(' ').trim();
        if (!name) fail('خاص تختار الموكّل ولا تكتب الاسم والاسم العائلي ديالو');
        requireConflictConfirm(ws,{name,cin:p.newClientCin,ice:''},null,conflictConfirmed);
        clientId = ws.nextIds.clients++;
        ws.clients.push({
          id: clientId, name, firstName: p.newClientFirstName, lastName: p.newClientLastName,
          phone: p.newClientPhone, cin: p.newClientCin, address: '', notes: '', clientType: 'person', ice: '', email: '', createdById: account.id,
        });
      }
      let caseId = p.caseId;
      if (caseId) {
        if (ownCase(ws, caseId).clientId !== clientId) fail('هاد القضية ما ديال هاد الموكّل');
      } else if (p.newCaseSubject) {
        caseId = ws.nextIds.cases++;
        ws.cases.push({
          id: caseId, clientId, subject: p.newCaseSubject, caseNumber: '',
          caseSeq: '', caseCode: '', caseYear: '', updates: [], shareToken: '',
          court: p.newCaseCourt, opponent: '', opponentLawyer: '', officeNumber: '', chamber: '', judge: '', stage: 'ابتدائي', caseType: 'مدني', status: 'open', notes: '', archived: false, archivedAt: null,
          assignedToId: isRestricted(office) ? account.id : null,
        });
      }
      const id = ws.nextIds.files++;
      ws.files.push({
        id, clientId, caseId,
        title: p.title || p.category || 'صورة وثيقة',
        category: p.category || 'صورة وثيقة',
        contentType: p.mimeType, fileName: p.fileName, sizeBytes: bytes.length,
        notes: p.notes, archiveYear: p.archiveYear,
        uploadedById: account.id, uploadedByName: account.name,
        dataBase64, createdAt: Date.now(),
      });
      return rememberIdempotent(ws,idemKey,{ id, clientId, caseId });
    });
  },

  async updateClientFile(args, ctx) {
    const id = idField(args, 'id');
    const values = {
      clientId: idField(args, 'clientId'),
      caseId: idField(args, 'caseId', { nullable: true }),
      title: strField(args, 'title', { min: 1, max: 160, minMsg: 'خاص عنوان الوثيقة' }),
      category: strField(args, 'category', { max: 60, def: 'صورة وثيقة' }) || 'صورة وثيقة',
      notes: strField(args, 'notes', { max: 1000, def: '' }),
      archiveYear: archiveYearField(args),
    };
    const { account, office, ownerId } = await requireOffice(args, ctx);
    return mutateWs(ownerId, (ws) => {
      const file = own(ws.files, id, 'هاد الوثيقة ما كايناش في حسابك');
      guardLinked(ws, office, account, file.caseId, file.clientId);
      guardLinked(ws, office, account, values.caseId, values.clientId);
      ownClient(ws, values.clientId);
      if (values.caseId && ownCase(ws, values.caseId).clientId !== values.clientId) {
        fail('هاد القضية ما ديال هاد الموكّل');
      }
      Object.assign(file, values);
      return { ok: true };
    });
  },

  async deleteClientFile(args, ctx) {
    const id = idField(args, 'id');
    // حذف وثائق الأرشيف غير لمول المكتب: العضو يقدر يزيد ويشوف ويعدل
    // التصنيف، ولكن الحذف النهائي قرار مول المكتب.
    const { ownerId } = await requireOfficeOwner(args, ctx);
    return mutateWs(ownerId, (ws) => {
      own(ws.files, id, 'هاد الوثيقة ما كايناش في حسابك');
      ws.files = ws.files.filter((f) => f.id !== id);
      return { ok: true };
    });
  },

  async saveFilledDocument(args, ctx) {
    const id = idField(args, 'id', { nullable: true });
    const values = {
      clientId: idField(args, 'clientId', { nullable: true }),
      caseId: idField(args, 'caseId', { nullable: true }),
      templateKey: strField(args, 'templateKey', { min: 1, max: 60, minMsg: 'خاص نوع الوثيقة' }),
      title: strField(args, 'title', { min: 1, max: 200, minMsg: 'خاص عنوان الوثيقة' }),
      fieldsJson: typeof args.fieldsJson === 'string' ? args.fieldsJson : '{}',
    };
    if (args.fieldsJson !== undefined && typeof args.fieldsJson !== 'string') {
      fail('بيانات الوثيقة ما صحيحةش، عاود عمرها');
    }
    if (values.fieldsJson.length > 60_000) fail('بيانات الوثيقة كبيرة بزاف');
    try {
      const parsed = JSON.parse(values.fieldsJson);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('bad');
    } catch { fail('بيانات الوثيقة ما صحيحةش، عاود عمرها'); }
    const { account, office, ownerId } = await requireOffice(args, ctx);
    const finalizedArg = args.finalized === undefined
      ? undefined : boolField(args, 'finalized');
    const idemKey=idempotencyKey(args,'saveFilledDocument',account.id);
    return mutateWs(ownerId, (ws) => {
      const prior=idempotentResult(ws,idemKey); if(prior) return prior;
      if (values.clientId) ownClient(ws, values.clientId);
      if (values.caseId) ownCase(ws, values.caseId);
      if (isRestricted(office) && !values.clientId && !values.caseId) fail('الوثيقة خاصها تتربط بموكّل ولا ملف مسند ليك',403);
      guardLinked(ws, office, account, values.caseId, values.clientId);
      if (id) {
        const doc = own(ws.savedDocuments, id, 'هاد الوثيقة ما كايناش في حسابك');
        guardLinked(ws, office, account, doc.caseId, doc.clientId);
        if (isRestricted(office) && doc.finalized) {
          fail('هاد الوثيقة واجدة ومسدودة من مول المكتب، ما تقدرش تبدلها', 403);
        }
        if (!office.isOwner && finalizedArg !== undefined &&
            finalizedArg !== !!doc.finalized) {
          fail('غير مول المكتب يقدر يسد الوثيقة «واجدة» ولا يحلها', 403);
        }
        Object.assign(doc, values, { updatedAt: Date.now() });
        if (office.isOwner && finalizedArg !== undefined) doc.finalized = finalizedArg;
        return { id };
      }
      if (!office.isOwner && finalizedArg) {
        fail('غير مول المكتب يقدر يسد الوثيقة «واجدة»', 403);
      }
      const newId = ws.nextIds.savedDocuments++;
      ws.savedDocuments.push({ id: newId, ...values, updatedAt: Date.now(),
        finalized: office.isOwner ? !!finalizedArg : false });
      return rememberIdempotent(ws,idemKey,{ id: newId });
    });
  },

  async deleteFilledDocument(args, ctx) {
    const id = idField(args, 'id');
    const { account, office, ownerId } = await requireOffice(args, ctx);
    return mutateWs(ownerId, (ws) => {
      const doc = own(ws.savedDocuments, id, 'هاد الوثيقة ما كايناش في حسابك');
      guardLinked(ws, office, account, doc.caseId, doc.clientId);
      if (isRestricted(office) && doc.finalized) {
        fail('هاد الوثيقة واجدة ومسدودة من مول المكتب، ما تقدرش تحيدها', 403);
      }
      audit(ws, account, office, 'مسح', 'وثيقة محفوظة', id, '');
      ws.savedDocuments = ws.savedDocuments.filter((d) => d.id !== id);
      return { ok: true };
    });
  },

  /* ---------- تضارب المصالح ---------- */
  async checkConflict(args, ctx) {
    const name = normName(strField(args, 'name', { max: 120, def: '' }));
    const cin = strField(args, 'cin', { max: 30, def: '' }).trim().toUpperCase();
    const ice = strField(args, 'ice', { max: 30, def: '' }).trim();
    const excludeClientId = idField(args, 'excludeClientId', { nullable: true });
    const { account, office, ownerId } = await requireOffice(args, ctx);
    const ws = await loadWs(ownerId);
    const scopeClients = isRestricted(office) ? assignedClientIds(ws, account.id) : null;
    const matches = [];
    for (const c of ws.clients) {
      if (scopeClients && !scopeClients.has(c.id)) continue;
      if (excludeClientId && c.id === excludeClientId) continue;
      const reasons = [];
      if (name && normName(c.name) === name) reasons.push('نفس الاسم');
      if (cin && String(c.cin || '').trim().toUpperCase() === cin) reasons.push('نفس البطاقة');
      if (ice && String(c.ice || '').trim() === ice) reasons.push('نفس ICE');
      if (reasons.length) matches.push({ clientId: c.id, name: c.name, reasons,
        cases: ws.cases.filter((x) => x.clientId === c.id).length });
    }
    return { matches };
  },

  /* ---------- الآجال: المحامي يدخل ويأكد، التطبيق ما يحسبش ---------- */
  async saveDeadline(args, ctx) {
    const id = idField(args, 'id', { nullable: true });
    const values = {
      caseId: idField(args, 'caseId'),
      kind: enumField(args, 'kind', ['استئناف', 'تعرض', 'نقض', 'تقادم', 'أخرى'], 'استئناف', 'نوع الأجل ما صحيح'),
      date: dateField(args),
      time: timeField(args),
      note: strField(args, 'note', { max: 500, def: '' }),
      confirmed: boolField(args, 'confirmed', false),
    };
    if (!values.time) fail('الأجل خاصو ساعة واضحة مع التاريخ');
    if (!values.confirmed) fail('خاص المحامي يأكد تاريخ الأجل بنفسو قبل ما يتسجل');
    const changeReason = strField(args, 'changeReason', { max: 500, def: '' });
    requirePastConfirm(values.date, values.time,
      boolField(args, 'confirmedPast', false), 'الأجل');
    const { account, office, ownerId } = await requireOffice(args, ctx);
    return mutateWs(ownerId, (ws) => {
      guardCase(ws, office, account, values.caseId);
      if (id) guardCase(ws, office, account,
        own(ws.deadlines, id, 'هاد الأجل ما كاينش').caseId);
      ownCase(ws, values.caseId);
      if (id) {
        const d = own(ws.deadlines, id, 'هاد الأجل ما كاينش');
        const dateTimeChanged = d.date !== values.date || (d.time || '23:59') !== values.time;
        if (dateTimeChanged && !changeReason) {
          fail('تبديل الأجل خاصو سبب يتسجل في سجل التغييرات');
        }
        Object.assign(d, values);
        if (dateTimeChanged) { d.handledAt = null; d.handledById = null; }
        audit(ws, account, office, 'بدل', 'أجل', id,
          `${values.kind} ${values.date} ${values.time}${changeReason ? ` — علاش: ${changeReason}` : ''}`);
        return { id };
      }
      const newId = ws.nextIds.deadlines++;
      ws.deadlines.push({ id: newId, ...values, done: false, doneAt: null, doneById: null,
        handledAt: null, handledById: null,
        createdById: account.id, createdAt: Date.now() });
      audit(ws, account, office, 'زاد', 'أجل', newId, `${values.kind} ${values.date} ${values.time}`);
      return { id: newId };
    });
  },
  async toggleDeadline(args, ctx) {
    const id = idField(args, 'id');
    const done = boolField(args, 'done');
    const { account, office, ownerId } = await requireOffice(args, ctx);
    return mutateWs(ownerId, (ws) => {
      const d = own(ws.deadlines, id, 'هاد الأجل ما كاينش');
      guardCase(ws, office, account, d.caseId);
      if (done && !office.isOwner &&
          casablancaToUtcMs(d.date, d.time || '23:59') < Date.now()) {
        fail('الأجل فات: غير مول المكتب (المحامي) يقدر يتعامل معاه ويسدو', 403);
      }
      d.done = done; d.doneAt = done ? Date.now() : null; d.doneById = done ? account.id : null;
      audit(ws, account, office, done ? 'علم الأجل تدار' : 'رجع الأجل', 'أجل', id, `${d.kind} ${d.date}`);
      return { ok: true };
    });
  },
  async deleteDeadline(args, ctx) {
    const id = idField(args, 'id');
    const reason = strField(args, 'reason', { max: 500, def: '' });
    if (!reason) fail('تحييد الأجل خاصو سبب يتسجل في سجل التغييرات');
    const { account, office, ownerId } = await requireOfficeOwner(args, ctx);
    return mutateWs(ownerId, (ws) => {
      const old = own(ws.deadlines, id, 'هاد الأجل ما كاينش');
      audit(ws, account, office, 'مسح', 'أجل', id,
        `${old.kind} ${old.date} ${old.time || ''} — علاش: ${reason}`);
      ws.deadlines = ws.deadlines.filter((d) => d.id !== id);
      return { ok: true };
    });
  },

  /* الفايت ما يتسدش إلا بيد مول المكتب: تعامل/سد + تسجيل في السجل. */
  async handleOverdue(args, ctx) {
    const kind = enumField(args, 'kind', ['case', 'session', 'deadline', 'task'], 'deadline');
    const sourceId = idField(args, 'sourceId');
    const mode = enumField(args, 'mode', ['acknowledge', 'close'], 'acknowledge');
    const note = strField(args, 'note', { max: 500, def: '' });
    const { account, office, ownerId } = await requireOfficeOwner(args, ctx);
    return mutateWs(ownerId, (ws) => {
      const now = Date.now();
      let entity = 'أجل';
      if (kind === 'case') {
        const c = ownCase(ws, sourceId); entity = 'ملف';
        c.deadlineHandledAt = now; c.deadlineHandledById = account.id;
      } else if (kind === 'session') {
        const x = own(ws.sessions, sourceId, 'هاد الجلسة ما كايناش'); entity = 'جلسة';
        x.handledAt = now; x.handledById = account.id;
        if (mode === 'close') x.done = true;
      } else if (kind === 'task') {
        const t = own(ws.tasks, sourceId, 'هاد المهمة ما كايناش'); entity = 'مهمة';
        t.handledAt = now; t.handledById = account.id;
        if (mode === 'close') { t.done = true; t.doneById = account.id; t.doneAt = now; }
      } else {
        const d = own(ws.deadlines, sourceId, 'هاد الأجل ما كاينش');
        d.handledAt = now; d.handledById = account.id;
        if (mode === 'close') { d.done = true; d.doneAt = now; d.doneById = account.id; }
      }
      audit(ws, account, office,
        mode === 'close' ? 'تعامل مع أجل فايت وسدو' : 'تعامل مع أجل فايت',
        entity, sourceId, note ? `علاش: ${note}` : '');
      return { ok: true };
    });
  },
  async markNotificationsRead(args, ctx) {
    const { account, ownerId } = await requireOffice(args, ctx);
    const ids = Array.isArray(args.ids)
      ? args.ids.map((x) => intOrNull(x)).filter(Boolean) : null;
    return mutateWs(ownerId, (ws) => {
      for (const n of ws.notifications || []) {
        if (n.recipientId === account.id && !n.readAt &&
            (!ids || ids.includes(n.id))) n.readAt = Date.now();
      }
      return { ok: true };
    });
  },
  async pushConfig(args, ctx) {
    await requireOffice(args, ctx);
    const cfg = vapidConfig();
    return { configured: !!cfg, publicKey: cfg ? cfg.publicKey : '' };
  },
  async pushSubscribe(args, ctx) {
    const { account } = await requireOffice(args, ctx);
    const provider = enumField(args, 'provider', ['webpush', 'fcm'], 'webpush');
    const endpoint = strField(args, 'endpoint', { min: 8, max: 2000, minMsg: 'اشتراك التنبيهات ما صحيحش' });
    if (provider === 'webpush' && !validPushEndpoint(endpoint)) {
      fail('اشتراك التنبيهات ما صحيحش');
    }
    if (provider === 'fcm' && !/^[A-Za-z0-9_:\-]{20,500}$/.test(endpoint)) fail('اشتراك التنبيهات ما صحيحش');
    const keys = args.keys && typeof args.keys === 'object' && !Array.isArray(args.keys)
      ? { p256dh: str(args.keys.p256dh).slice(0, 300), auth: str(args.keys.auth).slice(0, 300) }
      : {};
    if (provider === 'webpush' && (!keys.p256dh || !keys.auth)) {
      fail('مفاتيح اشتراك التنبيهات ناقصة');
    }
    await store.upsertPushSubscription(account.id, provider, endpoint, keys,
      strField(args, 'userAgent', { max: 300, def: '' }));
    return { ok: true, configured: !!vapidConfig() };
  },
  async pushUnsubscribe(args, ctx) {
    const { account } = await requireOffice(args, ctx);
    const endpoint = strField(args, 'endpoint', { min: 8, max: 2000 });
    await store.deletePushSubscription(endpoint, account.id);
    return { ok: true };
  },

  /* ---------- الإجراءات ---------- */
  async saveProcedure(args, ctx) {
    const id = idField(args, 'id', { nullable: true });
    const values = {
      caseId: idField(args, 'caseId'),
      kind: enumField(args, 'kind', ['التبليغ', 'المفوض القضائي', 'الخبرة', 'التنفيذ', 'أخرى'], 'التبليغ', 'نوع الإجراء ما صحيح'),
      date: strField(args, 'date', { max: 10, def: '' }),
      status: enumField(args, 'status', ['كتتسنى', 'جارية', 'سالات'], 'جارية', 'حالة الإجراء ما صحيحة'),
      note: strField(args, 'note', { max: 1000, def: '' }),
    };
    if (values.date && !validCalendarDate(values.date)) fail('خاص التاريخ يكون صحيح في التقويم');
    const { account, office, ownerId } = await requireOffice(args, ctx);
    return mutateWs(ownerId, (ws) => {
      guardCase(ws, office, account, values.caseId);
      if (id) guardCase(ws, office, account,
        own(ws.procedures, id, 'هاد الإجراء ما كاينش').caseId);
      ownCase(ws, values.caseId);
      if (id) { Object.assign(own(ws.procedures, id, 'هاد الإجراء ما كاينش'), values);
        audit(ws, account, office, 'بدل', 'إجراء', id, values.kind); return { id }; }
      const newId = ws.nextIds.procedures++;
      ws.procedures.push({ id: newId, ...values, createdById: account.id, createdAt: Date.now() });
      audit(ws, account, office, 'زاد', 'إجراء', newId, values.kind);
      return { id: newId };
    });
  },
  async deleteProcedure(args, ctx) {
    const id = idField(args, 'id');
    const { account, office, ownerId } = await requireOffice(args, ctx);
    return mutateWs(ownerId, (ws) => {
      guardCase(ws, office, account,
        own(ws.procedures, id, 'هاد الإجراء ما كاينش').caseId);
      audit(ws, account, office, 'مسح', 'إجراء', id, '');
      ws.procedures = ws.procedures.filter((d) => d.id !== id);
      return { ok: true };
    });
  },

  /* ---------- الأصول: شنو خدينا / شنو رجعنا بالتوقيع ---------- */
  async saveOriginal(args, ctx) {
    const id = idField(args, 'id', { nullable: true });
    const values = {
      clientId: idField(args, 'clientId'),
      caseId: idField(args, 'caseId', { nullable: true }),
      title: strField(args, 'title', { min: 1, max: 200, minMsg: 'خاص اسم الأصل' }),
      direction: enumField(args, 'direction', ['received', 'returned'], 'received', 'الاتجاه ما صحيح'),
      date: dateField(args),
      signature: typeof args.signature === 'string' ? args.signature.slice(0, 400000) : '',
      note: strField(args, 'note', { max: 500, def: '' }),
    };
    if (values.signature && !values.signature.startsWith('data:image/')) fail('التوقيع ما صحيحش');
    const { account, office, ownerId } = await requireOffice(args, ctx);
    return mutateWs(ownerId, (ws) => {
      guardLinked(ws, office, account, values.caseId, values.clientId);
      if (id) {
        const old = own(ws.originals, id, 'هاد الأصل ما كاينش');
        guardLinked(ws, office, account, old.caseId, old.clientId);
      }
      ownClient(ws, values.clientId);
      if (values.caseId) ownCase(ws, values.caseId);
      if (id) { Object.assign(own(ws.originals, id, 'هاد الأصل ما كاينش'), values);
        audit(ws, account, office, 'بدل', 'أصل', id, values.title); return { id }; }
      const newId = ws.nextIds.originals++;
      ws.originals.push({ id: newId, ...values, createdById: account.id, createdAt: Date.now() });
      audit(ws, account, office, values.direction === 'received' ? 'خدا أصل من الموكّل' : 'رجع أصل للموكّل',
        'أصل', newId, values.title);
      return { id: newId };
    });
  },
  async deleteOriginal(args, ctx) {
    const id = idField(args, 'id');
    const { account, office, ownerId } = await requireOfficeOwner(args, ctx);
    return mutateWs(ownerId, (ws) => {
      own(ws.originals, id, 'هاد الأصل ما كاينش');
      audit(ws, account, office, 'مسح', 'أصل', id, '');
      ws.originals = ws.originals.filter((d) => d.id !== id);
      return { ok: true };
    });
  },

  /* ---------- مصاريف الملف وفلوس الموكّل (داخل الأتعاب المقفولة) ---------- */
  async feesAddExpense(args, ctx) {
    const caseId = idField(args, 'caseId');
    const date = dateField(args);
    const amount = Number(String(args.amount ?? '').replace(',', '.'));
    if (!Number.isFinite(amount) || amount <= 0 || amount > 1e9) fail('دخل مبلغ المصروف صحيح');
    const kind = enumField(args, 'kind', ['الرسوم', 'المفوض القضائي', 'الخبير', 'أخرى'], 'الرسوم', 'نوع المصروف ما صحيح');
    const note = strField(args, 'note', { max: 200, def: '' });
    const { ownerId } = await requireFeesOwner(args, ctx);
    const pin = typeof args.pin === 'string' ? args.pin : '';
    await verifyFeesPin(ownerId, pin, { requireEnabled: true });
    return mutateWs(ownerId, (ws) => {
      if (!ws.fees.enabled) fail('الأتعاب ما مفعّلاش');
      ownCase(ws, caseId);
      if (!Array.isArray(ws.fees.expenses)) ws.fees.expenses = [];
      ws.fees.expenses.push({ id: ws.nextIds.feeExpenses++, caseId, date, kind,
        amount: Math.round(amount * 100) / 100, note });
      return { ok: true, entries: ws.fees.entries, expenses: ws.fees.expenses, clientFunds: ws.fees.clientFunds || [] };
    });
  },
  async feesDeleteExpense(args, ctx) {
    const id = idField(args, 'id');
    const { ownerId } = await requireFeesOwner(args, ctx);
    const pin = typeof args.pin === 'string' ? args.pin : '';
    await verifyFeesPin(ownerId, pin, { requireEnabled: true });
    return mutateWs(ownerId, (ws) => {
      if (!ws.fees.enabled) fail('الأتعاب ما مفعّلاش');
      ws.fees.expenses = (ws.fees.expenses || []).filter((e) => e.id !== id);
      return { ok: true, entries: ws.fees.entries, expenses: ws.fees.expenses, clientFunds: ws.fees.clientFunds || [] };
    });
  },
  async feesAddClientFund(args, ctx) {
    const caseId = idField(args, 'caseId');
    const date = dateField(args);
    const amount = Number(String(args.amount ?? '').replace(',', '.'));
    if (!Number.isFinite(amount) || amount <= 0 || amount > 1e9) fail('دخل المبلغ صحيح');
    const direction = enumField(args, 'direction', ['in', 'out'], 'in', 'الاتجاه ما صحيح');
    const note = strField(args, 'note', { max: 200, def: '' });
    const { ownerId } = await requireFeesOwner(args, ctx);
    const pin = typeof args.pin === 'string' ? args.pin : '';
    await verifyFeesPin(ownerId, pin, { requireEnabled: true });
    return mutateWs(ownerId, (ws) => {
      if (!ws.fees.enabled) fail('الأتعاب ما مفعّلاش');
      ownCase(ws, caseId);
      if (!Array.isArray(ws.fees.clientFunds)) ws.fees.clientFunds = [];
      ws.fees.clientFunds.push({ id: ws.nextIds.clientFunds++, caseId, date, direction,
        amount: Math.round(amount * 100) / 100, note });
      return { ok: true, entries: ws.fees.entries, expenses: ws.fees.expenses || [], clientFunds: ws.fees.clientFunds };
    });
  },
  async feesDeleteClientFund(args, ctx) {
    const id = idField(args, 'id');
    const { ownerId } = await requireFeesOwner(args, ctx);
    const pin = typeof args.pin === 'string' ? args.pin : '';
    await verifyFeesPin(ownerId, pin, { requireEnabled: true });
    return mutateWs(ownerId, (ws) => {
      if (!ws.fees.enabled) fail('الأتعاب ما مفعّلاش');
      ws.fees.clientFunds = (ws.fees.clientFunds || []).filter((e) => e.id !== id);
      return { ok: true, entries: ws.fees.entries, expenses: ws.fees.expenses || [], clientFunds: ws.fees.clientFunds };
    });
  },

  /* ---------- الكود الثاني TOTP ---------- */
  async totpSetup(args, ctx) {
    const account = await requireAccount(args, ctx);
    const password = typeof args.password === 'string' ? args.password : '';
    if (toMs(account.locked_until)>Date.now()) fail('محاولات كثيرة غالطة، تسنى شوية وعاود',429);
    if (!checkPass(password, account.password_hash)) { await store.recordLoginFailure(account.id); fail('كلمة السر غالطة', 401); }
    if (account.totp_enabled) fail('الكود الثاني مفعل ديجا، حيدو أولا بالكود الحالي');
    const secret = base32Encode(crypto.randomBytes(20));
    await store.updateAccount(account.id, { totp_secret: secret, totp_enabled: false });
    return { secret, otpauth: `otpauth://totp/${encodeURIComponent('دليل المحامي')}:${encodeURIComponent(account.username)}?secret=${secret}&issuer=${encodeURIComponent('دليل المحامي والكتّاب')}` };
  },
  async totpConfirm(args, ctx) {
    const account = await requireAccount(args, ctx);
    if (!account.totp_secret) fail('بدا إعداد الكود الثاني أولا');
    if (toMs(account.locked_until)>Date.now()) fail('محاولات كثيرة غالطة، تسنى شوية وعاود',429);
    if (!checkTotp(account.totp_secret, args.code)) { await store.recordTotpFailure(account.id); fail('الكود غالط، عاود من تطبيق المصادقة', 401); }
    await store.updateAccount(account.id, { totp_enabled: true, totp_failed_attempts: 0 });
    return { ok: true };
  },
  async totpDisable(args, ctx) {
    const account = await requireAccount(args, ctx);
    const password = typeof args.password === 'string' ? args.password : '';
    if (toMs(account.locked_until)>Date.now()) fail('محاولات كثيرة غالطة، تسنى شوية وعاود',429);
    if (!checkPass(password, account.password_hash)) { await store.recordLoginFailure(account.id); fail('كلمة السر غالطة', 401); }
    if (!account.totp_enabled) fail('الكود الثاني ما مفعلش');
    if (!checkTotp(account.totp_secret, args.code)) {
      await store.recordTotpFailure(account.id);
      fail('خاص كود التيليفون باش تحيد الكود الثاني', 401);
    }
    await store.updateAccount(account.id, { totp_secret: null, totp_enabled: false });
    return { ok: true };
  },

  /* ---------- شاف: تسجيل فتح ملف/موكّل في التدقيق ---------- */
  async auditView(args, ctx) {
    const entity = strField(args, 'entity', { max: 40, def: 'ملف' });
    const entityId = idField(args, 'entityId', { nullable: true });
    const detail = strField(args, 'detail', { max: 200, def: '' });
    const { account, office, ownerId } = await requireOffice(args, ctx);
    return mutateWs(ownerId, (ws) => {
      if (entityId && entity === 'ملف') guardCase(ws, office, account, entityId);
      if (entityId && entity === 'موكّل') guardClient(ws, office, account, entityId);
      audit(ws, account, office, 'شاف', entity, entityId, detail);
      return { ok: true };
    });
  },

  /* ---------- تصدير/استرجاع/نسخ يومية ---------- */
  async backupNow(args, ctx) {
    const { account, office, ownerId } = await requireOfficeOwner(args, ctx);
    const ws = await loadWs(ownerId);
    const date = new Date().toISOString().slice(0, 10);
    await store.upsertOfficeBackup(ownerId, date, snapshotData(ws));
    snapshotCache.set(ownerId, date);
    audit(ws, account, office, 'صايب نسخة احتياطية', 'بيانات المكتب', null, date);
    await store.saveWorkspace(ownerId, ws);
    return { ok: true, date, backups: await mergedBackupList(ownerId, ws) };
  },
  async backupList(args, ctx) {
    const { ownerId } = await requireOfficeOwner(args, ctx);
    const ws = await loadWs(ownerId);
    return { backups: await mergedBackupList(ownerId, ws) };
  },
  async exportData(args, ctx) {
    const { account, office, ownerId } = await requireOfficeOwner(args, ctx);
    let ws = await loadWs(ownerId);
    const pin = typeof args.pin === 'string' ? args.pin : '';
    let includeFees = !ws.fees.pinHash;
    if (ws.fees.pinHash && pin) { if (professionOf(account)!=='lawyer') fail('الأتعاب غير للمحامي مول المكتب',403); ws = await verifyFeesPin(ownerId,pin); includeFees=true; }
    const { fees, backups, ...rest } = ws;
    audit(ws, account, office, 'صدّر نسخة', 'بيانات المكتب', null, '');
    await store.saveWorkspace(ownerId, ws);
    return { exportedAt: Date.now(), office: office.ownerName,
      data: { ...rest, fees: includeFees
        ? { enabled: fees.enabled, entries: fees.entries, expenses: fees.expenses || [], clientFunds: fees.clientFunds || [] }
        : { enabled: fees.enabled, entries: [], expenses: [], clientFunds: [], omitted: 'الأتعاب ما تصدّراتش بلا رمزها' } } };
  },
  async importData(args, ctx) {
    const { account, office, ownerId } = await requireOfficeOwner(args, ctx);
    if (args.confirmWord !== 'استرجاع') {
      fail('باش تسترجع خاص تكتب كلمة «استرجاع» بالضبط، حيث البيانات الحالية غادي تتبدل');
    }
    const raw = args.data;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) fail('ملف الاسترجاع ما صحيحش');
    const current = await loadWs(ownerId);
    const { ws } = normalizeWs({ ...raw, v: 2 });
    // رمز الأتعاب الحالي كيبقى (ما كيتصدرش)؛ المبالغ المسترجعة كتدخل تحتو.
    ws.fees.pinHash = current.fees.pinHash;
    ws.fees.enabled = current.fees.enabled || ws.fees.enabled;
    ws.audit = current.audit || [];
    ws.backups = current.backups || [];
    ws._version = current._version || 0;
    audit(ws, account, office, 'استرجع نسخة', 'بيانات المكتب', null, '');
    await store.saveWorkspace(ownerId, ws);
    return { ok: true };
  },
  async restoreDailyBackup(args, ctx) {
    const date = strField(args, 'date', { max: 10, def: '' });
    const { account, office, ownerId } = await requireOfficeOwner(args, ctx);
    if (args.confirmWord !== 'استرجاع') {
      fail('باش تسترجع خاص تكتب كلمة «استرجاع» بالضبط، حيث البيانات الحالية غادي تتبدل');
    }
    const current = await loadWs(ownerId);
    // النسخة الكاملة من الجدول أولا (بالوثائق)، والقديمة في workspace fallback.
    const tableBackup = await store.getOfficeBackup(ownerId, date);
    const backup = tableBackup || (current.backups || []).find((b) => b.date === date);
    if (!backup) fail('هاد النسخة اليومية ما كايناش');
    let restoredFiles;
    if (tableBackup) {
      restoredFiles = backup.data.files || [];
    } else {
      const filesById = new Map((current.files || []).map((f) => [f.id, f]));
      restoredFiles = (backup.data.filesMeta || [])
        .map((f) => filesById.get(f.id)).filter(Boolean);
    }
    const { ws } = normalizeWs({ ...backup.data, v: 2, files: restoredFiles,
      fees: { ...backup.data.fees, pinHash: current.fees.pinHash, enabled: current.fees.enabled } });
    ws.audit = current.audit || [];
    ws.backups = current.backups || [];
    ws._version = current._version || 0;
    audit(ws, account, office, 'استرجع نسخة يومية', 'بيانات المكتب', null, date);
    await store.saveWorkspace(ownerId, ws);
    return { ok: true };
  },
};

/* ---------- HTTP helpers ---------- */
function send(res, code, obj) {
  res.statusCode = code;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.end(JSON.stringify(obj));
}
function readBody(req) {
  if (req.body && typeof req.body === 'object') return Promise.resolve(req.body);
  if (typeof req.body === 'string' || Buffer.isBuffer(req.body)) {
    try { return Promise.resolve(req.body.length ? JSON.parse(req.body.toString('utf8')) : {}); }
    catch { return Promise.reject(new ApiError('بيانات ما صحيحة، عاود المحاولة')); }
  }
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY_BYTES) {
        reject(new ApiError('الملف كبير بزاف، صغرو ولا قسمو على صفحات', 413));
        req.destroy();
      } else chunks.push(c);
    });
    req.on('end', () => {
      try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}); }
      catch { reject(new ApiError('بيانات ما صحيحة، عاود المحاولة')); }
    });
    req.on('error', reject);
  });
}
const cookieTokenOf = (req) => {
  const m = /(?:^|;\s*)session=([^;]+)/.exec(req.headers.cookie || '');
  if (m) { try { return decodeURIComponent(m[1]); } catch { return m[1]; } }
  const auth = /^Bearer\s+(.+)$/i.exec(req.headers.authorization || '');
  return auth ? auth[1].trim() : '';
};
function makeCtx(req, res) {
  const secure = process.env.NODE_ENV === 'production' ||
    req.headers['x-forwarded-proto'] === 'https';
  const portalCookie = /(?:^|;\s*)portal_session=([^;]+)/.exec(req.headers.cookie || '');
  return {
    ip: String(req.headers['x-forwarded-for'] || req.socket?.remoteAddress || '').split(',')[0].trim(),
    cookieToken: cookieTokenOf(req),
    portalCookieToken: portalCookie ? decodeURIComponent(portalCookie[1]) : '',
    setPortalCookie(token) {
      res.setHeader('Set-Cookie',
        `portal_session=${token}; HttpOnly; Path=/; Max-Age=${60 * 60 * 24 * 30}; SameSite=Lax${secure ? '; Secure' : ''}`);
    },
    clearPortalCookie() {
      res.setHeader('Set-Cookie', `portal_session=; HttpOnly; Path=/; Max-Age=0; SameSite=Lax${secure ? '; Secure' : ''}`);
    },
    setCookie(token) {
      res.setHeader('Set-Cookie',
        `session=${token}; HttpOnly; Path=/; Max-Age=${60 * 60 * 24 * 30}; SameSite=Lax${secure ? '; Secure' : ''}`);
    },
    clearCookie() {
      res.setHeader('Set-Cookie', `session=; HttpOnly; Path=/; Max-Age=0; SameSite=Lax${secure ? '; Secure' : ''}`);
    },
  };
}

/* ---------- endpoints القديمة (توافق مع public/app.js الحالي) ---------- */
async function legacyCurrentUser(req) {
  return store.sessionAccount(cookieTokenOf(req));
}
const legacyCaseOut = (ws, c) => ({
  id: c.id, clientId: c.clientId, number: c.caseNumber, courtType: '', court: c.court,
  sessions: ws.sessions.filter((s) => s.caseId === c.id).map((s) => s.date).sort(),
  checklist: ws.documents.filter((d) => d.caseId === c.id)
    .map((d) => ({ label: d.name, done: d.status !== 'missing' })),
  notes: c.notes,
});
function legacySyncCaseChildren(ws, caseId, body) {
  if (Array.isArray(body.sessions)) {
    ws.sessions = ws.sessions.filter((s) => s.caseId !== caseId);
    for (const date of body.sessions) {
      if (typeof date === 'string' && date) {
        ws.sessions.push({
          id: ws.nextIds.sessions++, caseId, date, time: '', courtroom: '', result: '', done: false, postponeReason: '',
        });
      }
    }
  }
  if (Array.isArray(body.checklist)) {
    ws.documents = ws.documents.filter((d) => d.caseId !== caseId);
    for (const x of body.checklist) {
      const name = str(x && (x.label || x.name));
      if (name) {
        ws.documents.push({
          id: ws.nextIds.documents++, caseId, name,
          status: x.done ? 'received' : 'missing', notes: '',
        });
      }
    }
  }
}

async function handleLegacy(req, res, p) {
  const ctx = makeCtx(req, res);
  if (p === '/api/state' && req.method === 'GET') {
    const u = await legacyCurrentUser(req);
    return send(res, 200, {
      hasAdmin: await store.hasAdmin(),
      needsSetup: (await store.countAccounts()) === 0,
      me: u ? publicUser(u) : null,
    });
  }
  if (p === '/api/setup' && req.method === 'POST') {
    if (await store.hasAdmin()) return send(res, 403, { error: 'المدير تصايب من قبل' });
    const b = await readBody(req);
    try { passwordField({password:b.password}); } catch(e) { return send(res,400,{error:e.message}); }
    if (!b.name || !b.username) return send(res,400,{error:'عمر الاسم واسم الدخول'});
    const acc = await createAccount({
      name: String(b.name), username: String(b.username), password: String(b.password),
      profession: 'clerk', role: 'admin', status: 'active',
    });
    ctx.setCookie(await store.createSession(acc.id));
    return send(res, 200, { ok: true });
  }
  if (p === '/api/register' && req.method === 'POST') {
    const b = await readBody(req);
    try { passwordField({password:b.password}); } catch(e) { return send(res,400,{error:e.message}); }
    if (!b.name || !b.username) return send(res,400,{error:'عمر كلشي'});
    if (await store.byUsername(String(b.username))) {
      return send(res, 409, { error: 'اسم الدخول مستعمل' });
    }
    await createAccount({
      name: String(b.name), username: String(b.username), password: String(b.password),
      profession: b.role === 'محامي' || b.profession === 'lawyer' ? 'lawyer' : 'clerk',
      role: 'member', status: 'pending',
    });
    return send(res, 200, { ok: true, message: 'تسجل الطلب، تسنى موافقة المدير' });
  }
  if (p === '/api/login' && req.method === 'POST') {
    return send(res, 410, { error: 'طريق الدخول القديمة تسدات، استعمل الدخول الجديد في التطبيق' });
  }
  if (p === '/api/logout' && req.method === 'POST') {
    await store.deleteSession(ctx.cookieToken);
    ctx.clearCookie();
    return send(res, 200, { ok: true });
  }

  const me = await legacyCurrentUser(req);
  if (!me) return send(res, 401, { error: 'خاصك تدخل' });
  if (me.must_change_password && p !== '/api/logout') {
    return send(res, 403, { error: 'خاص تبدل كلمة السر ديالك أولا عاد تكمل الخدمة' });
  }
  const meOffice = await officeOf(me);
  if (!isAdminAccount(me) && subscriptionExpired(meOffice.owner)) return send(res,403,{error:SUBSCRIPTION_EXPIRED_MSG});
  setAuditActor(me, meOffice);

  if (p === '/api/admin/users' && req.method === 'GET') {
    if (!isAdminAccount(me)) return send(res, 403, { error: 'غير المدير' });
    const users = (await store.listAccounts()).map((u) => ({
      id: u.id, name: u.name, username: u.username, role: arabicRoleOf(u),
      is_admin: isAdminAccount(u), status: u.status, created_at: u.created_at,
    }));
    return send(res, 200, { users });
  }
  const adminAction = /^\/api\/admin\/users\/(\d+)\/(approve|disable|enable|delete|reset)$/.exec(p);
  if (adminAction && req.method === 'POST') {
    if (!isAdminAccount(me)) return send(res, 403, { error: 'غير المدير' });
    const id = Number(adminAction[1]);
    const action = adminAction[2];
    const target = await store.byId(id);
    if (!target) return send(res, 404, { error: 'ما كاينش' });
    if (isAdminAccount(target) && action !== 'reset') {
      return send(res, 403, { error: 'حساب المدير ما كيتبدلش من هنا' });
    }
    if (action === 'approve' || action === 'enable') {
      const fields = { status: 'active' };
      if (!toMs(target.approved_at)) fields.approved_at = Date.now();
      await store.updateAccount(id, fields);
    }
    if (action === 'disable') {
      await store.updateAccount(id, { status: 'disabled' });
      await store.deleteAccountSessions(id);
    }
    if (action === 'delete') await store.deleteAccount(id);
    if (action === 'reset') {
      // تسدات: الاسترجاع غير بالكلمة المؤقتة مع تأكيد الهوية والاسم.
      return send(res, 403, {
        error: 'استرجاع كلمة السر كيدار من إدارة الحسابات بالكلمة المؤقتة وتأكيد الهوية',
      });
    }
    return send(res, 200, { ok: true });
  }

  const rec = /^\/api\/(clients|cases|tasks|uploads)(?:\/(\d+))?$/.exec(p);
  if (rec) {
    const kind = rec[1];
    const id = rec[2] ? Number(rec[2]) : null;
    if (req.method === 'GET' && !id) {
      const ws = await loadWs(meOffice.ownerId);
      // نفس صلاحيات الكاتب في الطرق القديمة: غير المسند ليه.
      const restricted = isRestricted(meOffice);
      const myCases = restricted ? assignedCaseIds(ws, me.id) : null;
      const myClients = restricted ? assignedClientIds(ws, me.id) : null;
      let items;
      if (kind === 'clients') {
        items = ws.clients.filter((c) => !restricted || myClients.has(c.id)).map((c) => ({
          id: c.id, name: c.name, phone: c.phone, notes: c.notes,
          firstName: c.firstName, lastName: c.lastName, cin: c.cin, address: c.address,
        }));
      } else if (kind === 'cases') items = ws.cases.filter((c) => !restricted || myCases.has(c.id)).map((c) => legacyCaseOut(ws, c));
      else if (kind === 'tasks') {
        items = ws.tasks.filter((t) => !restricted || t.assigneeId === me.id ||
          (t.caseId && myCases.has(t.caseId)))
          .map((t) => ({ id: t.id, title: t.title, date: t.date, done: t.done }));
      } else {
        items = ws.files.filter((f) => !restricted ||
          (f.caseId && myCases.has(f.caseId)) || myClients.has(f.clientId)).map((f) => ({
          id: f.id, clientId: f.clientId, name: f.fileName || f.title,
          dataUrl: `data:${f.contentType};base64,${f.dataBase64}`,
        }));
      }
      return send(res, 200, { items: items.sort((a, b) => b.id - a.id) });
    }
    if ((req.method === 'POST' && !id) || (req.method === 'PUT' && id)) {
      const b = await readBody(req);
      if (kind === 'uploads' && b.dataUrl && String(b.dataUrl).length > 6 * 1024 * 1024) {
        return send(res, 413, { error: 'الصورة كبيرة بزاف' });
      }
      const result = await mutateWs(meOffice.ownerId, (ws) => {
        if (kind === 'clients') {
          if (id) {
            guardClient(ws, meOffice, me, id);
            const c = ws.clients.find((x) => x.id === id);
            if (!c) return null;
            for (const k of ['name', 'phone', 'notes', 'firstName', 'lastName', 'cin', 'address']) {
              if (b[k] !== undefined) c[k] = str(b[k]);
            }
            return { ok: true };
          }
          requireConflictConfirm(ws,{name:str(b.name)||[str(b.firstName),str(b.lastName)].filter(Boolean).join(' '),cin:str(b.cin),ice:str(b.ice)},null,!!b.conflictConfirmed);
          const newId = ws.nextIds.clients++;
          ws.clients.push({
            id: newId, name: str(b.name), firstName: str(b.firstName), lastName: str(b.lastName),
            phone: str(b.phone), cin: str(b.cin), address: str(b.address), notes: str(b.notes), createdById: me.id,
          });
          return { ok: true, id: newId };
        }
        if (kind === 'cases') {
          const court = b.courtType && b.court && !str(b.court).includes(str(b.courtType))
            ? `المحكمة ${str(b.courtType)} بـ${str(b.court)}` : str(b.court) || str(b.courtType);
          if (id) {
            guardCase(ws, meOffice, me, id);
            const c = ws.cases.find((x) => x.id === id);
            if (!c) return null;
            if (b.clientId !== undefined) { const nc=intOrNull(b.clientId)||c.clientId; guardClient(ws,meOffice,me,nc); ownClient(ws,nc); c.clientId=nc; }
            if (b.number !== undefined) {
              c.caseNumber = str(b.number);
              Object.assign(c, parseCaseNumberParts(c.caseNumber));
            }
            if (b.court !== undefined || b.courtType !== undefined) c.court = court;
            if (b.notes !== undefined) c.notes = str(b.notes);
            if (!c.subject && c.caseNumber) c.subject = `ملف ${c.caseNumber}`;
            legacySyncCaseChildren(ws, id, b);
            return { ok: true };
          }
          const clientId=intOrNull(b.clientId)||0; ownClient(ws,clientId); if(isRestricted(meOffice)) guardClient(ws,meOffice,me,clientId);
          const newId = ws.nextIds.cases++;
          ws.cases.push({
            id: newId, clientId,
            subject: str(b.number) ? `ملف ${str(b.number)}` : '',
            caseNumber: str(b.number), ...parseCaseNumberParts(str(b.number)),
            updates: [], shareToken: '',
            court, opponent: '', caseType: 'مدني',
            status: 'open', archived: false, archivedAt: null, notes: str(b.notes),
            assignedToId: isRestricted(meOffice) ? me.id : null,
          });
          legacySyncCaseChildren(ws, newId, b);
          return { ok: true, id: newId };
        }
        if (kind === 'tasks') {
          if (id) {
            const t = ws.tasks.find((x) => x.id === id);
            if (!t) return null;
            if (isRestricted(meOffice) && t.assigneeId !== me.id &&
                !(t.caseId && assignedCaseIds(ws, me.id).has(t.caseId))) {
              fail('هاد المهمة ماشي مسندة ليك', 403);
            }
            if (b.title !== undefined) t.title = str(b.title);
            if (b.date !== undefined) t.date = str(b.date);
            if (b.done !== undefined) t.done = !!b.done;
            return { ok: true };
          }
          const newId = ws.nextIds.tasks++;
          ws.tasks.push({
            id: newId, title: str(b.title), date: str(b.date), time: '', place: '',
            caseId: null, notes: '', done: !!b.done,
            assigneeId: isRestricted(meOffice) ? me.id : null, createdById: me.id,
            doneById: b.done ? me.id : null, doneAt: b.done ? Date.now() : null, doneNote: '',
          });
          return { ok: true, id: newId };
        }
        // uploads
        const parsed = b.dataUrl ? parseDataUrl(b.dataUrl) : null;
        if (id) {
          const f = ws.files.find((x) => x.id === id);
          if (!f) return null;
          guardLinked(ws, meOffice, me, f.caseId, f.clientId);
          if (b.clientId !== undefined) {
            guardLinked(ws, meOffice, me, f.caseId, intOrNull(b.clientId) || f.clientId);
          }
          if (b.clientId !== undefined) f.clientId = intOrNull(b.clientId) || f.clientId;
          if (b.name !== undefined) { f.title = str(b.name); f.fileName = str(b.name); }
          if (parsed) Object.assign(f, parsed);
          return { ok: true };
        }
        if (!b.clientId) fail('خاص الموكّل');
        guardClient(ws, meOffice, me, intOrNull(b.clientId) || 0); ownClient(ws,intOrNull(b.clientId));
        if (!parsed || !detectUploadType(Buffer.from(parsed.dataBase64,'base64')) || detectUploadType(Buffer.from(parsed.dataBase64,'base64'))!==parsed.contentType) fail('نوع الملف ما مطابقش المحتوى ديالو');
        if ((ws.files||[]).reduce((sum,f)=>sum+(f.sizeBytes||0),0)+parsed.sizeBytes>MAX_OFFICE_FILE_BYTES) fail('وصلتي لحد تخزين الوثائق ديال المكتب (200MB)',413);
        const newId = ws.nextIds.files++;
        ws.files.push({
          id: newId, clientId: intOrNull(b.clientId) || 0, caseId: null,
          title: str(b.name) || 'صورة وثيقة', category: 'صورة وثيقة',
          contentType: parsed ? parsed.contentType : 'application/octet-stream',
          fileName: str(b.name), sizeBytes: parsed ? parsed.sizeBytes : 0,
          notes: '', archiveYear: archiveYearOf(b.archiveYear, Date.now()), uploadedById: me.id, uploadedByName: me.name,
          dataBase64: parsed ? parsed.dataBase64 : '', createdAt: Date.now(),
        });
        return { ok: true, id: newId };
      });
      if (!result) return send(res, 404, { error: 'ما كاينش' });
      return send(res, 200, result);
    }
    if (req.method === 'DELETE' && id) {
      if ((kind === 'uploads' || kind === 'clients' || kind === 'cases') && !meOffice.isOwner) {
        return send(res, 403, { error: 'الحذف غير لمول المكتب (المحامي)' });
      }
      const done = await mutateWs(meOffice.ownerId, (ws) => {
        try {
          if (kind === 'clients') deleteClientFromWs(ws, id);
          else if (kind === 'cases') deleteCaseFromWs(ws, id);
          else if (kind === 'tasks') {
            const t = ws.tasks.find((x) => x.id === id);
            if (!t) return false;
            if (!meOffice.isOwner && t.createdById !== me.id) {
              fail('غير مول المكتب ولا اللي كتب المهمة يقدر يحيدها', 403);
            }
            ws.tasks = ws.tasks.filter((t) => t.id !== id);
          } else {
            if (!ws.files.some((f) => f.id === id)) return false;
            ws.files = ws.files.filter((f) => f.id !== id);
          }
          return true;
        } catch (e) {
          if (e instanceof ApiError && e.status === 403) throw e;
          return false;
        }
      });
      if (!done) return send(res, 404, { error: 'ما كاينش' });
      return send(res, 200, { ok: true });
    }
  }
  return send(res, 404, { error: 'not found' });
}

module.exports = async (req, res) => {
  const p = new URL(req.url, 'http://x').pathname;
  try {
    if (process.env.NODE_ENV === 'production' && !process.env.DATABASE_URL &&
        !process.env.LOCAL_DATA_FILE) {
      return send(res, 500, { error: 'DATABASE_URL ما مضبوطاش في إعدادات الاستضافة' });
    }
    await ensureTables();
    if (p === '/api/cron/deadline-alerts') {
      // فحص الآجال والتطبيق مسدود: توليد + Web Push. Vercel Hobby
      // كيسمح بكرون مرة في النهار فقط، فهاد الرابط يتعيط ليه يومياً
      // من vercel.json ويقدر يتعيط ليه كل ساعة من مجدول خارجي فابور
      // بنفس CRON_SECRET. التوليد بلا تكرار (dedup) فالتكرار آمن.
      const secret = process.env.CRON_SECRET;
      if (!secret || req.headers.authorization !== `Bearer ${secret}`) {
        return send(res, 401, { error: 'unauthorized' });
      }
      const ownerIds = await store.listWorkspaceOwnerIds();
      let fresh = 0, sent = 0, cleaned = 0;
      for (const ownerId of ownerIds) {
        const r = await refreshDeadlineAlerts(ownerId);
        fresh += r.fresh; sent += r.sent; cleaned += r.cleaned;
      }
      return send(res, 200, { ok: true, offices: ownerIds.length, fresh, sent, cleaned,
        pushConfigured: !!vapidConfig() });
    }
    if (p === '/api/cron/daily-backup') {
      // Vercel Cron كل نهار مع 02:00 UTC. إلا CRON_SECRET مضبوط في
      // إعدادات Vercel، خاص Authorization: Bearer بنفس السر (Vercel
      // كيصيفطو بوحدو). مول المكتب خاصو يضبطو بنفسو في Vercel.
      const secret = process.env.CRON_SECRET;
      if (!secret || req.headers.authorization !== `Bearer ${secret}`) {
        return send(res, 401, { error: 'unauthorized' });
      }
      const date = new Date().toISOString().slice(0, 10);
      const ownerIds = await store.listWorkspaceOwnerIds();
      let count = 0;
      for (const ownerId of ownerIds) {
        const ws = await loadWs(ownerId);
        await store.upsertOfficeBackup(ownerId, date, snapshotData(ws));
        snapshotCache.set(ownerId, date);
        count++;
      }
      return send(res, 200, { ok: true, date, count });
    }
    if (p === '/api/actions') {
      if (req.method !== 'POST') return send(res, 405, { error: 'not found' });
      const body = await readBody(req);
      const action = body && typeof body.action === 'string' ? body.action : '';
      const args = body && body.args && typeof body.args === 'object' && !Array.isArray(body.args)
        ? body.args : {};
      if (!Object.prototype.hasOwnProperty.call(actions, action)) {
        return send(res, 400, { error: 'هاد العملية ما كايناش' });
      }
      // اللي خاصو يبدل كلمة السر: غير التبديل/الخروج/القراءة الخفيفة.
      if (!['changeMyPassword', 'logout', 'getAll', 'login'].includes(action)) {
        const sess = await store.sessionAccount(
          (typeof args.token === 'string' && args.token) || cookieTokenOf(req));
        if (sess && sess.must_change_password) {
          return send(res, 403, {
            error: 'خاص تبدل كلمة السر ديالك أولا عاد تكمل الخدمة',
          });
        }
      }
      const result = await auditCtx.run({ queue: [], actor: null }, async () => {
        try {
          const r = await actions[action](args, makeCtx(req, res));
          await flushAuditQueue();
          return r;
        } catch (e) {
          const c = auditCtx.getStore();
          if (c) c.queue.length = 0;
          throw e;
        }
      });
      return send(res, 200, result);
    }
    if (p === '/api/public/case') {
      if (req.method !== 'GET') return send(res, 405, { error: 'not found' });
      const token = new URL(req.url, 'http://x').searchParams.get('token') || '';
      if (!/^[A-Za-z0-9_-]{32,}$/.test(token)) return send(res, 404, { error: 'هاد الرابط ما خدامش' });
      const share = await store.findCaseShare(sha(token));
      if (!share || (share.expiresAt && share.expiresAt < Date.now())) return send(res, 404, { error: 'هاد الرابط ما خدامش ولا سالات مدتو' });
      const owner = await store.byId(share.accountId);
      if (!owner || owner.status !== 'active') return send(res, 404, { error: 'هاد الرابط ما خدامش' });
      const ws = await loadWs(share.accountId);
      const c = ws.cases.find((x) => x.id === share.caseId);
      if (!c || c.shareToken !== token || (c.shareExpiresAt && c.shareExpiresAt < Date.now()) || subscriptionExpired(owner)) return send(res, 404, { error: 'هاد الرابط ما خدامش ولا سالات مدتو' });
      const client = ws.clients.find((x) => x.id === c.clientId);
      const updates = [...(c.updates || [])].sort((a, b) => b.createdAt - a.createdAt);
      const nextFromSessions = ws.sessions
        .filter((x) => x.caseId === c.id && !x.done && x.date >= new Date().toISOString().slice(0, 10))
        .sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time))[0];
      // غير هاد الملف: بلا CIN، بلا عنوان، بلا هاتف، بلا مبالغ، بلا ملاحظات داخلية.
      return send(res, 200, {
        clientName: client ? client.name : '',
        subject: c.subject, caseNumber: c.caseNumber, court: c.court,
        caseType: c.caseType, status: c.status,
        officeName: officeIdentityOf(ws).name || owner.name,
        officeLogo: officeIdentityOf(ws).logo,
        latestUpdate: updates[0] || null,
        updates: updates.slice(0, 20),
        nextSessionDate: (updates[0] && updates[0].nextSessionDate) || (nextFromSessions ? nextFromSessions.date : ''),
        nextSessionTime: nextFromSessions ? nextFromSessions.time : '',
        missingDocuments: ws.documents
          .filter((d) => d.caseId === c.id && d.status === 'missing')
          .map((d) => d.name),
      });
    }
    return await auditCtx.run({ queue: [], actor: null }, async () => {
      const r = await handleLegacy(req, res, p);
      await flushAuditQueue();
      return r;
    });
  } catch (e) {
    if (e instanceof ApiError) return send(res, e.status, { error: e.message });
    console.error(e);
    return send(res, 500, { error: 'وقع مشكل في السيرفر' });
  }
};

// للاختبارات فقط: منطق الآجال/Push بلا ما يتبدل سلوك الـhandler.
module.exports._test = { casablancaToUtcMs, deadlineStageOf, generateDeadlineAlerts, subscriptionExpired, validCalendarDate, detectUploadType, validPushEndpoint,
  encryptWebPushPayload, vapidJwt, vapidConfig, dispatchPushForNotifications, store };
