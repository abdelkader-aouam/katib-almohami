// بناء الواجهة: esbuild كيجمع client/src/main.tsx إلى public/app.js،
// وTailwind CLI كيبني client/src/theme.css إلى public/style.css.
import { execFileSync } from "node:child_process";
import { build } from "esbuild";

await build({
  entryPoints: ["client/src/main.tsx"],
  bundle: true,
  minify: true,
  jsx: "automatic",
  format: "iife",
  target: ["es2020"],
  charset: "utf8",
  outfile: "public/app.js",
  // theme.css كيتبنى بوحدو بـTailwind إلى public/style.css؛
  // الاستيراد في main.tsx كيتحيد من bundle (loader خاوي) باش ما يطلبش require في المتصفح.
  loader: { ".css": "empty" },
  logLevel: "info",
});

execFileSync(
  process.platform === "win32" ? "npx.cmd" : "npx",
  ["tailwindcss", "-i", "client/src/theme.css", "-o", "public/style.css", "--minify"],
  { stdio: "inherit" },
);
