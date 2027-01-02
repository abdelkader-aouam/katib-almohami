// اختبارات الآجال والتنبيهات 2.8.6 + Web Push بمحاكاة (mocks).
import { spawn } from "node:child_process";
import { readFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import net from "node:net";
import assert from "node:assert";
import crypto from "node:crypto";
import { createRequire } from "node:module";

let n = 0;
const ok = (c, m) => { assert(c, m); n++; };

/* فحص ثابت: الألوان، مركز التنبيهات، Push، الكرون، النسخة */
const app = readFileSync("client/src/App.tsx", "utf8");
const apiSrc = readFileSync("api/index.js", "utf8");
const sw = readFileSync("public/sw.js", "utf8");
ok(app.includes('data-deadline-tone') && app.includes('"red"') && app.includes('"orange"') && app.includes('"green"'),
  "deadline colours green/orange/red in UI");
ok(app.includes("بقات 24 ساعة ولا قل") && app.includes("بقات 48 ساعة ولا قل") && app.includes("فات الأجل!"),
  "stage labels in UI");
ok(app.includes("مركز التنبيهات") && app.includes("فعل الإشعارات باش توصلك والتطبيق مسدود"),
  "notification centre + Darija permission prompt");
ok(app.includes("pushManager.subscribe") && app.includes("عارف أنه فايت"),
  "web push subscribe + past warning confirm in UI");
ok(app.includes("علاش تبدل الأجل؟") && app.includes("أنا الأستاذ، تعاملت معاه"),
  "change reason + lawyer handles overdue in UI");
ok(sw.includes("addEventListener('push'") && sw.includes("showNotification") &&
   sw.includes("notificationclick"), "service worker push handler");
ok(apiSrc.includes("VAPID_PUBLIC_KEY") && apiSrc.includes("VAPID_PRIVATE_KEY") &&
   apiSrc.includes("pushProviders") && apiSrc.includes("fcm-not-configured"),
  "VAPID env + provider abstraction with FCM placeholder");
ok(!/VAPID_PRIVATE_KEY\s*=\s*['"][A-Za-z0-9_-]{20,}/.test(apiSrc), "no private VAPID key in code");
const vercel = JSON.parse(readFileSync("vercel.json", "utf8"));
ok(vercel.crons.some((c) => c.path === "/api/cron/deadline-alerts"), "deadline alerts cron configured");
ok(JSON.parse(readFileSync("package.json", "utf8")).version === "2.8.9", "version 2.8.9");
const vj = JSON.parse(readFileSync("public/version.json", "utf8"));
ok(vj.versionName === "2.8.9" && vj.versionCode === 22, "version.json 2.8.9 code stays 22");

/* مفاتيح VAPID للتجربة فقط (كتولد هنا، ما كتتسجل حتى بلاصة) */
function genVapid() {
  const { privateKey } = crypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const j = privateKey.export({ format: "jwk" });
  const pub = Buffer.concat([Buffer.from([4]),
    Buffer.from(j.x, "base64url"), Buffer.from(j.y, "base64url")]);
  return { publicKey: pub.toString("base64url"), privateKey: j.d };
}
const vapid = genVapid();
process.env.VAPID_PUBLIC_KEY = vapid.publicKey;
process.env.VAPID_PRIVATE_KEY = vapid.privateKey;
process.env.VAPID_SUBJECT = "mailto:test@example.com";
delete process.env.DATABASE_URL;
const unitDir = mkdtempSync(join(tmpdir(), "baron-push-unit-"));
process.env.LOCAL_DATA_FILE = join(unitDir, "local.json");
const require2 = createRequire(import.meta.url);
const apiMod = require2("../api/index.js");
const T = apiMod._test;

/* توقيت الدار البيضاء: التحويل والمراحل */
const in23h = Date.now() + 23 * 3600e3;
function casaParts(ms) {
  const fmt = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Africa/Casablanca", year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  });
  const p = {};
  for (const part of fmt.formatToParts(new Date(ms))) p[part.type] = part.value;
  return { date: `${p.year}-${p.month}-${p.day}`,
    time: `${String(+p.hour % 24).padStart(2, "0")}:${p.minute}` };
}
const p23 = casaParts(in23h);
ok(Math.abs(T.casablancaToUtcMs(p23.date, p23.time) - in23h) < 120e3,
  "Casablanca date+time converts to correct UTC instant");
ok(T.deadlineStageOf(in23h).key === "24h", "23h -> 24h stage (red)");
ok(T.deadlineStageOf(Date.now() + 47 * 3600e3).key === "48h", "47h -> 48h stage (orange)");
ok(T.deadlineStageOf(Date.now() + 6 * 24 * 3600e3).key === "7d", "6d -> 7d stage");
ok(T.deadlineStageOf(Date.now() + 30 * 24 * 3600e3) === null, "30d -> no stage yet");
ok(T.deadlineStageOf(Date.now() - 3600e3).key === "overdue", "past -> overdue");

/* Web Push: تشفير + JWT + إرسال بمحاكاة + تنظيف الميت */
const ua = crypto.createECDH("prime256v1"); ua.generateKeys();
const sub = {
  endpoint: "https://fcm.googleapis.com/fcm/send/sub1", provider: "webpush",
  keys: { p256dh: ua.getPublicKey().toString("base64url"),
    auth: crypto.randomBytes(16).toString("base64url") },
};
await T.store.upsertPushSubscription(777, "webpush", sub.endpoint, sub.keys, "test");
let captured = null;
const row = { recipientId: 777, title: "أجل استئناف — موكّل مثال",
  body: "بقات 24 ساعة ولا قل", dedupKey: "deadline:1:24h:777",
  stage: "24h", kind: "deadline", pushSentAt: null };
const dispatch1 = await T.dispatchPushForNotifications([row], async (url, opts) => {
  captured = { url, opts };
  return { status: 201 };
});
ok(dispatch1.sent === 1 && row.pushSentAt, "push dispatch sent via mock fetch");
ok(captured.opts.headers["Content-Encoding"] === "aes128gcm", "aes128gcm encoding header");
ok(/^vapid t=[^,]+, k=/.test(captured.opts.headers.Authorization), "VAPID authorization header");
/* فك التشفير بحال المتصفح باش نتأكدو الحمولة صحيحة */
{
  const body = Buffer.from(captured.opts.body);
  const salt = body.subarray(0, 16);
  const idlen = body[20];
  const asPublic = body.subarray(21, 21 + idlen);
  const cipherText = body.subarray(21 + idlen);
  const shared = ua.computeSecret(asPublic);
  const auth = Buffer.from(sub.keys.auth, "base64url");
  const prkKey = crypto.createHmac("sha256", auth).update(shared).digest();
  const expand = (prk, info, len) => {
    const out = []; let t = Buffer.alloc(0);
    for (let i = 1; Buffer.concat(out).length < len; i++) {
      t = crypto.createHmac("sha256", prk)
        .update(Buffer.concat([t, info, Buffer.from([i])])).digest();
      out.push(t);
    }
    return Buffer.concat(out).subarray(0, len);
  };
  const ikm = expand(prkKey, Buffer.concat([
    Buffer.from("WebPush: info\0"), ua.getPublicKey(), asPublic]), 32);
  const prk = crypto.createHmac("sha256", salt).update(ikm).digest();
  const cek = expand(prk, Buffer.from("Content-Encoding: aes128gcm\0"), 16);
  const nonce = expand(prk, Buffer.from("Content-Encoding: nonce\0"), 12);
  const decipher = crypto.createDecipheriv("aes-128-gcm", cek, nonce);
  decipher.setAuthTag(cipherText.subarray(cipherText.length - 16));
  const plain = Buffer.concat([
    decipher.update(cipherText.subarray(0, cipherText.length - 16)), decipher.final()]);
  const payload = JSON.parse(plain.subarray(0, plain.length - 1).toString("utf8"));
  ok(payload.title === row.title && payload.stage === "24h", "push payload decrypts to alert");
}
const dispatch2 = await T.dispatchPushForNotifications(
  [{ ...row, pushSentAt: null }], async () => ({ status: 410 }));
ok(dispatch2.cleaned === 1, "dead subscription (410) cleaned");
ok((await T.store.listPushSubscriptions(777)).length === 0, "dead subscription removed from store");

/* سيرفر محلي: سيناريو كامل بحسابات وهمية */
const port = await new Promise((resolve) => {
  const srv = net.createServer();
  srv.listen(0, "127.0.0.1", () => { const p = srv.address().port; srv.close(() => resolve(p)); });
});
const dataFile = join(mkdtempSync(join(tmpdir(), "baron-deadlines-")), "local.json");
const env = { ...process.env, PORT: String(port), LOCAL_DATA_FILE: dataFile,
  CRON_SECRET: "test-secret" };
delete env.DATABASE_URL;
const server = spawn("node", ["server.js"], { env, stdio: ["ignore", "pipe", "pipe"] });
let serverLog = "";
server.stdout.on("data", (d) => { serverLog += d; });
server.stderr.on("data", (d) => { serverLog += d; });
const base = `http://127.0.0.1:${port}`;
async function call(action, args = {}, token = "") {
  const res = await fetch(`${base}/api/actions`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action, args: { ...args, token } }),
  });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}
async function must(action, args, token) {
  const r = await call(action, args, token);
  assert(r.status === 200, `${action} -> ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
}
try {
  for (let i = 0; i < 50; i++) {
    try { const r = await call("getAll"); if (r.status === 200) break; } catch { /* */ }
    await new Promise((r) => setTimeout(r, 200));
  }
  const owner = (await must("setupFirstAdmin", {
    name: "أستاذ مثال", username: "owner.dl", password: "Pass1234", profession: "lawyer",
  })).token;
  const client = (await must("saveClient", { id: null, firstName: "موكّل", lastName: "مثال" }, owner)).id;
  const clerkId = (await must("officeCreateMember", {
    name: "كاتب مثال", username: "clerk.dl", password: "Pass1234", teamRole: "clerk",
  }, owner)).id;
  const clerk = (await must("login", { username: "clerk.dl", password: "Pass1234" })).token;

  /* أجل ملف بعد 23 ساعة: أحمر + تنبيه للأستاذ والكاتب المسند */
  const caseId = (await must("saveCase", {
    id: null, clientId: client, subject: "ملف الأجل القريب",
    deadlineDate: p23.date, deadlineTime: p23.time, assignedToId: clerkId,
  }, owner)).id;
  const ownerAll = await must("getAll", {}, owner);
  const caseRow = ownerAll.cases.find((c) => c.id === caseId);
  ok(caseRow.deadlineDate === p23.date && caseRow.deadlineTime === p23.time,
    "case deadline date+time saved");
  const owner24 = ownerAll.notifications.filter((x) => x.kind === "case" && x.stage === "24h");
  ok(owner24.length === 1, "23h case deadline alert generated for lawyer (24h stage)");
  const clerkAll = await must("getAll", {}, clerk);
  ok(clerkAll.notifications.some((x) => x.kind === "case" && x.stage === "24h"),
    "assigned clerk got the 24h alert");
  const ownerAll2 = await must("getAll", {}, owner);
  ok(ownerAll2.notifications.filter((x) => x.kind === "case").length === 1,
    "alerts deduplicated on re-open");

  /* مراحل 7 أيام و48 ساعة */
  const p6d = casaParts(Date.now() + 6 * 24 * 3600e3);
  const p47 = casaParts(Date.now() + 47 * 3600e3);
  await must("saveDeadline", { id: null, caseId, kind: "استئناف",
    date: p6d.date, time: p6d.time, confirmed: true }, owner);
  await must("saveDeadline", { id: null, caseId, kind: "تعرض",
    date: p47.date, time: p47.time, confirmed: true }, owner);
  const stages = (await must("getAll", {}, owner)).notifications
    .filter((x) => x.kind === "deadline").map((x) => x.stage).sort();
  ok(stages.includes("7d") && stages.includes("48h"), `7d+48h stages generated (${stages})`);

  /* الأجل الفايت بلا تأكيد مرفوض، بالتأكيد مقبول */
  const pPast = casaParts(Date.now() - 2 * 3600e3);
  ok((await call("saveDeadline", { id: null, caseId, kind: "نقض",
    date: pPast.date, time: pPast.time, confirmed: true }, owner)).status !== 200,
    "past deadline without warning confirmation rejected");
  const overdueId = (await must("saveDeadline", { id: null, caseId, kind: "نقض",
    date: pPast.date, time: pPast.time, confirmed: true, confirmedPast: true }, owner)).id;
  ok(!!overdueId, "past deadline with explicit confirmation saved");
  ok((await call("saveCase", { id: null, clientId: client, subject: "ملف فايت",
    deadlineDate: pPast.date, deadlineTime: pPast.time }, owner)).status !== 200,
    "past case deadline without confirmation rejected");
  ok((await call("saveSession", { id: null, caseId, date: pPast.date, time: pPast.time }, owner)).status !== 200,
    "past session without confirmation rejected");
  ok((await call("saveSession", { id: null, caseId, date: p6d.date }, owner)).status !== 200,
    "session without clear time rejected");

  /* الفايت: الكاتب ما يسدوش، الأستاذ بوحدو يتعامل معاه */
  const ownerOver = await must("getAll", {}, owner);
  ok(ownerOver.notifications.some((x) => x.kind === "deadline" && x.stage === "overdue"),
    "overdue alert generated");
  ok((await call("toggleDeadline", { id: overdueId, done: true }, clerk)).status === 403,
    "clerk cannot dismiss overdue deadline 403");
  ok((await call("handleOverdue", { kind: "deadline", sourceId: overdueId, mode: "close" }, clerk)).status === 403,
    "clerk handleOverdue 403");
  const stillRed = (await must("getAll", {}, owner)).deadlines.find((d) => d.id === overdueId);
  ok(!stillRed.done && !stillRed.handledAt, "overdue stays open/red until lawyer handles");
  await must("handleOverdue", { kind: "deadline", sourceId: overdueId,
    mode: "acknowledge", note: "تدار الطعن" }, owner);
  const handled = (await must("getAll", {}, owner)).deadlines.find((d) => d.id === overdueId);
  ok(!!handled.handledAt && handled.handledById, "lawyer handled overdue himself");

  /* تبديل الأجل: بلا سبب مرفوض، بسبب يتسجل قبل/بعد/علاش */
  const dl = (await must("getAll", {}, owner)).deadlines.find((d) => d.kind === "استئناف");
  const pNew = casaParts(Date.now() + 10 * 24 * 3600e3);
  ok((await call("saveDeadline", { id: dl.id, caseId, kind: "استئناف",
    date: pNew.date, time: pNew.time, confirmed: true }, owner)).status !== 200,
    "deadline change without reason rejected");
  await must("saveDeadline", { id: dl.id, caseId, kind: "استئناف",
    date: pNew.date, time: pNew.time, confirmed: true,
    changeReason: "تأجل بقرار المحكمة" }, owner);
  const audit = (await must("auditList", {}, owner)).audit;
  const change = audit.find((a) => a.entity === "أجل" && a.entityId === dl.id &&
    a.before && a.after && a.detail.includes("علاش: تأجل بقرار المحكمة"));
  ok(!!change, "deadline change audit entry with before/after/why");
  ok(change.before.date === p6d.date && change.after.date === pNew.date,
    "audit diff shows old -> new deadline date");
  ok(audit.some((a) => a.action.includes("تعامل مع أجل فايت")), "handle overdue audit-logged");

  /* الحذف بلا سبب مرفوض، بسبب يتسجل */
  ok((await call("deleteDeadline", { id: dl.id }, owner)).status !== 200,
    "deadline delete without reason rejected");
  await must("deleteDeadline", { id: dl.id, reason: "تسجل بالغلط" }, owner);
  const audit2 = (await must("auditList", {}, owner)).audit;
  ok(audit2.some((a) => a.entity === "أجل" && a.entityId === dl.id &&
    a.action === "مسح" && a.detail.includes("علاش: تسجل بالغلط")),
    "deadline removal audit-logged with why");

  /* Push subscribe + كرون الآجال */
  const cfg = await must("pushConfig", {}, owner);
  ok(cfg.configured && cfg.publicKey === vapid.publicKey, "pushConfig returns public key only");
  await must("pushSubscribe", { provider: "webpush",
    endpoint: "https://fcm.googleapis.com/fcm/send/test", keys: sub.keys, userAgent: "test" }, owner);
  ok((await call("pushSubscribe", { provider: "webpush",
    endpoint: "https://x.test/p", keys: {} }, owner)).status !== 200,
    "push subscribe without keys rejected");
  const pSoon = casaParts(Date.now() + 20 * 3600e3);
  await must("saveDeadline", { id: null, caseId, kind: "تقادم",
    date: pSoon.date, time: pSoon.time, confirmed: true }, owner);
  const cronNo = await fetch(`${base}/api/cron/deadline-alerts`);
  ok(cronNo.status === 401, "deadline cron without secret 401");
  const cronOk = await fetch(`${base}/api/cron/deadline-alerts`, {
    headers: { Authorization: "Bearer test-secret" },
  });
  const cronBody = await cronOk.json();
  ok(cronOk.status === 200 && cronBody.fresh >= 2 && cronBody.pushConfigured === true,
    `deadline cron generates fresh alerts closed-app (${JSON.stringify(cronBody)})`);
  const cronAgain = await (await fetch(`${base}/api/cron/deadline-alerts`, {
    headers: { Authorization: "Bearer test-secret" },
  })).json();
  ok(cronAgain.fresh === 0, "deadline cron deduplicates on repeat");

  /* مركز التنبيهات: تعليم تقرا */
  await must("markNotificationsRead", {}, owner);
  const afterRead = await must("getAll", {}, owner);
  ok(afterRead.notifications.every((x) => x.readAt), "mark all notifications read");
} finally {
  server.kill("SIGTERM");
}
console.log(`deadlines tests: ${n}/${n} passed`);
if (serverLog.includes("Error")) console.log(serverLog.slice(0, 800));
