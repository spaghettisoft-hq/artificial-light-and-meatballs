#!/usr/bin/env node
// Makes the page the desktop app shows when its server can't start, from the web app's own art, tokens
// and fonts. The app carries it, so it needs nothing from the server, and runs no code except the lines
// that pick the theme and say why.
//
//   npm --prefix apps/desktop run offline
import { copyFileSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const web = fileURLToPath(new URL("../../web/", import.meta.url));
const out = fileURLToPath(new URL("../src-tauri/offline/", import.meta.url));
const from = createRequire(join(web, "package.json"));
const load = (name) => import(pathToFileURL(from.resolve(name)));

const { createServer } = await load("vite");
const vite = await createServer({ root: web, configFile: false, logLevel: "error", appType: "custom", server: { middlewareMode: true, ws: false } });
try {
  const [{ createElement }, { renderToStaticMarkup }] = (await Promise.all([load("react"), load("react-dom/server")])).map((each) => each.default);
  const { Offline } = await vite.ssrLoadModule("/src/art/Offline.tsx");
  const sheets = await Promise.all(["/src/theme/base.css", "/src/art/art.css"].map((file) => vite.ssrLoadModule(`${file}?inline`)));
  const css = sheets.map((each) => each.default).join("\n").replace(/@font-face\s*\{[^}]*\}/g, "");
  if (!css.includes("--alm-bg-canvas")) throw new Error("The theme did not load");

  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  copyFileSync(from.resolve("@fontsource-variable/hubot-sans/files/hubot-sans-latin-wght-normal.woff2"), join(out, "hubot.woff2"));
  writeFileSync(join(out, "index.html"), `<!doctype html>
<html lang="en" data-theme="studio-dark">
<meta charset="utf-8" />
<title>Artificial Light and Meatballs</title>
<script>
  const theme = new URLSearchParams(location.search).get("theme");
  if (theme) document.documentElement.dataset.theme = theme;
</script>
<style>
@font-face { font-family: "Hubot Sans"; font-weight: 200 900; src: url("hubot.woff2") format("woff2"); }
${css}
body { --shell-drag: move; display: grid; place-content: center; justify-items: center; cursor: default; user-select: none; }
h1 { margin-top: 36px; font: 620 var(--alm-text-display) / 1.15 var(--alm-font-display); letter-spacing: -0.03em; }
p { margin-top: 12px; max-width: 34em; text-align: center; text-wrap: balance; overflow-wrap: anywhere; color: var(--alm-text-secondary); font: 440 var(--alm-text-lead) / 1.5 var(--alm-font-display); }
</style>
<body>
${renderToStaticMarkup(createElement(Offline, { size: 340 }))}
<h1>The studio is unplugged.</h1>
<p id="why">ALM could not start.</p>
<p>Choose Reload in the View menu to try again.</p>
<script>
  const why = new URLSearchParams(location.search).get("why");
  if (why) document.getElementById("why").textContent = why;
</script>
</body>
</html>
`);
} finally {
  await vite.close();
}
