#!/usr/bin/env node
// Fills in the AUR package for a release: its version, and the SHA-256 of the `.deb` and of the license.
//
//   node packaging/aur/render.mjs <version> <deb> <folder>
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const [version, deb, folder] = process.argv.slice(2);
if (!folder || !/^\d+\.\d+\.\d+(?:-beta\.\d+)?$/.test(version)) throw new Error("Usage: node packaging/aur/render.mjs <version> <deb> <folder>");

const here = (name) => fileURLToPath(new URL(name, import.meta.url));
const sha256 = (path) => createHash("sha256").update(readFileSync(path)).digest("hex");
const values = {
  VERSION: version,
  // pacman allows no hyphen, and knows that 0.2.0beta.1 comes before 0.2.0.
  PKGVER: version.replace("-", ""),
  DEB_SHA256: sha256(deb),
  LICENSE_SHA256: sha256(here("../../LICENSE")),
};

mkdirSync(folder, { recursive: true });
for (const name of ["PKGBUILD", ".SRCINFO"]) {
  const text = readFileSync(here(`${name}.template`), "utf8").replace(/@([A-Z\d_]+)@/g, (_, key) => {
    if (!Object.hasOwn(values, key)) throw new Error(`${name}.template asks for ${key}, which nobody knows.`);
    return values[key];
  });
  writeFileSync(join(folder, name), text);
}
