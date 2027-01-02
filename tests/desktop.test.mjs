// واجهة البيسي 2.8.6: قائمة جانبية ≥1024px، التيليفون ما كيتبدلش.
import { readFileSync } from "node:fs";
let pass=0,fail=0; const ok=(c,n)=>{c?pass++:(fail++,console.log("FAIL",n))};
const css=readFileSync("client/src/theme.css","utf8"), app=readFileSync("client/src/App.tsx","utf8");
ok(css.includes("@media (min-width:1024px)"),"desktop breakpoint");
ok(/\.baron-bottom-nav\{[^}]*flex-direction:column/.test(css),"sidebar column nav");
ok(css.includes("margin-inline-start:16.5rem"),"main offset for sidebar");
ok(css.includes(".baron-twopane{display:grid"),"two-pane grid");
ok(css.includes("@media print"),"print rules");
ok(app.includes("baron-nav-desktop-only"),"desktop-only nav items");
ok(app.includes('e.key.toLowerCase() === "k"'),"Ctrl+K search");
ok(JSON.parse(readFileSync("package.json","utf8")).version==="2.9.0","version 2.9.0");
console.log(`desktop ${pass}/${pass+fail}`); process.exit(fail?1:0);
