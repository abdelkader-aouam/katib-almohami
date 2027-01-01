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
      await q`CREATE TABLE IF NOT EXISTS case_shares(
        token_hash TEXT PRIMARY KEY,
        account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
        case_id INTEGER NOT NULL,
        created_at TIMESTAMPTZ DEFAULT now())`;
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
  'temp_password_hash', 'temp_expires_at', 'must_change_password', 'password_notice_at', 'password_notice_by',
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
    let account = null;
    if (q) {
      const r = await q`SELECT a.* FROM sessions s JOIN accounts a ON a.id=s.account_id WHERE s.token_hash=${sha(token)}`;
      account = r[0] || null;
      if (account) await q`UPDATE sessions SET last_seen=now() WHERE token_hash=${sha(token)}`;
    } else {
      const db = localLoad();
      const s = db.sessions.find((x) => x.token_hash === sha(token));
      if (s) {
        account = db.accounts.find((a) => a.id === s.account_id) || null;
        if (account) { s.last_seen = new Date().toISOString(); localSave(db); }
      }
    }
    return account && account.status === 'active' ? account : null;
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
    const q = getSql();
    if (q) {
      await q`INSERT INTO workspaces(account_id,data) VALUES(${accountId},${JSON.stringify(data)}::jsonb)
        ON CONFLICT(account_id) DO UPDATE SET data=EXCLUDED.data`;
      return;
    }
    const db = localLoad();
    db.workspaces[accountId] = data;
    localSave(db);
  },
  async setCaseShare(tokenHash, accountId, caseId) {
    const q = getSql();
    if (q) {
      await q`DELETE FROM case_shares WHERE account_id=${accountId} AND case_id=${caseId}`;
      await q`INSERT INTO case_shares(token_hash,account_id,case_id) VALUES(${tokenHash},${accountId},${caseId})`;
      return;
    }
    const db = localLoad();
    db.caseShares = db.caseShares.filter((x) => !(x.account_id === accountId && x.case_id === caseId));
    db.caseShares.push({ token_hash: tokenHash, account_id: accountId, case_id: caseId, created_at: new Date().toISOString() });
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
      const r = await q`SELECT account_id, case_id FROM case_shares WHERE token_hash=${tokenHash}`;
      return r[0] ? { accountId: r[0].account_id, caseId: r[0].case_id } : null;
    }
    const x = localLoad().caseShares.find((y) => y.token_hash === tokenHash);
    return x ? { accountId: x.account_id, caseId: x.case_id } : null;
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
    v: 2, clients: [], cases: [], sessions: [], documents: [], tasks: [],
    files: [], savedDocuments: [], deadlines: [], procedures: [], originals: [], audit: [], backups: [],
    // الأتعاب: خاصة بمول المكتب وحدو، مقفولة بـPIN، وما كترجعش في getAll.
    fees: { enabled: false, pinHash: '', failed: 0, lockedUntil: null, entries: [], expenses: [], clientFunds: [] },
    nextIds: { clients: 1, cases: 1, sessions: 1, documents: 1, tasks: 1, files: 1, savedDocuments: 1, caseUpdates: 1, fees: 1, feePayments: 1, deadlines: 1, procedures: 1, originals: 1, audit: 1, feeExpenses: 1, clientFunds: 1 },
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
function normalizeWs(raw) {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const isV2 = src.v === 2;
  const ws = emptyWs();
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
    clientType: c.clientType === 'company' ? 'company' : 'person', ice: str(c.ice), email: str(c.email),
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
      shareToken: /^[A-Za-z0-9_-]{32,}$/.test(str(c.shareToken)) ? str(c.shareToken) : '',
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
      notes: str(c.notes),
    };
  });

  ws.sessions = [
    ...arr(src.sessions).map((s) => ({
      id: idOf('sessions', s), caseId: intOrNull(s.caseId) || 0, date: str(s.date),
      time: str(s.time), courtroom: str(s.courtroom), result: str(s.result), done: !!s.done, postponeReason: str(s.postponeReason), postponeReason: str(s.postponeReason),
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
    note: str(d && d.note), confirmed: !!(d && d.confirmed),
    done: !!(d && d.done), doneAt: toMs(d && d.doneAt), doneById: intOrNull(d && d.doneById),
    createdById: intOrNull(d && d.createdById), createdAt: toMs(d && d.createdAt) || Date.now(),
  })).filter((d) => d.caseId > 0 && d.date);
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
  return snap;
}
function auditDiffEntries(before, ws, actor) {
  const entries = [];
  const at = Date.now();
  for (const [k, entity] of Object.entries(AUDIT_COLLECTIONS)) {
    const prev = before[k];
    const now = new Map((ws[k] || []).map((row) => [row.id, auditClean(JSON.parse(JSON.stringify(row)))]));
    for (const [id, after] of now) {
      if (!prev.has(id)) {
        entries.push({ action: 'زاد', entity, entityId: id, detail: '', before: null, after, at });
      } else if (JSON.stringify(prev.get(id)) !== JSON.stringify(after)) {
        entries.push({ action: 'بدل', entity, entityId: id, detail: '', before: prev.get(id), after, at });
      }
    }
    for (const [id, b] of prev) {
      if (!now.has(id)) {
        entries.push({ action: 'مسح', entity, entityId: id, detail: '', before: b, after: null, at });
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
  const ws = await loadWs(accountId);
  const ctx = auditCtx.getStore();
  const queueStart = ctx ? ctx.queue.length : 0;
  const before = ctx && ctx.actor && ctx.actor.ownerId === accountId ? auditSnapshot(ws) : null;
  let result;
  try {
    result = fn(ws); // إلا رمات خطأ، ما كيتحفظ والو
  } catch (e) {
    if (ctx) ctx.queue.length = queueStart; // مداخل صريحة ديال عملية فشلات ما تتكتبش
    throw e;
  }
  await store.saveWorkspace(accountId, ws);
  if (ctx && ctx.actor && ctx.actor.ownerId === accountId) {
    const diff = before ? auditDiffEntries(before, ws, ctx.actor) : [];
    const explicit = ctx.queue.splice(queueStart);
    // المدخل الصريح اللي كيغطيه الـdiff (نفس الكيان) ما يتضوبلش؛
    // الصريح بوحدو (شاف/استرجع/صدّر/حيد عضو…) كيبقى.
    const kept = explicit.filter((e) => !diff.some(
      (d) => d.entity === e.entity && d.entityId === e.entityId));
    await flushAuditEntries([
      ...kept,
      ...diff.map((d) => ({ ownerId: accountId, ...d })),
    ]);
  }
  return result;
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
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) fail('خاص التاريخ يكون صحيح');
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
    ownerId, ownerName: owner ? owner.name : '', isOwner: ownerId === account.id,
    myRole: membership ? (TEAM_ROLES.includes(membership.team_role) ? membership.team_role : 'clerk') : 'owner',
    members,
  };
}
async function requireOffice(args, ctx) {
  const account = await requireAccount(args, ctx);
  const office = await officeOf(account);
  setAuditActor(account, office);
  return { account, office, ownerId: office.ownerId };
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
  return new Set(ws.cases.filter((c) => ids.has(c.id)).map((c) => c.clientId));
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
  await store.addOfficeMember(invite.owner_id, account.id,
    TEAM_ROLES.includes(invite.team_role) ? invite.team_role : 'clerk');
  await store.deleteOfficeInvite(hash); // رمز واحد لاستعمال واحد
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
        documents: [], tasks: [], files: [], savedDocuments: [], deadlines: [], procedures: [], originals: [], audit: [], backups: [],
        feesEnabled: false, feesHasPin: false,
      };
    }
    if (account.must_change_password) {
      // دخل بكلمة مؤقتة: حتى بيانات ما كتبان حتى يبدل كلمة السر.
      return {
        ...base, locked: false, clients: [], cases: [], sessions: [],
        documents: [], tasks: [], files: [], savedDocuments: [], deadlines: [], procedures: [], originals: [], audit: [], backups: [],
        feesEnabled: false, feesHasPin: false,
      };
    }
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
      cases: [...inScope.cases].sort((a, b) => a.id - b.id),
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
      audit: office.isOwner ? await mergedAudit(office.ownerId, ws) : [],
      backups: office.isOwner ? await mergedBackupList(office.ownerId, ws) : [],
      // الأتعاب: غير علم التفعيل لمول المكتب؛ المبالغ ما كتخرجش من هنا أبداً.
      feesEnabled: office.isOwner ? !!ws.fees?.enabled : false,
      feesHasPin: office.isOwner ? !!ws.fees?.pinHash : false,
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
    const account = await createAccount({ name, username, password, profession, role: 'member', status: 'active' });
    if (invite.team_role === 'entry') {
      // كود دخول من المدير: الحساب كيتفعل نيشان بلا ما يدخل لفريق حتى مكتب.
      await store.deleteOfficeInvite(hash); // كود واحد لاستعمال واحد
      return { ok: true };
    }
    await redeemInvite(account, inviteCode);
    return { ok: true, joinedOffice: true };
  },

  /* ---------- المكتب والفريق ---------- */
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
     مختلف، استعمال واحد، كيسالي في دقيقة وحدة (60 ثانية)، وملي
     يتصايب كود جديد الأكواد القديمة اللي ما تستعملاتش كتلغى نيشان.
     كيتخزن غير الهاش ديالو. */
  async adminCreateEntryCode(args, ctx) {
    const account = await requireAdmin(args, ctx);
    await store.deleteEntryCodes(account.id);
    const part = () => crypto.randomBytes(3).toString('hex').toUpperCase();
    const code = `DALIL-${part()}-${part()}`;
    const expiresAt = Date.now() + 60 * 1000;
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
    const member = await store.byId(memberId);
    await store.removeOfficeMember(account.id, memberId);
    // الجلسات ديالو كتسد نيشان: التوكن اللي عندو ما يبقاش خدام.
    await store.deleteAccountSessions(memberId);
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
    const { account } = await requireOfficeOwner(args, ctx);
    await store.setOfficeMemberRole(account.id, memberId, teamRole);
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
      const failed = (account.failed_attempts || 0) + 1;
      await store.updateAccount(account.id, {
        failed_attempts: failed >= MAX_FAILED ? 0 : failed,
        locked_until: failed >= MAX_FAILED ? Date.now() + LOCKOUT_MS : lockedUntil,
      });
      fail('اسم الدخول ولا كلمة السر غالطين', 401);
    }
    if (account.status === 'pending') {
      fail('حسابك باقي كيتسنى موافقة المدير، ملي يوافق غادي تقدر تدخل');
    }
    if (account.status === 'disabled') fail('هاد الحساب موقف، هضر مع المدير');
    if (account.totp_enabled && !checkTotp(account.totp_secret, args.totp)) {
      fail('خاص كود التيليفون: دخل الكود ديال 6 أرقام من تطبيق المصادقة', 401);
    }
    await store.updateAccount(account.id, {
      failed_attempts: 0, locked_until: null, last_login_at: Date.now(),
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
    const { ownerId } = await requireOfficeOwner(args, ctx);
    const pin = typeof args.pin === 'string' ? args.pin : '';
    const ws = await loadWs(ownerId);
    const fees = ws.fees;
    if (!fees.pinHash) fail('الأتعاب باقي ما تفعلاتش');
    if (fees.lockedUntil && fees.lockedUntil > Date.now()) {
      fail('محاولات كثيرة غالطة في رمز الأتعاب، تسنى شوية وعاود');
    }
    if (!/^\d{4,8}$/.test(pin) || !checkPass(pin, fees.pinHash)) {
      fees.failed = (fees.failed || 0) + 1;
      if (fees.failed >= MAX_FAILED) { fees.failed = 0; fees.lockedUntil = Date.now() + LOCKOUT_MS; }
      await store.saveWorkspace(ownerId, ws);
      fail('رمز الأتعاب غالط', 401);
    }
    if (fees.failed || fees.lockedUntil) {
      fees.failed = 0; fees.lockedUntil = null;
      await store.saveWorkspace(ownerId, ws);
    }
    return { enabled: !!fees.enabled, entries: fees.entries, expenses: fees.expenses || [], clientFunds: fees.clientFunds || [] };
  },

  async feesSetup(args, ctx) {
    // أول تفعيل: PIN جديد. تبديل PIN: خاص القديم.
    const { ownerId } = await requireOfficeOwner(args, ctx);
    const pin = typeof args.pin === 'string' ? args.pin : '';
    if (!/^\d{4,8}$/.test(pin)) fail('رمز الأتعاب خاصو يكون من 4 حتى 8 ديال الأرقام');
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
    const { ownerId } = await requireOfficeOwner(args, ctx);
    const pin = typeof args.pin === 'string' ? args.pin : '';
    return mutateWs(ownerId, (ws) => {
      if (!ws.fees.pinHash) fail('فعل الأتعاب أولا برمز خاص بيها');
      if (!checkPass(pin, ws.fees.pinHash)) fail('رمز الأتعاب غالط', 401);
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
    const { ownerId } = await requireOfficeOwner(args, ctx);
    const pin = typeof args.pin === 'string' ? args.pin : '';
    return mutateWs(ownerId, (ws) => {
      if (!ws.fees.enabled || !checkPass(pin, ws.fees.pinHash)) fail('رمز الأتعاب غالط', 401);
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
    const { ownerId } = await requireOfficeOwner(args, ctx);
    const pin = typeof args.pin === 'string' ? args.pin : '';
    return mutateWs(ownerId, (ws) => {
      if (!ws.fees.enabled || !checkPass(pin, ws.fees.pinHash)) fail('رمز الأتعاب غالط', 401);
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
    const { ownerId } = await requireOfficeOwner(args, ctx);
    const pin = typeof args.pin === 'string' ? args.pin : '';
    return mutateWs(ownerId, (ws) => {
      if (!ws.fees.enabled || !checkPass(pin, ws.fees.pinHash)) fail('رمز الأتعاب غالط', 401);
      const entry = ws.fees.entries.find((e) => e.id === entryId);
      if (!entry) fail('هاد الأتعاب ما كايناش');
      entry.payments = entry.payments.filter((pay) => pay.id !== paymentId);
      return { ok: true, entries: ws.fees.entries, expenses: ws.fees.expenses || [], clientFunds: ws.fees.clientFunds || [] };
    });
  },

  async feesDeleteEntry(args, ctx) {
    const entryId = idField(args, 'entryId');
    const { ownerId } = await requireOfficeOwner(args, ctx);
    const pin = typeof args.pin === 'string' ? args.pin : '';
    return mutateWs(ownerId, (ws) => {
      if (!ws.fees.enabled || !checkPass(pin, ws.fees.pinHash)) fail('رمز الأتعاب غالط', 401);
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
    const tempPassword = `Tmp-${part()}-${part()}`;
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
    return mutateWs(ownerId, (ws) => {
      if (id) { guardClient(ws, office, account, id);
        Object.assign(ownClient(ws, id), values);
        audit(ws, account, office, 'بدل', 'موكّل', id, values.name); return { id }; }
      const newId = ws.nextIds.clients++;
      ws.clients.push({ id: newId, ...values });
      audit(ws, account, office, 'زاد', 'موكّل', newId, values.name);
      return { id: newId };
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
    const assignedArg = args.assignedToId === undefined
      ? undefined : idField(args, 'assignedToId', { nullable: true });
    if (assignedArg && !office.members.some((m) => m.id === assignedArg)) {
      fail('هاد العضو ما كاينش في فريق المكتب');
    }
    return mutateWs(ownerId, (ws) => {
      ownClient(ws, values.clientId);
      if (id) {
        guardCase(ws, office, account, id);
        const row = ownCase(ws, id);
        Object.assign(row, values);
        // الإسناد قرار مول المكتب وحدو؛ الكاتب ما يعاودش يسند راسو ولا غيرو.
        if (office.isOwner && assignedArg !== undefined) row.assignedToId = assignedArg;
        audit(ws, account, office, 'بدل', 'ملف', id, values.subject); return { id };
      }
      const newId = ws.nextIds.cases++;
      ws.cases.push({ id: newId, ...values, updates: [], shareToken: '', archived: false, archivedAt: null,
        // الكاتب ملي يصايب ملف كيتسند ليه نيشان باش يقدر يخدم عليه.
        assignedToId: isRestricted(office) ? account.id
          : office.isOwner && assignedArg !== undefined ? assignedArg : null });
      audit(ws, account, office, 'زاد', 'ملف', newId, values.subject);
      return { id: newId };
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
    if (nextSessionDate && !/^\d{4}-\d{2}-\d{2}$/.test(nextSessionDate)) fail('خاص تاريخ الجلسة الجاية يكون صحيح');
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
    const { account, office, ownerId } = await requireOffice(args, ctx);
    if (mode === 'revoke') {
      await mutateWs(ownerId, (ws) => {
        guardCase(ws, office, account, caseId);
        ownCase(ws, caseId).shareToken = '';
        audit(ws, account, office, 'لغى رابط الموكّل', 'ملف', caseId, '');
        return { ok: true };
      });
      await store.deleteCaseShares(ownerId, [caseId]);
      return { ok: true, token: '' };
    }
    const token = crypto.randomBytes(32).toString('base64url');
    await mutateWs(ownerId, (ws) => {
      guardCase(ws, office, account, caseId);
      ownCase(ws, caseId).shareToken = token;
      audit(ws, account, office, 'صايب رابط الموكّل', 'ملف', caseId, '');
      return { ok: true };
    });
    await store.setCaseShare(sha(token), ownerId, caseId);
    return { ok: true, token };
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
    return mutateWs(ownerId, (ws) => {
      guardCase(ws, office, account, values.caseId);
      if (id) guardCase(ws, office, account,
        own(ws.sessions, id, 'هاد الجلسة ما كايناش في حسابك').caseId);
      ownCase(ws, values.caseId);
      audit(ws, account, office, id ? 'بدل' : 'زاد', 'جلسة', id, values.date);
      if (id) {
        Object.assign(own(ws.sessions, id, 'هاد الجلسة ما كايناش في حسابك'), values);
        return { id };
      }
      const newId = ws.nextIds.sessions++;
      ws.sessions.push({ id: newId, ...values });
      return { id: newId };
    });
  },

  async deleteSession(args, ctx) {
    const id = idField(args, 'id');
    const { account, office, ownerId } = await requireOffice(args, ctx);
    return mutateWs(ownerId, (ws) => {
      guardCase(ws, office, account,
        own(ws.sessions, id, 'هاد الجلسة ما كايناش في حسابك').caseId);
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
        Object.assign(task, values);
        if (!values.done) { task.doneById = null; task.doneAt = null; task.doneNote = ''; }
        return { id };
      }
      const newId = ws.nextIds.tasks++;
      ws.tasks.push({ id: newId, ...values, createdById: account.id,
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
      task.done = done;
      task.doneById = done ? account.id : null;
      task.doneAt = done ? Date.now() : null;
      task.doneNote = done ? doneNote : '';
      return { ok: true };
    });
  },

  async deleteTask(args, ctx) {
    const id = idField(args, 'id');
    const { account, office, ownerId } = await requireOffice(args, ctx);
    return mutateWs(ownerId, (ws) => {
      const task = own(ws.tasks, id, 'هاد المهمة ما كايناش في حسابك');
      if (task.caseId) guardCase(ws, office, account, task.caseId);
      if (!office.isOwner && task.createdById !== account.id) {
        fail('غير مول المكتب ولا اللي كتب المهمة يقدر يحيدها', 403);
      }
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
      category: strField(args, 'category', { max: 60, def: 'وثيقة' }),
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

    const { account, office, ownerId } = await requireOffice(args, ctx);
    return mutateWs(ownerId, (ws) => {
      if (p.caseId) guardCase(ws, office, account, p.caseId);
      else if (p.clientId && !p.newCaseSubject) guardClient(ws, office, account, p.clientId);
      let clientId = p.clientId;
      if (clientId) {
        ownClient(ws, clientId);
      } else {
        const name = [p.newClientFirstName, p.newClientLastName].filter(Boolean).join(' ').trim();
        if (!name) fail('خاص تختار الموكّل ولا تكتب الاسم والاسم العائلي ديالو');
        clientId = ws.nextIds.clients++;
        ws.clients.push({
          id: clientId, name, firstName: p.newClientFirstName, lastName: p.newClientLastName,
          phone: p.newClientPhone, cin: p.newClientCin, address: '', notes: '', clientType: 'person', ice: '', email: '',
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
        title: p.title || p.category || 'وثيقة',
        category: p.category || 'وثيقة',
        contentType: p.mimeType, fileName: p.fileName, sizeBytes: bytes.length,
        notes: p.notes, archiveYear: p.archiveYear,
        uploadedById: account.id, uploadedByName: account.name,
        dataBase64, createdAt: Date.now(),
      });
      return { id, clientId, caseId };
    });
  },

  async updateClientFile(args, ctx) {
    const id = idField(args, 'id');
    const values = {
      clientId: idField(args, 'clientId'),
      caseId: idField(args, 'caseId', { nullable: true }),
      title: strField(args, 'title', { min: 1, max: 160, minMsg: 'خاص عنوان الوثيقة' }),
      category: strField(args, 'category', { max: 60, def: 'وثيقة' }) || 'وثيقة',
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
    return mutateWs(ownerId, (ws) => {
      if (values.clientId) ownClient(ws, values.clientId);
      if (values.caseId) ownCase(ws, values.caseId);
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
      return { id: newId };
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
      note: strField(args, 'note', { max: 500, def: '' }),
      confirmed: boolField(args, 'confirmed', false),
    };
    if (!values.confirmed) fail('خاص المحامي يأكد تاريخ الأجل بنفسو قبل ما يتسجل');
    const { account, office, ownerId } = await requireOffice(args, ctx);
    return mutateWs(ownerId, (ws) => {
      guardCase(ws, office, account, values.caseId);
      if (id) guardCase(ws, office, account,
        own(ws.deadlines, id, 'هاد الأجل ما كاينش').caseId);
      ownCase(ws, values.caseId);
      if (id) {
        const d = own(ws.deadlines, id, 'هاد الأجل ما كاينش');
        Object.assign(d, values);
        audit(ws, account, office, 'بدل', 'أجل', id, `${values.kind} ${values.date}`);
        return { id };
      }
      const newId = ws.nextIds.deadlines++;
      ws.deadlines.push({ id: newId, ...values, done: false, doneAt: null, doneById: null,
        createdById: account.id, createdAt: Date.now() });
      audit(ws, account, office, 'زاد', 'أجل', newId, `${values.kind} ${values.date}`);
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
      d.done = done; d.doneAt = done ? Date.now() : null; d.doneById = done ? account.id : null;
      audit(ws, account, office, done ? 'علم الأجل تدار' : 'رجع الأجل', 'أجل', id, `${d.kind} ${d.date}`);
      return { ok: true };
    });
  },
  async deleteDeadline(args, ctx) {
    const id = idField(args, 'id');
    const { account, office, ownerId } = await requireOfficeOwner(args, ctx);
    return mutateWs(ownerId, (ws) => {
      own(ws.deadlines, id, 'هاد الأجل ما كاينش');
      audit(ws, account, office, 'مسح', 'أجل', id, '');
      ws.deadlines = ws.deadlines.filter((d) => d.id !== id);
      return { ok: true };
    });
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
    if (values.date && !/^\d{4}-\d{2}-\d{2}$/.test(values.date)) fail('خاص التاريخ يكون صحيح');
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
    const { ownerId } = await requireOfficeOwner(args, ctx);
    const pin = typeof args.pin === 'string' ? args.pin : '';
    return mutateWs(ownerId, (ws) => {
      if (!ws.fees.enabled || !checkPass(pin, ws.fees.pinHash)) fail('رمز الأتعاب غالط', 401);
      ownCase(ws, caseId);
      if (!Array.isArray(ws.fees.expenses)) ws.fees.expenses = [];
      ws.fees.expenses.push({ id: ws.nextIds.feeExpenses++, caseId, date, kind,
        amount: Math.round(amount * 100) / 100, note });
      return { ok: true, entries: ws.fees.entries, expenses: ws.fees.expenses, clientFunds: ws.fees.clientFunds || [] };
    });
  },
  async feesDeleteExpense(args, ctx) {
    const id = idField(args, 'id');
    const { ownerId } = await requireOfficeOwner(args, ctx);
    const pin = typeof args.pin === 'string' ? args.pin : '';
    return mutateWs(ownerId, (ws) => {
      if (!ws.fees.enabled || !checkPass(pin, ws.fees.pinHash)) fail('رمز الأتعاب غالط', 401);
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
    const { ownerId } = await requireOfficeOwner(args, ctx);
    const pin = typeof args.pin === 'string' ? args.pin : '';
    return mutateWs(ownerId, (ws) => {
      if (!ws.fees.enabled || !checkPass(pin, ws.fees.pinHash)) fail('رمز الأتعاب غالط', 401);
      ownCase(ws, caseId);
      if (!Array.isArray(ws.fees.clientFunds)) ws.fees.clientFunds = [];
      ws.fees.clientFunds.push({ id: ws.nextIds.clientFunds++, caseId, date, direction,
        amount: Math.round(amount * 100) / 100, note });
      return { ok: true, entries: ws.fees.entries, expenses: ws.fees.expenses || [], clientFunds: ws.fees.clientFunds };
    });
  },
  async feesDeleteClientFund(args, ctx) {
    const id = idField(args, 'id');
    const { ownerId } = await requireOfficeOwner(args, ctx);
    const pin = typeof args.pin === 'string' ? args.pin : '';
    return mutateWs(ownerId, (ws) => {
      if (!ws.fees.enabled || !checkPass(pin, ws.fees.pinHash)) fail('رمز الأتعاب غالط', 401);
      ws.fees.clientFunds = (ws.fees.clientFunds || []).filter((e) => e.id !== id);
      return { ok: true, entries: ws.fees.entries, expenses: ws.fees.expenses || [], clientFunds: ws.fees.clientFunds };
    });
  },

  /* ---------- الكود الثاني TOTP ---------- */
  async totpSetup(args, ctx) {
    const account = await requireAccount(args, ctx);
    const password = typeof args.password === 'string' ? args.password : '';
    if (!checkPass(password, account.password_hash)) fail('كلمة السر غالطة', 401);
    const secret = base32Encode(crypto.randomBytes(20));
    await store.updateAccount(account.id, { totp_secret: secret, totp_enabled: false });
    return { secret, otpauth: `otpauth://totp/${encodeURIComponent('دليل المحامي')}:${encodeURIComponent(account.username)}?secret=${secret}&issuer=${encodeURIComponent('دليل المحامي والكتّاب')}` };
  },
  async totpConfirm(args, ctx) {
    const account = await requireAccount(args, ctx);
    if (!account.totp_secret) fail('بدا إعداد الكود الثاني أولا');
    if (!checkTotp(account.totp_secret, args.code)) fail('الكود غالط، عاود من تطبيق المصادقة', 401);
    await store.updateAccount(account.id, { totp_enabled: true });
    return { ok: true };
  },
  async totpDisable(args, ctx) {
    const account = await requireAccount(args, ctx);
    const password = typeof args.password === 'string' ? args.password : '';
    if (!checkPass(password, account.password_hash)) fail('كلمة السر غالطة', 401);
    if (account.totp_enabled && !checkTotp(account.totp_secret, args.code)) {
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
    const ws = await loadWs(ownerId);
    const pin = typeof args.pin === 'string' ? args.pin : '';
    const includeFees = ws.fees.pinHash ? checkPass(pin, ws.fees.pinHash) : true;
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
  return {
    cookieToken: cookieTokenOf(req),
    setCookie(token) {
      res.setHeader('Set-Cookie',
        `session=${token}; HttpOnly; Path=/; Max-Age=${60 * 60 * 24 * 365}; SameSite=Lax${secure ? '; Secure' : ''}`);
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
    if (!b.name || !b.username || !b.password || String(b.password).length < 6) {
      return send(res, 400, { error: 'عمر الاسم واسم الدخول وكلمة سر من 6 حروف على الأقل' });
    }
    const acc = await createAccount({
      name: String(b.name), username: String(b.username), password: String(b.password),
      profession: 'clerk', role: 'admin', status: 'active',
    });
    ctx.setCookie(await store.createSession(acc.id));
    return send(res, 200, { ok: true });
  }
  if (p === '/api/register' && req.method === 'POST') {
    const b = await readBody(req);
    if (!b.name || !b.username || !b.password || String(b.password).length < 6) {
      return send(res, 400, { error: 'عمر كلشي وكلمة سر من 6 حروف على الأقل' });
    }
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
    const b = await readBody(req);
    const u = await store.byUsername(String(b.username || ''));
    if (!u) return send(res, 401, { error: 'اسم الدخول ولا كلمة السر غلط' });
    const lockedUntil = toMs(u.locked_until);
    if (lockedUntil && lockedUntil > Date.now()) {
      return send(res, 429, { error: 'محاولات كثيرة غالطة، تسنى شوية وعاود' });
    }
    if (!checkPass(String(b.password || ''), u.password_hash)) {
      const failed = (u.failed_attempts || 0) + 1;
      await store.updateAccount(u.id, {
        failed_attempts: failed >= MAX_FAILED ? 0 : failed,
        locked_until: failed >= MAX_FAILED ? Date.now() + LOCKOUT_MS : lockedUntil,
      });
      return send(res, 401, { error: 'اسم الدخول ولا كلمة السر غلط' });
    }
    if (u.status === 'pending') return send(res, 403, { error: 'الحساب باقي كيتسنى موافقة المدير' });
    if (u.status === 'disabled') return send(res, 403, { error: 'الحساب محبوس، تواصل مع المدير' });
    await store.updateAccount(u.id, {
      failed_attempts: 0, locked_until: null, last_login_at: Date.now(),
    });
    ctx.setCookie(await store.createSession(u.id));
    return send(res, 200, { ok: true, me: publicUser(u) });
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
  const meOffice = await officeOf(me); // العضو كيخدم على مكتب مول الفريق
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
          const newId = ws.nextIds.clients++;
          ws.clients.push({
            id: newId, name: str(b.name), firstName: str(b.firstName), lastName: str(b.lastName),
            phone: str(b.phone), cin: str(b.cin), address: str(b.address), notes: str(b.notes),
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
            if (b.clientId !== undefined) c.clientId = intOrNull(b.clientId) || c.clientId;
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
          const newId = ws.nextIds.cases++;
          ws.cases.push({
            id: newId, clientId: intOrNull(b.clientId) || 0,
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
        if (b.clientId) guardClient(ws, meOffice, me, intOrNull(b.clientId) || 0);
        const newId = ws.nextIds.files++;
        ws.files.push({
          id: newId, clientId: intOrNull(b.clientId) || 0, caseId: null,
          title: str(b.name) || 'وثيقة', category: 'وثيقة',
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
    if (p === '/api/cron/daily-backup') {
      // Vercel Cron كل نهار مع 02:00 UTC. إلا CRON_SECRET مضبوط في
      // إعدادات Vercel، خاص Authorization: Bearer بنفس السر (Vercel
      // كيصيفطو بوحدو). مول المكتب خاصو يضبطو بنفسو في Vercel.
      const secret = process.env.CRON_SECRET;
      if (secret && req.headers.authorization !== `Bearer ${secret}`) {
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
      if (!share) return send(res, 404, { error: 'هاد الرابط ما خدامش ولا تلغى' });
      const owner = await store.byId(share.accountId);
      if (!owner || owner.status !== 'active') return send(res, 404, { error: 'هاد الرابط ما خدامش' });
      const ws = await loadWs(share.accountId);
      const c = ws.cases.find((x) => x.id === share.caseId);
      if (!c || c.shareToken !== token) return send(res, 404, { error: 'هاد الرابط ما خدامش ولا تلغى' });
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
        officeName: owner.name,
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
