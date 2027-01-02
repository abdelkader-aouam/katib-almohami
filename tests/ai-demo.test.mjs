// مساعد AI ديال الديمو 2.9.0: كيجاوب محليا من معلومات المثال فقط،
// بلا شبكة وبلا بيانات حقيقية، وما كيبانش خارج وضع الديمو.
import { readFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import assert from "node:assert";
import { build } from "esbuild";

let n = 0; const ok = (c, m) => { assert(c, m); n++; };
const app = readFileSync("client/src/App.tsx", "utf8");
const ai = readFileSync("client/src/ai-demo.tsx", "utf8");

ok(app.includes("demo && data && !data.locked && vp") && app.includes("<DemoAiAssistant"), "assistant rendered only in demo");
ok(ai.includes("if (!demoActive()) return null;"), "assistant self-guards outside demo");
ok(!ai.includes("fetch(") && !ai.includes("XMLHttpRequest") && !ai.includes("api."), "assistant makes no network/api call");
ok(ai.includes("تجربة ديمو") && ai.includes("حتى حاجة ما كتتصيفط لبرا"), "demo + no-egress labelled in UI");
ok(ai.includes("شنو عندي غدا؟") && ai.includes("لخص ليا الملف") && ai.includes("شنو النماذج؟"), "suggested questions present");
for (let i = ai.indexOf("<button"); i !== -1; i = ai.indexOf("<button", i + 1)) {
  let depth = 0, j = i;
  for (; j < ai.length; j++) {
    if (ai[j] === "{") depth++;
    else if (ai[j] === "}") depth--;
    else if (ai[j] === ">" && depth === 0) break;
  }
  const tag = ai.slice(i, j);
  ok(tag.includes("onClick") || tag.includes('type="submit"'), `ai button wired: ${tag.slice(0, 60)}`);
}

const out = join(mkdtempSync(join(tmpdir(), "avocat-ai-")), "ai.mjs");
await build({ entryPoints: ["client/src/ai-demo.tsx"], bundle: true, format: "esm", outfile: out, logLevel: "silent" });
const store = new Map();
globalThis.localStorage = {
  getItem: (k) => store.get(k) ?? null,
  setItem: (k, v) => store.set(k, String(v)),
  removeItem: (k) => store.delete(k),
};
const demoOut = join(mkdtempSync(join(tmpdir(), "avocat-ai-demo-")), "demo.mjs");
await build({ entryPoints: ["client/src/demo.ts"], bundle: true, format: "esm", outfile: demoOut, logLevel: "silent" });
const demo = await import(pathToFileURL(demoOut).href);
const { answerDemoAi } = await import(pathToFileURL(out).href);
demo.enterDemo();
const data = await demo.demoCall("getAll", {});
const pad = (x) => String(x).padStart(2, "0");
const now = new Date();
const today = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;

const tomorrow = answerDemoAi("شنو عندي غدا؟", data, today);
ok(tomorrow.text.includes("11:00") && tomorrow.text.includes("نفقة وحضانة"), "tomorrow: session from fake data");
ok(tomorrow.text.includes("استئناف"), "tomorrow: deadline from fake data");
ok(tomorrow.caseId, "tomorrow answer links a case");

const summary = answerDemoAi("لخص ليا الملف", data, today);
ok(summary.text.includes("ملخص الملف") && summary.text.includes("مثال"), "file summary from fake data");
ok(summary.caseId, "summary links the case");

const named = answerDemoAi("لخص ليا ملف الكراء", data, today);
ok(named.text.includes("نزاع كراء") && named.text.includes("عقد الكراء"), "named file summary + missing doc");

const templates = answerDemoAi("شنو النماذج؟", data, today);
ok(templates.text.includes("59 نموذج"), "templates count answered");

const deadlines = answerDemoAi("الآجال القريبة", data, today);
ok(deadlines.text.includes("استئناف") && deadlines.text.includes("فات"), "deadlines incl. overdue flagged");

const missing = answerDemoAi("الوثائق الناقصة", data, today);
ok(missing.text.includes("عقد الكراء") && missing.text.includes("فاتورة"), "missing documents listed");

const unknown = answerDemoAi("شنو غادي يوقع في البورصة؟", data, today);
ok(unknown.text.includes("النسخة الحقيقية") && unknown.text.includes("الكلفة"), "unknown question explains trial limits");

console.log(`ai-demo.test: ${n} ok`);
