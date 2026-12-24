// Draw every master: node brand/mark/build/build.mjs
import { mkdirSync, writeFileSync } from "node:fs";
const out = new URL("../", import.meta.url), LIMIT = 40_000;
for (const take of ["a", "b", "c"]) {
  const m = await import(`./${take}.mjs`), dir = new URL(`${take}/`, out);
  mkdirSync(dir, { recursive: true });
  const files = { icon: m.icon(), "icon-32": m.small(32), "icon-16": m.small(16), mono: m.mono(), lockup: m.lockup("dark"), title: m.title() };
  if (take !== "b") files["lockup-light"] = m.lockup("light"); // B's name sits on its own light, so one file serves both
  for (const [name, svg] of Object.entries(files)) {
    if (/NaN|undefined/.test(svg)) throw new Error(`${take}/${name}: broken number in the drawing`);
    if (name.startsWith("icon") && svg.length >= LIMIT) throw new Error(`${take}/${name}: ${svg.length} bytes, limit ${LIMIT}`);
    writeFileSync(new URL(`${name}.svg`, dir), svg);
    console.log(`${take}/${name}.svg`, svg.length);
  }
}
