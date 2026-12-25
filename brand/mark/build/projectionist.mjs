// The Projectionist, ready to move: the character of take C, facing right, with a name on every part that moves.
//
//   node brand/mark/build/projectionist.mjs            writes apps/web/src/art/projectionist-rig.ts
//   node brand/mark/build/projectionist.mjs --print    prints it instead
//
// The meat needs lighting filters, which Safari draws again for every frame that anything near them moves. So it is
// a picture here, and the rig has no filter at all. The picture is only made again when the drawing of the meat
// changed. That takes a browser, and the rest takes nothing but Node.
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { ball, projector } from "./c.mjs";
import { Art, circ, ell, n, rad } from "./lib.mjs";

const R = 200, TILT = 3, LENS = 128, SHARP = 520;
/** What is around the ball in its picture, for the crumbs that stick out. */
const EDGE = 224;
const art = new URL("../../../apps/web/src/art/", import.meta.url);
const RIG = new URL("projectionist-rig.ts", art), MEAT = new URL("projectionist-meat.webp", art);

/** Moving a part must not blur anything again, so what is soft in the mark is left out or a gradient. */
class Rig extends Art {
  blur() { return "none"; }
}

const meatArt = new Art("pm"), meat = ball(meatArt, R, { flip: false });
const meatSvg = meatArt.svg(2 * EDGE, 2 * EDGE, meat, "", `${-EDGE} ${-EDGE} ${2 * EDGE} ${2 * EDGE}`);
const drawnFrom = createHash("sha256").update(meatSvg).digest("hex").slice(0, 16);

/** A wedge of light along +x. Layers soften its edges. It is longer than any room, and whoever shows it cuts it off at the screen. */
function light(a, r) {
  const far = 2400, wide = Math.tan(rad(9));
  const fill = a.lin([[0, "#EAF8FF", 0.9], [0.06, "#A4DDFF", 0.62], [0.2, "#58B6FB", 0.4], [0.5, "#3E93E6", 0.22], [1, "#2A6CC4", 0.08]], 0, 0, far, 0, true);
  // Few and unequal. WebKit rounds many thin ones at the same places, and that shows as stripes.
  const layers = [[0.5, 0.2], [0.6, 0.18], [0.69, 0.17], [0.77, 0.15], [0.84, 0.13], [0.9, 0.11], [0.96, 0.09], [1.01, 0.07], [1.06, 0.05], [1.11, 0.03]];
  return `<g fill="${fill}" opacity=".95">${layers.map(([k, strength]) => `<path opacity="${strength}" d="M0 ${n(-r * k)}L${far} ${n(-(r + far * wide) * k)}V${n((r + far * wide) * k)}L0 ${n(r * k)}Z"/>`).join("")}</g>`;
}

function rig() {
  const a = new Rig("pj");
  // The mark's lid is as tall as it shows. One that comes down needs more of it above.
  const above = `<rect x="-60" y="-120" width="120" height="88" fill="#6B7581"/>`;
  const part = (name, svg) => `<g class="pj-${name}">${name === "lid" ? above : ""}${svg}</g>`;
  const picture = `<image href="\${meat}" x="${-EDGE}" y="${-EDGE}" width="${2 * EDGE}" height="${2 * EDGE}"/>`;
  const p = projector(a, R, { flip: false, tilt: TILT, lensR: LENS, part, meat: picture });
  const at = (svg) => `<g transform="translate(${n(p.x)} ${n(p.y)}) rotate(${TILT})">${svg}</g>`;
  const cap = ell(0, 0, p.r * p.k, p.r, a.rad([[0, "#27426B"], [0.6, "#0E1E3D"], [1, "#060B18"]], 0.4, 0.35, 0.7, undefined, undefined, false));
  const glow = circ(0, 0, p.r * 2.1, a.rad([[0, "#EAF8FF", 0.7], [0.2, "#BFE9FF", 0.42], [0.45, "#5CBBFF", 0.16], [1, "#1766C4", 0]], 0, 0, p.r * 2.1));
  const body = part("light", at(light(a, p.r * 0.94))) + part("body", p.art + p.front + part("shutter", at(cap)) + part("light", at(glow)));
  return `<defs>${a.defs.join("")}</defs>${body}`;
}

const body = rig();
if (/NaN|undefined/.test(body)) throw new Error("Broken number in the drawing.");
if (/<filter|<fe[A-Z]/.test(body)) throw new Error("The rig may not have a filter in it.");
// A filter that is none is no attribute at all.
const svg = body.replaceAll(' filter="none"', "").replaceAll("`", "\\`");
const source = `// Made by brand/mark/build/projectionist.mjs. Change the drawing there and run it again.

/** What the picture of the meat was drawn from. */
export const MEAT = "${drawnFrom}";

export const VIEW_BOX = "-226 -452 560 790";

/** The parts that move are \`pj-reel\`, \`pj-lid\`, \`pj-pupil\`, \`pj-lens\`, \`pj-legs\`, \`pj-shutter\` and \`pj-light\`. */
export const projectionistRig = (meat: string): string =>
  \`${svg}\`;
`;

if (process.argv.includes("--print")) process.stdout.write(source);
else {
  const old = existsSync(RIG) ? readFileSync(RIG, "utf8") : "";
  if (!existsSync(MEAT) || !old.includes(`MEAT = "${drawnFrom}"`)) writeFileSync(MEAT, await photograph());
  writeFileSync(RIG, source);
}

async function photograph() {
  const { shoot, withPage } = await import("./render.mjs");
  return withPage(async (page) => {
    // Drawn large and made smaller, so that the crumbs are as fine as on the icon.
    const png = await shoot(page, meatSvg, 2 * SHARP);
    const url = await page.evaluate(async ([src, size]) => {
      const image = await createImageBitmap(await (await fetch(src)).blob());
      const canvas = new OffscreenCanvas(size, size), pen = canvas.getContext("2d");
      pen.imageSmoothingQuality = "high";
      pen.drawImage(image, 0, 0, size, size);
      const blob = await canvas.convertToBlob({ type: "image/webp", quality: 0.86 });
      return new Promise((done) => { const reader = new FileReader(); reader.onload = () => done(reader.result); reader.readAsDataURL(blob); });
    }, [`data:image/png;base64,${png.toString("base64")}`, SHARP]);
    return Buffer.from(url.split(",")[1], "base64");
  });
}
