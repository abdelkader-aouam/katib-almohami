// وضع الديمو 2.8.6: كل الأزرار خدامة بمعلومات مثال وهمية،
// الحفظ محلي فقط، وحتى طلب ما كيمشي للسيرفر.
import { readFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import assert from "node:assert";
import { build } from "esbuild";

let n = 0; const ok = (c, m) => { assert(c, m); n++; };
const app = readFileSync("client/src/App.tsx", "utf8");
const apiTs = readFileSync("client/src/api.ts", "utf8");
const demoTs = readFileSync("client/src/demo.ts", "utf8");

ok(app.includes("شوف الديمو بمعلومات مثال"), "demo entry button");
ok(app.includes("وضع الديمو — معلومات مثال وهمية"), "demo banner labelled");
ok(app.includes("خرج من الديمو") && app.includes("رجع معلومات المثال كيف كانت"), "demo exit + reset");
ok(apiTs.includes("demoActive() ? demoCall(prop, args) : call(prop, args)"), "demo never fetches server");
ok(!demoTs.includes("fetch("), "demo module has no network call");
ok(app.includes('if (demoActive()) return "https://wa.me/";'), "demo whatsapp has no fake number");
ok(app.includes('"tel:0000000000"'), "demo tel never dials a fake number");
ok(app.includes("if (demoActive()) return; // جلسات المثال ما تتجدولش"), "demo sessions not scheduled on phone");
ok(!app.includes("غير للعرض") && !demoTs.includes("غير للعرض"), "no display-only dead-end message");
ok(JSON.parse(readFileSync("package.json", "utf8")).version === "2.9.0", "version 2.9.0");
const vj = JSON.parse(readFileSync("public/version.json", "utf8"));
ok(vj.versionName === "2.9.0" && vj.versionCode === 22, "version.json 2.9.0, APK code stays 22");
ok(readFileSync("public/sw.js", "utf8").includes("dalil-v41"), "sw cache bumped");

// كل action معرّفة في api.ts وكل api.* مستعملة في الواجهة عندها معالج ديمو
const out = join(mkdtempSync(join(tmpdir(), "avocat-demo-")), "demo.mjs");
await build({ entryPoints: ["client/src/demo.ts"], bundle: true, format: "esm", outfile: out, logLevel: "silent" });
const store = new Map();
globalThis.localStorage = {
  getItem: (k) => store.get(k) ?? null,
  setItem: (k, v) => store.set(k, String(v)),
  removeItem: (k) => store.delete(k),
};
const demo = await import(pathToFileURL(out).href);
const actionsBlock = apiTs.split("interface ActionResponses {")[1].split("\n}")[0];
const declared = [...actionsBlock.matchAll(/^ {2}(\w+):/gm)].map((m) => m[1]);
const used = [...new Set([...app.matchAll(/api\.(\w+)\(/g)].map((m) => m[1]))];
for (const action of new Set([...declared, ...used])) {
  ok(demo.DEMO_ACTIONS.includes(action), `demo handler exists: ${action}`);
}
// حتى زر في الواجهة ما ميت: كل button عندو onClick ولا submit
for (let i = app.indexOf("<button"); i !== -1; i = app.indexOf("<button", i + 1)) {
  let depth = 0, j = i;
  for (; j < app.length; j++) {
    if (app[j] === "{") depth++;
    else if (app[j] === "}") depth--;
    else if (app[j] === ">" && depth === 0) break;
  }
  const tag = app.slice(i, j);
  ok(tag.includes("onClick") || tag.includes('type="submit"'), `button wired: ${tag.slice(0, 80)}`);
}

demo.enterDemo();
ok(demo.demoActive(), "demo active after enter");
const call = (action, args = {}) => demo.demoCall(action, args);
let data = await call("getAll");
ok(data.locked === false && data.account.name.includes("مثال"), "demo account labelled مثال");
ok(data.officeIdentity.name.includes("ديمو") && data.officeIdentity.unlocked, "demo office identity open");
ok(data.clients.length >= 4 && data.clients.every((c) => c.name.includes("المثال")), "fake clients");
ok(data.cases.length >= 5 && data.sessions.length >= 4 && data.tasks.length >= 4, "fake cases/sessions/tasks");
ok(data.files.some((f) => f.contentType.startsWith("image/")) && data.files.some((f) => f.contentType === "application/pdf"), "fake image + pdf files openable");
ok(data.deadlines.length >= 3 && data.procedures.length && data.originals.length, "deadlines/procedures/originals seeded");
ok(data.accounts.some((a) => a.status === "pending") && data.pendingCount === 1, "pending fake account to approve");
ok(data.notifications.length >= 2, "fake notifications");

// CRUD كامل محلي
const clientId = (await call("saveClient", { id: null, firstName: "جديد", lastName: "المثال", phone: "0600000009" })).id;
await call("saveClient", { id: clientId, firstName: "جديد", lastName: "المثال المعدل", phone: "0600000009" });
const caseId = (await call("saveCase", { id: null, clientId, subject: "ملف جديد (مثال)", caseType: "مدني" })).id;
await call("saveSession", { id: null, caseId, date: "2027-02-01", time: "09:00", courtroom: "قاعة مثال" });
await call("addCaseUpdate", { caseId, action: "جديد مثال", nextSessionDate: "2027-02-08", note: "" });
const taskId = (await call("saveTask", { id: null, title: "مهمة مثال جديدة", date: "2027-02-01" })).id;
await call("toggleTask", { id: taskId, done: true, doneNote: "سالات في الديمو" });
const docId = (await call("saveDocument", { id: null, caseId, name: "وثيقة مثال", status: "missing" })).id;
await call("saveDocument", { id: docId, caseId, name: "وثيقة مثال", status: "received" });
const deadlineId = (await call("saveDeadline", { id: null, caseId, kind: "استئناف", date: "2027-02-10", time: "12:00", confirmed: true })).id;
await call("toggleDeadline", { id: deadlineId, done: true });
await call("handleOverdue", { kind: "deadline", sourceId: 2, mode: "acknowledge" });
const procId = (await call("saveProcedure", { id: null, caseId, kind: "الخبرة", date: "2027-02-03", status: "جارية" })).id;
await call("saveProcedure", { id: procId, caseId, kind: "الخبرة", date: "2027-02-03", status: "سالات" });
const origId = (await call("saveOriginal", { id: null, clientId, caseId, title: "أصل مثال جديد", direction: "received", date: "2027-02-01", signature: "" })).id;
const up = await call("uploadClientFile", { clientId, caseId, title: "وثيقة مرفوعة مثال", category: "عقد", archiveYear: 2027, fileName: "x.png", mimeType: "image/png", dataBase64: "aGVsbG8=" });
ok(up.clientId === clientId && up.caseId === caseId, "demo upload stays local");
await call("updateClientFile", { id: up.id, clientId, caseId, title: "وثيقة مثال معدلة", category: "حكم", archiveYear: 2027, notes: "" });
const savedId = (await call("saveFilledDocument", { id: null, clientId, caseId, templateKey: "declaration-honneur", title: "تصريح مثال", fieldsJson: "{}", finalized: true })).id;
await call("assignCase", { caseId, assignedToId: 9002 });
await call("setCaseArchived", { id: caseId, archived: true });
await call("setCaseArchived", { id: caseId, archived: false });
data = await call("getAll");
ok(data.clients.some((c) => c.id === clientId && c.lastName.includes("المعدل")), "client edit saved locally");
ok(data.tasks.find((t) => t.id === taskId)?.done, "task toggle saved");
ok(data.cases.find((c) => c.id === caseId)?.updates.length === 1, "case update saved");
ok(data.files.find((f) => f.id === up.id)?.title.includes("معدلة"), "file edit saved");
ok(data.savedDocuments.some((d) => d.id === savedId && d.finalized), "saved document finalized");

// رابط الموكّل + بوابة الموكّل
const share = await call("setCaseShare", { caseId, mode: "create" });
ok(share.token.length >= 32 && demo.demoPublicCase(share.token)?.subject.includes("مثال"), "demo share link opens locally");
await call("setCaseShare", { caseId, mode: "revoke" });
ok(demo.demoPublicCase(share.token) === null, "revoked demo share link closed");
const portalCode = (await call("portalGenerateCode")).code;
ok(portalCode.startsWith("MOUKIL-DEMO"), "demo portal QR code");
const reg = await call("portalRegister", { name: "مريم المثال", phone: "0600000001", password: "demo1234", officeCode: portalCode });
let me = await call("portalMe", { portalToken: reg.token });
ok(me.status === "waiting", "portal waits for lawyer approval in demo");
const reqs = (await call("portalRequests")).requests;
await call("portalDecide", { linkId: reqs.find((r) => r.status === "pending").id, decision: "approve" });
me = await call("portalMe", { portalToken: reg.token });
ok(me.status === "approved" && me.offices[0].cases.length >= 1, "approved portal client sees fake case");
const login = await call("portalLogin", { phone: demo.DEMO_PORTAL_PHONE, password: demo.DEMO_PORTAL_PASSWORD });
ok((await call("portalMe", { portalToken: login.token })).status === "approved", "seeded demo portal login works");

// الأتعاب بالرمز المعلن في البانر
await assert.rejects(() => call("feesUnlock", { pin: "9999" }), /1234/, "wrong fees pin points to demo pin");
let fees = await call("feesUnlock", { pin: demo.DEMO_FEES_PIN });
ok(fees.entries.length >= 2 && fees.expenses.length && fees.clientFunds.length, "fake fees inside");
fees = await call("feesSaveEntry", { pin: "1234", caseId, agreed: 5000 });
fees = await call("feesAddPayment", { pin: "1234", caseId, date: "2027-02-01", amount: 2000, method: "cash", note: "مثال" });
ok(fees.entries.find((e) => e.caseId === caseId)?.payments[0].amount === 2000, "fee payment saved locally");
fees = await call("feesAddExpense", { pin: "1234", caseId, date: "2027-02-01", kind: "الرسوم", amount: 100 });
fees = await call("feesAddClientFund", { pin: "1234", caseId, date: "2027-02-01", direction: "in", amount: 700 });
fees = await call("feesDeleteExpense", { pin: "1234", id: fees.expenses.at(-1).id });
fees = await call("feesDeleteClientFund", { pin: "1234", id: fees.clientFunds.at(-1).id });
const entry = fees.entries.find((e) => e.caseId === caseId);
fees = await call("feesDeletePayment", { pin: "1234", entryId: entry.id, paymentId: entry.payments[0].id });
fees = await call("feesDeleteEntry", { pin: "1234", entryId: entry.id });
ok(!fees.entries.some((e) => e.caseId === caseId), "fee entry delete works");

// الفريق + الحسابات + الهوية + الأمان
const memberId = (await call("officeCreateMember", { name: "عضو مثال جديد", username: "new.demo", password: "Demo1234", teamRole: "assistant" })).id;
await call("officeSetMemberRole", { memberId, teamRole: "clerk" });
ok((await call("officeCreateInvite", { teamRole: "clerk" })).code.includes("DEMO"), "demo invite code");
await call("officeRemoveMember", { memberId });
const pending = (await call("getAll")).accounts.find((a) => a.status === "pending");
await call("adminSetAccountStatus", { accountId: pending.id, status: "active" });
await call("adminSetPaidUntil", { accountId: pending.id, paidUntil: Date.now() + 86400e3 });
ok((await call("adminResetPassword", { accountId: pending.id })).tempPassword === "Demo1234", "demo temp password");
ok((await call("adminCreateEntryCode")).code.includes("DEMO"), "demo entry code");
const identityCode = await call("adminGenerateIdentityCode", { accountId: pending.id });
await call("redeemIdentityCode", { code: identityCode.code });
await call("setOfficeIdentity", { name: "مكتب مثال للمحاماة — ديمو", logo: "" });
const newAccountId = (await call("adminCreateAccount", { name: "حساب مثال جديد", username: "acct.demo", password: "Demo1234", profession: "clerk", role: "member" })).id;
await call("adminSetPrimary", { accountId: 9001 });
await call("adminClaimLegacy", { accountId: 9001 });
await call("adminDeleteAccount", { accountId: newAccountId });
await call("changeMyPassword", { currentPassword: "x", newPassword: "Demo12345" });
ok((await call("totpSetup", { password: "x" })).secret.includes("DEMO"), "demo totp setup");
await call("totpConfirm", { code: "123456" });
ok((await call("getAll")).account.totpEnabled, "demo totp enabled");
await call("totpDisable", { password: "x", code: "123456" });
ok((await call("checkConflict", { name: "يوسف المثال", cin: "", ice: "", excludeClientId: null })).matches.length >= 1, "conflict check works in demo");
await call("pushSubscribe", { endpoint: "demo-local", keys: {} });
await call("markNotificationsRead");
ok((await call("getAll")).notifications.every((x) => x.readAt), "notifications mark-read works");
ok((await call("pushConfig")).configured, "demo push config on");

// تصدير/استرجاع: غير نسخ الديمو، البيانات الحقيقية ما تدخلش
const exported = await call("exportData", { pin: "1234" });
ok(exported.data.demo === true, "demo export marked demo");
await assert.rejects(() => call("importData", { data: { clients: [] }, confirmWord: "استرجاع" }), /ديمو/, "real data import refused in demo");
await call("backupNow");
await call("saveClient", { id: null, firstName: "بعد", lastName: "النسخة مثال" });
await call("restoreDailyBackup", { date: new Date().toISOString().slice(0, 10), confirmWord: "استرجاع" });
ok(!(await call("getAll")).clients.some((c) => c.firstName === "بعد"), "demo backup restore works");
await call("importData", { data: exported.data, confirmWord: "استرجاع" });

// حذف كلشي مصايب في التيست
await call("deleteFilledDocument", { id: savedId });
await call("deleteClientFile", { id: up.id });
await call("deleteOriginal", { id: origId });
await call("deleteProcedure", { id: procId });
await call("deleteDeadline", { id: deadlineId });
await call("deleteDocument", { id: docId });
await call("deleteTask", { id: taskId });
const sess = (await call("getAll")).sessions.find((x) => x.caseId === caseId);
await call("deleteSession", { id: sess.id });
await call("deleteCase", { id: caseId });
await call("deleteClient", { id: clientId });
ok(!(await call("getAll")).clients.some((c) => c.id === clientId), "demo deletes work");

// التخزين محلي بمفتاح الديمو بوحدو، والخروج كيسد الديمو
ok([...store.keys()].every((k) => k === "baron-avocat-demo-v1"), "only demo localStorage key touched");
demo.exitDemo();
ok(!demo.demoActive(), "demo off after exit");
demo.resetDemo();
ok(demo.demoActive() && (await call("getAll")).clients.length === 4, "reset restores example data");

console.log(`demo tests: ${n}/${n} passed`);
