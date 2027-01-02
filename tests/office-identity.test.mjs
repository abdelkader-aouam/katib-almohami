// هوية المكتب 2.8.6 — إضافة مدفوعة بكود، حسابات وهمية محلية فقط.
import { spawn } from "node:child_process";
import { readFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import net from "node:net";
import assert from "node:assert";
let n = 0; const ok = (c, m) => { assert(c, m); n++; };
const app = readFileSync("client/src/App.tsx", "utf8");
ok(app.includes("مكتب مثال — للتجربة"), "demo preview labelled مثال");
ok(app.includes("officeIdentity?.logo"), "header uses office logo with BARON fallback");
ok(app.includes("dalil-office-identity"), "print header identity");
ok(JSON.parse(readFileSync("package.json", "utf8")).version === "2.9.0", "version 2.9.0");
const port = await new Promise(r => { const s = net.createServer(); s.listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => r(p)); }); });
const dataFile = join(mkdtempSync(join(tmpdir(), "avocat-identity-")), "local.json");
const env = { ...process.env, PORT: String(port), LOCAL_DATA_FILE: dataFile }; delete env.DATABASE_URL;
const server = spawn("node", ["server.js"], { env, stdio: ["ignore", "pipe", "pipe"] });
let log = ""; server.stdout.on("data", d => log += d); server.stderr.on("data", d => log += d);
const base = `http://127.0.0.1:${port}`;
async function call(action, args = {}, token = "") {
  const r = await fetch(`${base}/api/actions`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action, args: { ...args, token } }) });
  return { status: r.status, body: await r.json().catch(() => ({})) };
}
async function must(a, args, t) { const r = await call(a, args, t); assert(r.status === 200, `${a} ${r.status} ${JSON.stringify(r.body)} ${log}`); return r.body; }
const png = "data:image/png;base64," + Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]), Buffer.from("logo")]).toString("base64");
try {
  for (let i = 0; i < 50; i++) { try { if ((await call("getAll")).status === 200) break; } catch {} await new Promise(r => setTimeout(r, 200)); }
  const admin = (await must("setupFirstAdmin", { name: "مدير وهمي", username: "admin.id", password: "Pass1234", profession: "lawyer" })).token;
  async function lawyer(username, name) {
    const id = (await must("adminCreateAccount", { name, username, password: "Pass1234", profession: "lawyer", role: "member" }, admin)).id;
    await must("adminSetAccountStatus", { accountId: id, status: "active" }, admin);
    return { id, token: (await must("login", { username, password: "Pass1234" })).token };
  }
  const A = await lawyer("lawyer.a", "محامي أ وهمي");
  const B = await lawyer("lawyer.b", "محامي ب وهمي");
  // مقفولة قبل الكود
  ok((await must("getAll", {}, A.token)).officeIdentity.unlocked === false, "locked before code");
  ok((await call("setOfficeIdentity", { name: "مكتب أ", logo: png }, A.token)).status === 403, "set identity locked 403");
  ok((await call("redeemIdentityCode", { code: "ID-XXXXXX-XXXXXX" }, A.token)).status === 403, "wrong code rejected");
  // كود لمكتب أ: مكتب ب ما يقدرش يستعملو
  const codeA = (await must("adminGenerateIdentityCode", { accountId: A.id }, admin)).code;
  ok((await call("redeemIdentityCode", { code: codeA }, B.token)).status === 403, "other-office code rejected");
  ok((await must("getAll", {}, B.token)).officeIdentity.unlocked === false, "B still locked");
  // غير المدير ما يولدش كود
  ok((await call("adminGenerateIdentityCode", { accountId: B.id }, A.token)).status !== 200, "non-admin cannot generate code");
  // التفعيل بالكود الصحيح + إعادة الاستعمال مرفوضة
  await must("redeemIdentityCode", { code: codeA }, A.token);
  ok((await must("getAll", {}, A.token)).officeIdentity.unlocked === true, "unlocked after correct code");
  ok((await call("redeemIdentityCode", { code: codeA }, A.token)).status !== 200, "reuse rejected (already unlocked)");
  const codeB = (await must("adminGenerateIdentityCode", { accountId: B.id }, admin)).code;
  await must("redeemIdentityCode", { code: codeB }, B.token);
  ok((await call("redeemIdentityCode", { code: codeB }, A.token)).status !== 200, "used code cannot unlock another office");
  // الحفظ + العزل
  await must("setOfficeIdentity", { name: "مكتب أ للمحاماة مثال", logo: png }, A.token);
  const allA = await must("getAll", {}, A.token);
  ok(allA.officeIdentity.name === "مكتب أ للمحاماة مثال" && allA.officeIdentity.logo === png, "identity saved");
  const allB = await must("getAll", {}, B.token);
  ok(allB.officeIdentity.name === "" && allB.officeIdentity.logo === "", "isolation: B sees no A identity (fallback)");
  // صورة غير صالحة مرفوضة (magic bytes + نوع + حجم)
  ok((await call("setOfficeIdentity", { name: "x", logo: "data:image/png;base64," + Buffer.from("notpng").toString("base64") }, A.token)).status === 400, "invalid image magic rejected");
  ok((await call("setOfficeIdentity", { name: "x", logo: "data:image/gif;base64,R0lGODlh" }, A.token)).status === 400, "gif rejected");
  const big = "data:image/png;base64," + Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]), Buffer.alloc(600 * 1024)]).toString("base64");
  ok((await call("setOfficeIdentity", { name: "x", logo: big }, A.token)).status === 400, "oversize logo rejected");
  ok((await must("getAll", {}, A.token)).officeIdentity.logo === png, "logo unchanged after rejects");
  // الكاتب ما يقدرش يبدل ولا يفعل
  const clerkId = (await must("officeCreateMember", { name: "كاتب وهمي", username: "clerk.id", password: "Pass1234", teamRole: "clerk" }, A.token)).id;
  const clerk = (await must("login", { username: "clerk.id", password: "Pass1234" })).token;
  ok((await call("setOfficeIdentity", { name: "سرقة" }, clerk)).status === 403, "clerk set identity 403");
  ok((await call("redeemIdentityCode", { code: codeA }, clerk)).status === 403, "clerk redeem 403");
  ok((await must("getAll", {}, clerk)).officeIdentity.name === "مكتب أ للمحاماة مثال", "clerk sees office identity");
  // صفحة الموكّل: سميت المكتب واللوغو
  const clientId = (await must("saveClient", { id: null, firstName: "موكل", lastName: "مثال" }, A.token)).id;
  const caseId = (await must("saveCase", { id: null, clientId, subject: "قضية مثال" }, A.token)).id;
  const share = await must("setCaseShare", { caseId, mode: "create" }, A.token);
  const pub = await (await fetch(`${base}/api/public/case?token=${share.token}`)).json();
  ok(pub.officeName === "مكتب أ للمحاماة مثال" && pub.officeLogo === png, "client share page identity");
  // مسح اللوغو يرجع fallback
  await must("setOfficeIdentity", { name: "مكتب أ للمحاماة مثال", logo: "" }, A.token);
  ok((await must("getAll", {}, A.token)).officeIdentity.logo === "", "logo cleared -> BARON fallback");
  console.log(`office-identity tests: ${n}/${n} passed`);
} finally { server.kill(); }
