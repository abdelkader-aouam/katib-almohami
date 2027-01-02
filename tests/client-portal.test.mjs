// بوابة الموكّل 2.8.6 — QR + مطابقة السمية/الرقم + موافقة المحامي.
// حسابات وهمية محلية فقط، بيانات مثال معلمة.
import { spawn } from "node:child_process";
import { readFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import net from "node:net";
import assert from "node:assert";
let n = 0; const ok = (c, m) => { assert(c, m); n++; };
const app = readFileSync("client/src/App.tsx", "utf8");
ok(app.includes("موكّل مثال — للتجربة"), "demo preview labelled مثال");
ok(app.includes("بوابة الموكّل") && app.includes("/client?office="), "QR portal UI");
ok(app.includes("كيف ما هي في لاكارط ناسيونال"), "name as national ID wording");
ok(JSON.parse(readFileSync("package.json", "utf8")).version === "2.8.9", "version 2.8.9");
const port = await new Promise(r => { const s = net.createServer(); s.listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => r(p)); }); });
const dataFile = join(mkdtempSync(join(tmpdir(), "avocat-portal-")), "local.json");
const env = { ...process.env, PORT: String(port), LOCAL_DATA_FILE: dataFile }; delete env.DATABASE_URL;
const server = spawn("node", ["server.js"], { env, stdio: ["ignore", "pipe", "pipe"] });
let log = ""; server.stdout.on("data", d => log += d); server.stderr.on("data", d => log += d);
const base = `http://127.0.0.1:${port}`;
async function call(action, args = {}, token = "") {
  const r = await fetch(`${base}/api/actions`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action, args: { ...args, token } }) });
  return { status: r.status, body: await r.json().catch(() => ({})) };
}
async function must(a, args, t) { const r = await call(a, args, t); assert(r.status === 200, `${a} ${r.status} ${JSON.stringify(r.body)} ${log}`); return r.body; }
const future = new Date(Date.now() + 7 * 86400e3).toISOString().slice(0, 10);
try {
  for (let i = 0; i < 50; i++) { try { if ((await call("getAll")).status === 200) break; } catch {} await new Promise(r => setTimeout(r, 200)); }
  const admin = (await must("setupFirstAdmin", { name: "مدير وهمي", username: "admin.portal", password: "Pass1234", profession: "lawyer" })).token;
  async function lawyer(username, name) {
    const id = (await must("adminCreateAccount", { name, username, password: "Pass1234", profession: "lawyer", role: "member" }, admin)).id;
    await must("adminSetAccountStatus", { accountId: id, status: "active" }, admin);
    return { id, token: (await must("login", { username, password: "Pass1234" })).token };
  }
  const A = await lawyer("lawyer.pa", "محامي أ وهمي");
  const B = await lawyer("lawyer.pb", "محامي ب وهمي");
  // مكتب أ: موكّل مثال + ملف + جلسة + وثيقة مطلوبة + ملاحظات داخلية سرية
  const clientA = (await must("saveClient", { id: null, firstName: "موكّل", lastName: "مثال", phone: "0612345678", cin: "CINSECRET1", notes: "INTERNAL-SECRET-A" }, A.token)).id;
  const caseA = (await must("saveCase", { id: null, clientId: clientA, subject: "قضية مثال أ", notes: "CASE-SECRET-A" }, A.token)).id;
  await must("saveSession", { id: null, caseId: caseA, date: future, time: "09:30", courtroom: "قاعة 2" }, A.token);
  await must("saveDocument", { id: null, caseId: caseA, name: "شهادة مثال مطلوبة", status: "missing", notes: "DOC-SECRET" }, A.token);
  await must("addCaseUpdate", { caseId: caseA, action: "تأجلات الجلسة مثال", note: "UPDATE-SECRET" }, A.token);
  const otherClient = (await must("saveClient", { id: null, firstName: "شخص", lastName: "آخر مثال", phone: "0699999999" }, A.token)).id;
  await must("saveCase", { id: null, clientId: otherClient, subject: "قضية شخص آخر سرية" }, A.token);
  // مكتب ب: نفس السمية والرقم (عزل المكاتب)
  const clientB = (await must("saveClient", { id: null, firstName: "موكّل", lastName: "مثال", phone: "0612345678" }, B.token)).id;
  await must("saveCase", { id: null, clientId: clientB, subject: "قضية مثال ب سرية" }, B.token);

  const codeA = (await must("portalGenerateCode", {}, A.token)).code;
  ok(codeA.startsWith("MOUKIL-"), "office QR code generated");
  // كود غلط مرفوض
  ok((await call("portalRegister", { name: "موكّل مثال", phone: "0612345678", password: "Pass1234", officeCode: "MOUKIL-XXXXXX-XXXXXX" })).status === 403, "wrong office code 403");
  // تسجيل صحيح (ترتيب كلمات مختلف + صيغة +212): بلا دخول قبل الموافقة
  const reg = await must("portalRegister", { name: "مثال موكّل", phone: "+212612345678", password: "Pass1234", officeCode: codeA });
  const meBefore = await must("portalMe", { portalToken: reg.token });
  ok(meBefore.status === "waiting" && meBefore.offices.length === 0, "no access before approval");
  ok(!JSON.stringify(meBefore).includes("قضية مثال"), "no case leak before approval");
  // طلب وصل لمحامي أ بوحدو، ماشي ب
  const reqA = await must("portalRequests", {}, A.token);
  ok(reqA.requests.filter(r => r.status === "pending").length === 1, "one pending request at A");
  const reqB = await must("portalRequests", {}, B.token);
  ok(reqB.requests.length === 0, "isolation: B sees no request from A QR");
  ok((await must("getAll", {}, A.token)).clientPortal.pendingCount === 1, "pending count in getAll");
  // محامي ب ما يقدرش يوافق على طلب أ
  const linkId = reqA.requests[0].id;
  ok((await call("portalDecide", { linkId, decision: "approve" }, B.token)).status === 403, "other office cannot approve");
  // كاتب ما يقدرش يولد QR ولا يوافق
  await must("officeCreateMember", { name: "كاتب وهمي", username: "clerk.portal", password: "Pass1234", teamRole: "clerk" }, A.token);
  const clerk = (await must("login", { username: "clerk.portal", password: "Pass1234" })).token;
  ok((await call("portalGenerateCode", {}, clerk)).status === 403, "clerk cannot generate QR");
  ok((await call("portalDecide", { linkId, decision: "approve" }, clerk)).status === 403, "clerk cannot approve");
  // الموافقة: كيشوف غير ملفو، بلا أسرار
  await must("portalDecide", { linkId, decision: "approve" }, A.token);
  const me = await must("portalMe", { portalToken: reg.token });
  ok(me.status === "approved" && me.offices.length === 1, "approved sees one office");
  ok(me.offices[0].cases.length === 1 && me.offices[0].cases[0].subject === "قضية مثال أ", "only own case");
  ok(me.offices[0].cases[0].nextSessionDate === future && me.offices[0].cases[0].nextSessionTime === "09:30", "next session shown");
  ok(me.offices[0].cases[0].requestedDocuments.includes("شهادة مثال مطلوبة"), "requested documents shown");
  const meJson = JSON.stringify(me);
  for (const secret of ["INTERNAL-SECRET-A", "CASE-SECRET-A", "DOC-SECRET", "UPDATE-SECRET", "CINSECRET1", "قضية شخص آخر", "قضية مثال ب", "0699999999"])
    ok(!meJson.includes(secret), `no leak: ${secret}`);
  // سمية/رقم غلط: نفس الجواب العام، بلا تسريب وبلا طلب
  const regWrong = await must("portalRegister", { name: "شخص ما كاينش", phone: "0655555555", password: "Pass1234", officeCode: codeA });
  ok(regWrong.message === reg.message, "wrong name/phone same generic message");
  const meWrong = await must("portalMe", { portalToken: regWrong.token });
  ok(meWrong.status === "waiting" && meWrong.offices.length === 0, "wrong match: waiting, no leak");
  ok((await must("portalRequests", {}, A.token)).requests.filter(r => r.status === "pending").length === 0, "wrong match created no request");
  // سرقة الرقم المسجل بكلمة سر مختلفة مرفوضة
  ok((await call("portalRegister", { name: "موكّل مثال", phone: "0612345678", password: "Other1234", officeCode: codeA })).status === 403, "phone takeover rejected");
  // دخول بكلمة غلط + دخول صحيح
  ok((await call("portalLogin", { phone: "0612345678", password: "Wrong1234" })).status === 401, "wrong portal password 401");
  const login = await must("portalLogin", { phone: "0612345678", password: "Pass1234" });
  ok((await must("portalMe", { portalToken: login.token })).status === "approved", "portal login works");
  // غموض: جوج سجلات نفس السمية/الرقم في مكتب ب — المحامي كيختار واحد
  const dupB = (await must("saveClient", { id: null, firstName: "موكّل", lastName: "مثال", phone: "0612345678", conflictConfirmed: true }, B.token)).id;
  await must("saveCase", { id: null, clientId: dupB, subject: "قضية مكررة ب" }, B.token);
  const codeB = (await must("portalGenerateCode", {}, B.token)).code;
  await must("portalRegister", { name: "موكّل مثال", phone: "0612345678", password: "Pass1234", officeCode: codeB });
  const pendB = (await must("portalRequests", {}, B.token)).requests.filter(r => r.status === "pending");
  ok(pendB.length === 2, "ambiguous: two pending choices for lawyer");
  const chosen = pendB.find(r => r.clientId === clientB);
  await must("portalDecide", { linkId: chosen.id, decision: "approve" }, B.token);
  const afterB = (await must("portalRequests", {}, B.token)).requests;
  ok(afterB.filter(r => r.status === "pending").length === 0, "choosing one rejects other pending");
  const me2 = await must("portalMe", { portalToken: login.token });
  ok(me2.offices.length === 2, "approved at both offices separately");
  ok(JSON.stringify(me2).includes("قضية مثال ب سرية") && !JSON.stringify(me2).includes("قضية مكررة ب"), "only chosen record cases");
  // الإلغاء: الجلسة كتسالي في الحين
  const approvedA = (await must("portalRequests", {}, A.token)).requests.find(r => r.status === "approved");
  await must("portalDecide", { linkId: approvedA.id, decision: "revoke" }, A.token);
  ok((await call("portalMe", { portalToken: login.token })).status === 401, "revoke kills session immediately");
  const relogin = await must("portalLogin", { phone: "0612345678", password: "Pass1234" });
  const me3 = await must("portalMe", { portalToken: relogin.token });
  ok(me3.offices.length === 1 && !JSON.stringify(me3).includes("قضية مثال أ"), "revoked office access gone after relogin");
  // حد المحاولات في التسجيل
  let limited = false;
  for (let i = 0; i < 8; i++) {
    const r = await call("portalRegister", { name: "محاولة مثال", phone: "0644444444", password: "Pass1234", officeCode: codeA });
    if (r.status === 429) { limited = true; break; }
  }
  ok(limited, "registration rate limited");
  console.log(`client-portal tests: ${n}/${n} passed`);
} finally { server.kill(); }
