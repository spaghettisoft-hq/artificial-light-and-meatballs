#!/usr/bin/env node
// Export every app icon from one set of SVG masters.
//
//   npm ci --prefix brand && node scripts/export-icons.mjs [a|b|c]
//
// The setting is "take" in brand/mark/mark.json. An argument tries another take without changing it.
// 32 px and below use the simplified drawings, icon-32.svg and icon-16.svg.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { shoot, shrink, withPage } from "../brand/mark/build/render.mjs";

const root = new URL("../", import.meta.url);
const take = process.argv[2] ?? JSON.parse(readFileSync(new URL("brand/mark/mark.json", root), "utf8")).take;
if (!["a", "b", "c"].includes(take)) throw new Error(`Unknown take "${take}". Use a, b or c.`);
const master = (f) => readFileSync(new URL(`brand/mark/${take}/${f}.svg`, root), "utf8");
const art = { big: master("icon"), 32: master("icon-32"), 16: master("icon-16") };

const web = new URL("apps/web/public/", root), mac = new URL("brand/icons/", root);
mkdirSync(new URL("icons/", web), { recursive: true });
mkdirSync(mac, { recursive: true });
const save = (dir, name, data) => { const url = new URL(name, dir); writeFileSync(url, data); console.log(fileURLToPath(url).slice(fileURLToPath(root).length), data.length); };

/** Set the master inside a larger canvas, as a fraction of its width. */
const nest = (svg, scale, back = "", shadow = false) => {
  const s = 1024 * scale, o = (1024 - s) / 2;
  const inner = svg.trim().replace("<svg ", `<svg x="${o}" y="${o}" width="${s}" height="${s}" `);
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024">${shadow ? '<filter id="drop" x="-20%" y="-20%" width="140%" height="140%"><feGaussianBlur stdDeviation="11"/></filter>' + `<rect x="${o}" y="${o + 12}" width="${s}" height="${s}" rx="${s * 0.223}" opacity=".32" filter="url(#drop)"/>` : ""}${back}${inner}</svg>`;
};
/** iOS cuts its own corners, so bleed the badge past them on a matching ground. */
const apple = nest(art.big, 1, `<rect width="1024" height="1024" fill="${take === "b" ? "#071334" : "#2F93E6"}"/>`);
/** macOS leaves a margin around the tile. Tiny sizes keep a thinner one so the drawing survives. */
const tile = nest(art.big, 0.8047, "", true);

function ico(images) {
  const head = Buffer.alloc(6 + 16 * images.length);
  head.writeUInt16LE(1, 2); head.writeUInt16LE(images.length, 4);
  let at = head.length;
  images.forEach(([px, png], i) => {
    const e = 6 + 16 * i;
    head.writeUInt8(px % 256, e); head.writeUInt8(px % 256, e + 1);
    head.writeUInt16LE(1, e + 4); head.writeUInt16LE(32, e + 6); head.writeUInt32LE(png.length, e + 8); head.writeUInt32LE(at, e + 12);
    at += png.length;
  });
  return Buffer.concat([head, ...images.map(([, png]) => png)]);
}
function icns(entries) {
  const parts = entries.map(([type, png]) => { const h = Buffer.alloc(8); h.write(type, "latin1"); h.writeUInt32BE(png.length + 8, 4); return Buffer.concat([h, png]); });
  const head = Buffer.alloc(8); head.write("icns", "latin1"); head.writeUInt32BE(8 + parts.reduce((n, p) => n + p.length, 0), 4);
  return Buffer.concat([head, ...parts]);
}

await withPage(async (page) => {
  // Small sizes are drawn on the pixel grid. Everything else is shrunk from one 1024 render.
  const at = async (px, big, mid, tiny) => px <= 16 ? shoot(page, tiny, px) : px <= 32 ? shoot(page, mid, px) : px === 1024 ? big : shrink(page, big, px);
  const full = await shoot(page, art.big, 1024), mac1024 = await shoot(page, tile, 1024), png = {};
  for (const px of [16, 24, 32, 48, 64, 128, 180, 192, 256, 512, 1024]) {
    png[px] = await at(px, full, art[32], art[16]);
    save(web, `icons/icon-${px}.png`, png[px]);
  }
  save(web, "favicon.svg", Buffer.from(art[32]));
  save(root, "apps/web/src/art/icon.svg", Buffer.from(art[32])); // the tab icon index.html asks for
  save(web, "favicon.ico", ico([16, 32, 48].map((px) => [px, png[px]])));
  save(web, "apple-touch-icon.png", await shrink(page, await shoot(page, apple, 1024), 180));
  const m = {};
  for (const px of [16, 32, 64, 128, 256, 512, 1024]) m[px] = await at(px, mac1024, nest(art[32], 0.94), art[16]);
  save(mac, "ALM.icns", icns([["icp4", m[16]], ["icp5", m[32]], ["ic11", m[32]], ["ic12", m[64]], ["ic07", m[128]], ["ic13", m[256]], ["ic08", m[256]], ["ic14", m[512]], ["ic09", m[512]], ["ic10", m[1024]]]));
  save(mac, "ALM-mac-1024.png", m[1024]);
});
console.log(`Exported take ${take}.`);
