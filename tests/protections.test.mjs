// اختبارات حمايات Baron Avocat 2.8.6: مراجعة الطبع، صلاحيات الكاتب،
// سجل التدقيق الثابت، النسخ الاحتياطية. حسابات وهمية محلية فقط.
import { spawn } from "node:child_process";
import { readFileSync, writeFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import net from "node:net";
import assert from "node:assert";

let n = 0;
const ok = (c, m) => { assert(c, m); n++; };
const FOOTER = "هاد الوثيقة تعمرات من المعلومات المدخلة، والمراجعة النهائية قبل الطبع أو الإرسال مسؤولية الأستاذ.";

/* ---------- فحص ثابت: بوابة الطبع + التنبيه في كل المسارات ---------- */
const app = readFileSync("client/src/App.tsx", "utf8");
const templates = readFileSync("client/src/templates.ts", "utf8");
const apiSrc = readFileSync("api/index.js", "utf8");
ok(templates.includes(FOOTER), "footer exact in templates");
ok(app.includes("راجعت المعلومات"), "review checkbox label");
ok(app.includes("راجعت، خرّج PDF"), "review confirm button");
ok(app.includes("disabled={!checked}"), "print button disabled until ticked");
ok(app.includes("function PrintReviewGate"), "review modal exists");
ok(app.includes("معاينة الوثيقة قبل الطبع"), "preview in modal");
ok((app.match(/reviewedPrintHtml\(/g) || []).length >= 6,
  "all html print paths go through reviewedPrintHtml (month/tomorrow/archive/sheet/fees)");
ok((app.match(/shareOrDownloadHtml\(/g) || []).length === 2,
  "shareOrDownloadHtml only defined + called inside the gate");
ok((app.match(/reviewedPrintUploadedPdf\(/g) || []).length >= 3,
  "uploaded PDF print gated (archive + viewer + def)");
ok(app.includes("التنبيه ما كيتحطش داخل صفحاتو الأصلية"), "uploaded PDF honest wrapper note");
ok((templates.match(/printFooterHtml/g) || []).length >= 3,
  "footer injected in sheet + images print html");
ok(app.includes("withPrintFooter"), "footer injected centrally for other print html");
ok(!/window\.open\(file\.url/.test(app), "no direct uploaded-file print window");
/* سجل ثابت: لا endpoints تبديل/مسح + trigger في SQL */
ok(apiSrc.includes("CREATE TRIGGER audit_log_no_update_delete BEFORE UPDATE OR DELETE"),
  "audit_log immutable trigger SQL");
ok(apiSrc.includes("audit_log_no_truncate"), "audit_log truncate trigger SQL");
ok(!/async (auditUpdate|auditDelete|deleteAudit|updateAudit|auditRemove)\b/.test(apiSrc),
  "no audit update/delete action exists");
ok(apiSrc.includes("UNIQUE(owner_id, backup_date)"), "office_backups unique per day");
ok(apiSrc.includes("ORDER BY backup_date DESC LIMIT 30"), "backup retention 30");
const vercel = JSON.parse(readFileSync("vercel.json", "utf8"));
ok(vercel.crons?.[0]?.path === "/api/cron/daily-backup" &&
   vercel.crons?.[0]?.schedule === "0 2 * * *", "vercel daily cron");
ok(JSON.parse(readFileSync("package.json", "utf8")).version === "2.8.8", "version 2.8.8");
const vj = JSON.parse(readFileSync("public/version.json", "utf8"));
ok(vj.versionName === "2.8.8" && vj.versionCode === 22, "version.json 2.8.8 code stays 22");
ok(apiSrc.includes("Date.now() + 15 * 60 * 1000"), "activation entry code 15 minutes");

/* ---------- سيرفر محلي بحسابات وهمية ---------- */
const port = await new Promise((resolve) => {
  const srv = net.createServer();
  srv.listen(0, "127.0.0.1", () => { const p = srv.address().port; srv.close(() => resolve(p)); });
});
const dataFile = join(mkdtempSync(join(tmpdir(), "baron-avocat-")), "local.json");
const env = { ...process.env, PORT: String(port), LOCAL_DATA_FILE: dataFile,
  CRON_SECRET: "test-cron-secret", NODE_ENV: "test" };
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
  const body = await res.json().catch(() => ({}));
  return { status: res.status, body };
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
  const setup = await must("setupFirstAdmin", {
    name: "أستاذ وهمي", username: "owner.test", password: "Pass1234", profession: "lawyer",
  });
  const owner = setup.token;
  ok(!!owner, "owner setup");
  const clientA = (await must("saveClient", { id: null, firstName: "موكّل", lastName: "أول" }, owner)).id;
  const clientB = (await must("saveClient", { id: null, firstName: "موكّل", lastName: "ثاني" }, owner)).id;
  const case1 = (await must("saveCase", { id: null, clientId: clientA, subject: "ملف مسند" }, owner)).id;
  const case2 = (await must("saveCase", { id: null, clientId: clientB, subject: "ملف سري" }, owner)).id;
  const clerkId = (await must("officeCreateMember", {
    name: "كاتب وهمي", username: "clerk.test", password: "Pass1234", teamRole: "clerk",
  }, owner)).id;
  const traineeId = (await must("officeCreateMember", {
    name: "متمرن وهمي", username: "trainee.test", password: "Pass1234", teamRole: "trainee",
  }, owner)).id;
  ok(clerkId && traineeId, "members created");
  const clerk = (await must("login", { username: "clerk.test", password: "Pass1234" })).token;
  const trainee = (await must("login", { username: "trainee.test", password: "Pass1234" })).token;
  await must("assignCase", { caseId: case1, assignedToId: clerkId }, owner);

  // بيانات مربوطة بالملفين + مهمة مسندة للكاتب
  await must("saveSession", { id: null, caseId: case1, date: "2027-02-01", time: "09:00" }, owner);
  await must("saveSession", { id: null, caseId: case2, date: "2027-02-02", time: "09:00" }, owner);
  await must("saveDocument", { id: null, caseId: case2, name: "وثيقة سرية" }, owner);
  await must("saveTask", { id: null, title: "مهمة الكاتب", date: "2027-02-01", assigneeId: clerkId }, owner);
  await must("saveTask", { id: null, title: "مهمة الملف السري", date: "2027-02-01", caseId: case2 }, owner);
  const png = Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),Buffer.from("fake-png")]).toString("base64");
  const file2 = (await must("uploadClientFile", {
    clientId: clientB, caseId: case2, title: "صورة سرية", category: "وثيقة",
    mimeType: "image/png", dataBase64: png, fileName: "x.png",
  }, owner)).id;
  await must("saveDeadline", { id: null, caseId: case2, kind: "استئناف", date: "2027-03-01", time: "12:00", confirmed: true }, owner);

  const clerkAll = await must("getAll", {}, clerk);
  ok(clerkAll.cases.length === 1 && clerkAll.cases[0].id === case1, "clerk sees only assigned case");
  ok(clerkAll.clients.length === 1 && clerkAll.clients[0].id === clientA, "clerk sees only linked client");
  ok(clerkAll.sessions.length === 1 && clerkAll.sessions[0].caseId === case1, "clerk sessions filtered");
  ok(clerkAll.documents.length === 0, "clerk documents filtered");
  ok(clerkAll.files.length === 0, "clerk files filtered");
  ok(clerkAll.deadlines.length === 0, "clerk deadlines filtered");
  ok(clerkAll.tasks.length === 1 && clerkAll.tasks[0].assigneeId === clerkId, "clerk tasks = assigned to him");
  ok(clerkAll.audit.length === 0 && clerkAll.backups.length === 0, "clerk audit/backups empty");

  const traineeAll = await must("getAll", {}, trainee);
  ok(traineeAll.cases.length === 2, "trainee keeps broader access (existing)");
  ok((await call("feesUnlock", { pin: "1234" }, trainee)).status === 403, "trainee fees owner-only 403");
  ok((await call("feesUnlock", { pin: "1234" }, clerk)).status === 403, "clerk fees owner-only 403");

  // حرّاس 403
  ok((await call("saveCase", { id: case2, clientId: clientB, subject: "تبديل" }, clerk)).status === 403,
    "clerk saveCase unassigned 403");
  ok((await call("deleteCase", { id: case1 }, clerk)).status === 403, "clerk deleteCase 403");
  ok((await call("deleteClient", { id: clientA }, clerk)).status === 403, "clerk deleteClient 403");
  ok((await call("deleteClientFile", { id: file2 }, clerk)).status === 403, "clerk delete file 403");
  ok((await call("saveClient", { id: clientB, firstName: "x", lastName: "y" }, clerk)).status === 403,
    "clerk edit unlinked client 403");
  ok((await call("saveSession", { id: null, caseId: case2, date: "2027-02-03", time: "09:00" }, clerk)).status === 403,
    "clerk session on unassigned 403");
  ok((await call("assignCase", { caseId: case2, assignedToId: clerkId }, clerk)).status === 403,
    "clerk assignCase 403");
  ok((await call("auditList", {}, clerk)).status === 403, "clerk auditList 403");
  ok((await call("backupNow", {}, clerk)).status === 403, "clerk backupNow 403");
  ok((await call("backupList", {}, clerk)).status === 403, "clerk backupList 403");
  ok((await call("exportData", {}, clerk)).status === 403, "clerk exportData 403");
  const conflict = await must("checkConflict", { name: "موكّل ثاني" }, clerk);
  ok(conflict.matches.length === 0, "clerk conflict check scoped to assigned");

  // الكاتب يخدم على المسند + يصايب موكّل وملف جديد (كيتسند ليه)
  await must("saveCase", { id: case1, clientId: clientA, subject: "ملف مسند مبدل" }, clerk);
  const clientC = (await must("saveClient", { id: null, firstName: "موكّل", lastName: "جديد" }, clerk)).id;
  const case3 = (await must("saveCase", { id: null, clientId: clientC, subject: "ملف الكاتب الجديد" }, clerk)).id;
  const clerkAll2 = await must("getAll", {}, clerk);
  ok(clerkAll2.cases.some((c) => c.id === case3 && c.assignedToId === clerkId),
    "clerk-created case auto-assigned to self");

  // وثيقة واجدة
  const docId = (await must("saveFilledDocument", {
    id: null, clientId: clientA, caseId: case1, templateKey: "test",
    title: "وثيقة للتجربة", fieldsJson: "{}", finalized: false,
  }, owner)).id;
  await must("saveFilledDocument", {
    id: docId, clientId: clientA, caseId: case1, templateKey: "test",
    title: "وثيقة للتجربة", fieldsJson: "{\"a\":\"1\"}",
  }, clerk);
  ok(true, "clerk edits non-finalized doc");
  await must("saveFilledDocument", {
    id: docId, clientId: clientA, caseId: case1, templateKey: "test",
    title: "وثيقة للتجربة", fieldsJson: "{\"a\":\"1\"}", finalized: true,
  }, owner);
  ok((await call("saveFilledDocument", {
    id: docId, clientId: clientA, caseId: case1, templateKey: "test",
    title: "تبديل", fieldsJson: "{}",
  }, clerk)).status === 403, "clerk edit finalized doc 403");
  ok((await call("deleteFilledDocument", { id: docId }, clerk)).status === 403,
    "clerk delete finalized doc 403");

  // سجل التدقيق: diff قبل/بعد بشكون
  const audit1 = (await must("auditList", {}, owner)).audit;
  const upd = audit1.find((a) => a.entity === "ملف" && a.entityId === case1 &&
    a.action === "بدل" && a.actorId === clerkId && a.before && a.after);
  ok(!!upd, "audit has clerk case update with before/after");
  ok(upd.before.subject === "ملف مسند" && upd.after.subject === "ملف مسند مبدل",
    "audit diff subject before->after");
  ok(audit1.some((a) => a.action === "زاد" && a.entity === "موكّل" && a.after),
    "audit has creates with after");
  ok(!JSON.stringify(audit1).includes("shareToken"), "audit strips shareToken");
  ok(!JSON.stringify(audit1).includes(png), "audit strips file dataBase64");

  // نسخ + تصدير/استرجاع بكلمة التأكيد
  const bn = await must("backupNow", {}, owner);
  ok(bn.ok && bn.backups.length >= 1, "backupNow + list");
  const bl = await must("backupList", {}, owner);
  ok(bl.backups.some((b) => b.date === bn.date), "backupList has today");
  const exported = await must("exportData", {}, owner);
  ok(exported.data && Array.isArray(exported.data.cases), "exportData one JSON");
  const clientX = (await must("saveClient", { id: null, firstName: "زائد", lastName: "للاسترجاع" }, owner)).id;
  ok((await call("importData", { data: exported.data, confirmWord: "غلط" }, owner)).status !== 200,
    "import wrong confirm word rejected");
  ok((await call("importData", { data: exported.data }, owner)).status !== 200,
    "import without confirm word rejected");
  await must("importData", { data: exported.data, confirmWord: "استرجاع" }, owner);
  const afterImport = await must("getAll", {}, owner);
  ok(!afterImport.clients.some((c) => c.id === clientX), "import round-trip restores state");
  ok(afterImport.cases.some((c) => c.id === case1 && c.subject === "ملف مسند مبدل"),
    "import keeps exported case data");

  // استرجاع نسخة يومية
  await must("backupNow", {}, owner);
  const today = new Date().toISOString().slice(0, 10);
  const clientY = (await must("saveClient", { id: null, firstName: "بعد", lastName: "النسخة" }, owner)).id;
  ok((await call("restoreDailyBackup", { date: today, confirmWord: "لا" }, owner)).status !== 200,
    "restore daily wrong word rejected");
  await must("restoreDailyBackup", { date: today, confirmWord: "استرجاع" }, owner);
  const afterRestore = await must("getAll", {}, owner);
  ok(!afterRestore.clients.some((c) => c.id === clientY), "daily restore round-trip");
  const audit2 = (await must("auditList", {}, owner)).audit;
  ok(audit2.some((a) => a.action === "صدّر نسخة"), "export audit-logged");
  ok(audit2.some((a) => a.action === "استرجع نسخة"), "import audit-logged");
  ok(audit2.some((a) => a.action === "استرجع نسخة يومية"), "daily restore audit-logged");
  ok(audit2.some((a) => a.action === "صايب نسخة احتياطية"), "backupNow audit-logged");

  // كرون يومي محمي بالسر
  const cronNo = await fetch(`${base}/api/cron/daily-backup`);
  ok(cronNo.status === 401, "cron without secret 401");
  const cronOk = await fetch(`${base}/api/cron/daily-backup`, {
    headers: { Authorization: "Bearer test-cron-secret" },
  });
  const cronBody = await cronOk.json();
  ok(cronOk.status === 200 && cronBody.count >= 1, "cron with secret snapshots workspaces");

  // إلغاء العضو: الجلسة كتسد نيشان
  await must("officeRemoveMember", { memberId: clerkId }, owner);
  const clerkAfter = await must("getAll", {}, clerk);
  ok(clerkAfter.locked === true && clerkAfter.cases.length === 0,
    "revoked clerk token locked / no data");
  const audit3 = (await must("auditList", {}, owner)).audit;
  ok(audit3.some((a) => a.action.includes("حيد عضو")), "revoke audit-logged");

  /* ---------- الحماية 5: استرجاع كلمة السر المؤقتة ---------- */
  ok(apiSrc.includes("temp_password_hash") && apiSrc.includes("must_change_password") &&
     apiSrc.includes("password_notice_at"), "recovery schema columns additive");
  ok(app.includes("تحققت من هوية صاحب الحساب") && app.includes("كتب اسم الحساب بالضبط"),
    "admin UI typed name + identity checkbox");
  ok(app.includes("إلا ما طلبتيهاش تواصل مع الإدارة"), "lawyer notice text in UI");
  const lawyer2Id = (await must("adminCreateAccount", {
    name: "محامي ثاني مثال", username: "lawyer2.test", password: "OldPass123",
    profession: "lawyer", role: "member",
  }, owner)).id;
  const lawyer2Old = (await must("login", { username: "lawyer2.test", password: "OldPass123" })).token;
  ok((await call("adminResetPassword", { accountId: lawyer2Id }, owner)).status !== 200,
    "issue without confirmation rejected");
  ok((await call("adminResetPassword",
    { accountId: lawyer2Id, confirmName: "اسم غالط", identityVerified: true }, owner)).status !== 200,
    "issue with wrong typed name rejected");
  ok((await call("adminResetPassword",
    { accountId: lawyer2Id, confirmName: "محامي ثاني مثال" }, owner)).status !== 200,
    "issue without identity checkbox rejected");
  const issued = await must("adminResetPassword",
    { accountId: lawyer2Id, confirmName: "محامي ثاني مثال", identityVerified: true }, owner);
  ok(!!issued.tempPassword && issued.expiresAt > Date.now() &&
     issued.expiresAt <= Date.now() + 15 * 60 * 1000 + 5000, "temp issued once, 15min expiry");
  const oldSess = await must("getAll", {}, lawyer2Old);
  ok(oldSess.locked === true, "existing sessions revoked at issue");
  ok((await call("login", { username: "lawyer2.test", password: "OldPass123" })).status === 401,
    "old password burned");
  const tempLogin = await must("login", { username: "lawyer2.test", password: issued.tempPassword });
  ok(tempLogin.mustChangePassword === true, "temp login forces change");
  const minimal = await must("getAll", {}, tempLogin.token);
  ok(minimal.account.mustChangePassword === true && minimal.cases.length === 0 &&
     minimal.clients.length === 0, "getAll minimal until changed");
  ok(!!minimal.account.passwordNoticeAt, "notice stored with date in getAll");
  ok((await call("saveClient", { id: null, firstName: "x", lastName: "y" }, tempLogin.token)).status === 403,
    "other actions blocked until change 403");
  ok((await call("login", { username: "lawyer2.test", password: issued.tempPassword })).status === 401,
    "temp reuse rejected (single-use)");
  await must("changeMyPassword",
    { currentPassword: "", newPassword: "NewPass456" }, tempLogin.token);
  const afterChange = await must("getAll", {}, tempLogin.token);
  ok(afterChange.account.mustChangePassword === false &&
     !afterChange.account.passwordNoticeAt, "notice dismissed after change");
  const relogin = await must("login", { username: "lawyer2.test", password: "NewPass456" });
  ok(!!relogin.token && !relogin.mustChangePassword, "normal login with new password");
  const lawyer2Audit = (await must("auditList", {}, relogin.token)).audit;
  ok(lawyer2Audit.some((a) => a.action.includes("كلمة سر مؤقتة") && a.entityId === lawyer2Id),
    "recovery event in immutable audit log");
  // منتهية الصلاحية: كنبدلو وقت الانتهاء في قاعدة البيانات المحلية
  const issued2 = await must("adminResetPassword",
    { accountId: lawyer2Id, confirmName: "محامي ثاني مثال", identityVerified: true }, owner);
  const db = JSON.parse(readFileSync(dataFile, "utf8"));
  const accRow = db.accounts.find((a) => a.id === lawyer2Id);
  accRow.temp_expires_at = new Date(Date.now() - 1000).toISOString();
  writeFileSync(dataFile, JSON.stringify(db));
  ok((await call("login", { username: "lawyer2.test", password: issued2.tempPassword })).status === 401,
    "expired temp rejected");
  const issued3 = await must("adminResetPassword",
    { accountId: lawyer2Id, confirmName: "محامي ثاني مثال", identityVerified: true }, owner);
  const tempLogin3 = await must("login", { username: "lawyer2.test", password: issued3.tempPassword });
  await must("changeMyPassword",
    { currentPassword: "", newPassword: "FinalPass789" }, tempLogin3.token);
  ok(!!(await must("login", { username: "lawyer2.test", password: "FinalPass789" })).token,
    "reissue after expiry works end to end");
} finally {
  server.kill("SIGTERM");
}
console.log(`protections tests: ${n}/${n} passed`);
if (serverLog.includes("Error")) console.log(serverLog.slice(0, 500));
