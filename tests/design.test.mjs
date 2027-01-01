// اختبارات ديزاين Baron Avocat: كحلي+ذهبي، العنوان، بلا إيموجي، الأيقونات ما تبدلاتش
import { readFileSync, existsSync } from "node:fs";
import assert from "node:assert";
let n = 0; const ok = (c, m) => { assert(c, m); n++; };
const app = readFileSync("client/src/App.tsx", "utf8");
const theme = readFileSync("client/src/theme.css", "utf8");
const api = readFileSync("api/index.js", "utf8");
ok(app.includes("شنو عندك <span>اليوم؟</span>"), "headline");
ok(app.includes("زيد ملف جديد") && app.includes("baron-gold-cta"), "gold CTA");
ok(app.includes("جلسات اليوم") && app.includes("ملفات نشيطة") && app.includes("مهام مستعجلة"), "3 real stat cards");
ok(app.includes("الخدمات") && app.includes("الملفات والموكّلين") && app.includes("الجلسات والمواعيد") && app.includes("النماذج والوثائق"), "services");
ok(app.includes("محاماة · استشارات · مرافعة"), "office subtitle");
ok(![...app].some(c => { const o = c.codePointAt(0); return o >= 0x1F000 || (o >= 0x2600 && o <= 0x27BF); }), "no emoji in App.tsx");
ok(theme.includes("--bg: #04122b") && theme.includes("--accent: #e3b93c") && theme.includes("color-scheme: dark"), "navy+gold always");
ok(theme.includes(".baron-headline") && theme.includes(".baron-stat") && theme.includes(".baron-gold-cta"), "baron classes");
for (const f of ["public/icon-192.png","public/icon-512.png","public/icon-maskable-512.png","public/logo-baron-law.png"])
  ok(existsSync(f), f + " exists (unchanged)");
ok(api.includes("15 * 60 * 1000") && app.includes("15 دقيقة"), "activation code 15 minutes");
ok(JSON.parse(readFileSync("package.json","utf8")).version === "2.8.1", "version 2.8.1");
ok(JSON.parse(readFileSync("public/version.json","utf8")).versionName === "2.8.1", "version.json 2.8.1");
ok(readFileSync("public/sw.js","utf8").includes("dalil-v35"), "sw cache bumped");
ok(readFileSync("public/app.js","utf8").includes("شنو عندك"), "built app.js has headline");
ok(readFileSync("public/style.css","utf8").includes("baron-gold-cta"), "built style.css has CTA");
ok(app.includes("baron-bottom-nav") && app.includes("baron-nav-centre") && app.includes("حسابي والمزيد"), "bottom nav 5 + secondary in حسابي");
ok(!app.includes("scales.webp"), "no emoji-like scales image, gold SVG only");
ok(theme.includes(".baron-bottom-nav") && theme.includes(".baron-header-avatar"), "copy-picture header/nav css");
console.log(`design tests: ${n}/${n} passed`);
