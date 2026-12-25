// Drawing kit for the ALM mark. Everything returns SVG strings.
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { sin, cos, PI, sqrt, hypot, atan2 } = Math;
export const n = (v) => String(+(+v).toFixed(1)).replace(/^(-?)0\./, "$1.");
export const rad = (d) => (d * PI) / 180;

export function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ------------------------------------------------------------------ palette
export const C = {
  void: "#050816", night: "#0B1228", navy: "#12397A", blue: "#4FB8FF", sky: "#8AD5FF", ice: "#DDF4FF",
  meat: "#C46631", meatL: "#EFA670", meatD: "#86381B", meatX: "#3A1408", pasta: "#F2C14E", pastaL: "#FFE9AE", pastaD: "#A8690F",
};

// ------------------------------------------------------------------ defs
const stops = (st) =>
  st.map(([o, c, a]) => `<stop offset="${o}" stop-color="${c}"${a === undefined ? "" : ` stop-opacity="${a}"`}/>`).join("");

export class Art {
  constructor(prefix) { this.p = prefix; this.seen = new Map(); this.defs = []; }
  add(key, make) {
    let id = this.seen.get(key);
    if (!id) { id = this.p + this.seen.size.toString(36); this.seen.set(key, id); this.defs.push(make(id)); }
    return id;
  }
  /** Linear gradient. Box units by default; pass user:true for drawing units. */
  lin(st, x1 = 0, y1 = 0, x2 = 0, y2 = 1, user = false) {
    const s = `x1="${+(+x1).toFixed(2)}" y1="${+(+y1).toFixed(2)}" x2="${+(+x2).toFixed(2)}" y2="${+(+y2).toFixed(2)}"${user ? ' gradientUnits="userSpaceOnUse"' : ""}`;
    return `url(#${this.add("l" + s + stops(st), (id) => `<linearGradient id="${id}" ${s}>${stops(st)}</linearGradient>`)})`;
  }
  rad(st, cx, cy, r, fx, fy, user = true) {
    const s = `cx="${n(cx)}" cy="${n(cy)}" r="${n(r)}"${fx === undefined ? "" : ` fx="${n(fx)}" fy="${n(fy)}"`}${user ? ' gradientUnits="userSpaceOnUse"' : ""}`;
    return `url(#${this.add("r" + s + stops(st), (id) => `<radialGradient id="${id}" ${s}>${stops(st)}</radialGradient>`)})`;
  }
  blur(dev) {
    return `url(#${this.add("b" + dev, (id) => `<filter id="${id}" x="-60%" y="-60%" width="220%" height="220%"><feGaussianBlur stdDeviation="${dev}"/></filter>`)})`;
  }
  clip(shape) { return `url(#${this.add("c" + shape, (id) => `<clipPath id="${id}">${shape}</clipPath>`)})`; }
  raw(key, make) { return `url(#${this.add(key, make)})`; }
  svg(w, h, body, title, vb) {
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${vb ?? `0 0 ${w} ${h}`}" role="img" aria-label="${title}"><title>${title}</title><defs>${this.defs.join("")}</defs>${body}</svg>\n`;
  }
}

// ------------------------------------------------------------------ shapes
/** What `part` does unless somebody wants to move the parts: nothing, so the mark has no names in it. */
export const PLAIN = (_name, svg) => svg;
/** Smooth closed path through points. */
export function smooth(pts) {
  const m = pts.length, at = (i) => pts[(i + m) % m];
  let d = `M${n(pts[0][0])} ${n(pts[0][1])}`;
  for (let i = 0; i < m; i++) {
    const [a, b, c, e] = [at(i - 1), at(i), at(i + 1), at(i + 2)];
    d += `C${n(b[0] + (c[0] - a[0]) / 6)} ${n(b[1] + (c[1] - a[1]) / 6)} ${n(c[0] - (e[0] - b[0]) / 6)} ${n(c[1] - (e[1] - b[1]) / 6)} ${n(c[0])} ${n(c[1])}`;
  }
  return d + "Z";
}
/** The hand-rolled outline of a meatball: never a perfect circle. */
export function lumpy(R, seed = 3, amp = 1, count = 36) {
  const r = rng(seed), ph = [0, 1, 2, 3].map(() => r() * 6.28), out = [];
  for (let i = 0; i < count; i++) {
    const a = (i / count) * 2 * PI;
    const k = 1 + amp * (0.005 * sin(3 * a + ph[0]) + 0.007 * sin(5 * a + ph[1]) + 0.009 * sin(11 * a + ph[2]) + 0.012 * (r() - 0.5));
    out.push([R * k * cos(a), R * k * sin(a)]);
  }
  return smooth(out);
}
export const circ = (x, y, r, fill, more = "") => `<circle cx="${n(x)}" cy="${n(y)}" r="${n(r)}" fill="${fill}" ${more}/>`;
export const ell = (x, y, rx, ry, fill, more = "") => `<ellipse cx="${n(x)}" cy="${n(y)}" rx="${n(rx)}" ry="${n(ry)}" fill="${fill}" ${more}/>`;
export const path = (d, fill, more = "") => `<path d="${d}" fill="${fill}" ${more}/>`;
export const g = (t, ...body) => `<g ${t.includes("=") ? t : `transform="${t}"`}>${body.join("")}</g>`;
export const star4 = (x, y, r, k = 0.13) =>
  `M${n(x)} ${n(y - r)}Q${n(x + r * k * 0.4)} ${n(y - r * k * 0.4)} ${n(x + r)} ${n(y)}Q${n(x + r * k * 0.4)} ${n(y + r * k * 0.4)} ${n(x)} ${n(y + r)}Q${n(x - r * k * 0.4)} ${n(y + r * k * 0.4)} ${n(x - r)} ${n(y)}Q${n(x - r * k * 0.4)} ${n(y - r * k * 0.4)} ${n(x)} ${n(y - r)}Z`;

export function stars(seed, w, h, count, ok, big = 4) {
  const r = rng(seed); let dots = ["", "", ""], s = "";
  for (let i = 0; i < count; i++) {
    const x = r() * w, y = r() * h, q = r(), k = q < 0.6 ? 0 : q < 0.9 ? 1 : 2;
    if (ok(x, y, 6)) dots[k] += `M${n(x)} ${n(y)}h.01`;
  }
  for (let i = 0, t = 0; i < big && t < 400; t++) {
    const x = r() * w, y = r() * h, z = 9 + r() * 12;
    if (ok(x, y, 60)) { s += star4(x, y, z); i++; }
  }
  return `<g fill="none" stroke="#DDF4FF" stroke-linecap="round"><path d="${dots[0]}" stroke-width="2" opacity=".45"/><path d="${dots[1]}" stroke-width="3" opacity=".6"/><path d="${dots[2]}" stroke-width="4.4" opacity=".85"/></g><path d="${s}" fill="#EAF6FF"/>`;
}

// ------------------------------------------------------------------ type
let face;
/** Read for the first word, so that a drawing without words needs none of the packages. */
function bebas() {
  if (!face) {
    const font = require("opentype.js").parse(new Uint8Array(readFileSync(require.resolve("@fontsource/bebas-neue/files/bebas-neue-latin-400-normal.woff"))).buffer);
    face = { font, CAP: font.charToGlyph("H").getMetrics().yMax };
  }
  return face;
}
/** Outline a line of Bebas Neue. Fit by width or cap height. `map` bends every point (u 0..1 across, v 0..1 up). */
export function type(text, { x = 0, y = 0, width, cap, track = 0.02, map } = {}) {
  const { font, CAP } = bebas();
  const em = font.unitsPerEm, glyphs = font.stringToGlyphs(text), pen = [];
  let at = 0;
  glyphs.forEach((gl, i) => { pen.push(at); at += gl.advanceWidth + track * em + (glyphs[i + 1] ? font.getKerningValue(gl, glyphs[i + 1]) : 0); });
  const l = glyphs[0].getMetrics().xMin, last = glyphs.at(-1), end = pen.at(-1) + last.getMetrics().xMax, span = end - l;
  const k = width ? width / span : cap / CAP;
  const pt = map ? (px, py) => map((px - l) / span, py / CAP) : (px, py) => [x + (px - l) * k, y - py * k];
  let d = "";
  glyphs.forEach((gl, i) => {
    for (const c of gl.path.commands) {
      if (c.type === "Z") { d += "Z"; continue; }
      const q = [];
      if (c.x1 !== undefined) q.push(pt(pen[i] + c.x1, c.y1));
      if (c.x2 !== undefined) q.push(pt(pen[i] + c.x2, c.y2));
      q.push(pt(pen[i] + c.x, c.y));
      d += c.type + q.map(([a, b]) => `${n(a)} ${n(b)}`).join(" ");
    }
  });
  return { d, w: span * k, cap: CAP * k };
}

// ------------------------------------------------------------------ materials
export const STEEL = [[0, "#1B2029"], [0.07, "#79838F"], [0.17, "#F6FAFF"], [0.27, "#AEB8C4"], [0.44, "#4C5561"], [0.56, "#20262F"], [0.7, "#5C6570"], [0.84, "#A58D78"], [0.93, "#4A3A30"], [1, "#12151B"]];
export const GUN = [[0, "#0B0E13"], [0.1, "#3E4650"], [0.19, "#9AA5B1"], [0.3, "#4A525D"], [0.55, "#14181F"], [0.78, "#343B45"], [0.88, "#5F534B"], [1, "#07090D"]];

export function rivet(a, x, y, r, brass = false) {
  const f = brass
    ? a.rad([[0, "#FFF1C4"], [0.35, "#D79A3B"], [1, "#4E2B0A"]], 0.35, 0.3, 0.75, undefined, undefined, false)
    : a.rad([[0, "#FFFFFF"], [0.35, "#A9B3BF"], [1, "#2A3039"]], 0.35, 0.3, 0.75, undefined, undefined, false);
  return circ(x + r * 0.15, y + r * 0.35, r * 1.2, "#05070C", 'opacity=".55"') + circ(x, y, r, f);
}

// ------------------------------------------------------------------ meat
export function meatFilter(a, { id = "m", seed = 11, f = 1, wobble = 12, bump = 1, sun = 232 } = {}) {
  // Billowed noise gives rounded crumbs with dark creases, which is what ground meat does. Fine noise is the sear.
  return a.raw("meat" + id, (i) =>
    `<filter id="${i}" x="-12%" y="-12%" width="124%" height="124%" color-interpolation-filters="sRGB">` +
    `<feTurbulence type="turbulence" baseFrequency="${0.024 * f}" numOctaves="2" seed="${seed}" result="big"/>` +
    `<feTurbulence type="fractalNoise" baseFrequency="${0.1 * f}" numOctaves="3" seed="${seed + 5}" result="fine"/>` +
    `<feComposite in="big" in2="fine" operator="arithmetic" k2="1" k3=".2" result="h"/>` +
    `<feDiffuseLighting in="h" surfaceScale="${n(24 * bump)}" diffuseConstant="1.3" lighting-color="#fff" result="d"><feDistantLight azimuth="${sun}" elevation="52"/></feDiffuseLighting>` +
    `<feSpecularLighting in="h" surfaceScale="${n(15 * bump)}" specularConstant=".9" specularExponent="16" lighting-color="#FFE0BC" result="s"><feDistantLight azimuth="${sun}" elevation="48"/></feSpecularLighting>` +
    `<feDisplacementMap in="SourceGraphic" in2="big" scale="${wobble}" xChannelSelector="R" yChannelSelector="G" result="g"/>` +
    `<feComposite in="d" in2="g" operator="arithmetic" k1=".86" k3=".2" result="lit"/>` +
    `<feComposite in="s" in2="g" operator="arithmetic" k1="1" result="shine"/>` +
    `<feComposite in="lit" in2="shine" operator="arithmetic" k2="1" k3=".62" result="both"/>` +
    `<feComposite in="both" in2="g" operator="in"/></filter>`);
}
/** Parsley and parmesan, lying on the sphere. [x, y, turn, kind] in units of R. */
export const HERBS = [[-0.42, -0.5, 20, 0], [-0.7, -0.05, 60, 0], [-0.32, 0.1, -30, 1], [-0.52, 0.62, 10, 0], [0.1, 0.72, -20, 1], [0.38, -0.62, 40, 0], [-0.68, -0.34, 80, 1], [0.28, 0.56, 70, 0], [-0.12, 0.88, 5, 0], [-0.78, 0.4, -50, 1], [-0.05, -0.74, 10, 1]];
export function herbs(R, list = HERBS, s = 1) {
  return list.map(([x, y, t, k]) => {
    const d = hypot(x, y), sq = sqrt(1 - Math.min(0.92, d * d)), dir = (atan2(y, x) * 180) / PI, z = R * 0.052 * s;
    const leaf = `M${n(-z * 1.5)} 0C${n(-z)} ${n(-z * 1.1)} ${n(-z * 0.2)} ${n(-z * 0.5)} ${n(z * 0.1)} ${n(-z * 1.2)}C${n(z * 0.7)} ${n(-z * 0.4)} ${n(z * 1.6)} ${n(-z * 0.5)} ${n(z * 1.4)} ${n(z * 0.2)}C${n(z * 0.6)} ${n(z * 0.3)} ${n(z * 0.5)} ${n(z)} ${n(-z * 0.3)} ${n(z * 0.7)}C${n(-z * 0.7)} ${n(z * 0.4)} ${n(-z)} ${n(z * 0.6)} ${n(-z * 1.5)} 0Z`;
    const crumb = `M${n(-z)} ${n(-z * 0.3)}L${n(-z * 0.2)} ${n(-z * 0.75)}L${n(z)} ${n(-z * 0.35)}L${n(z * 0.75)} ${n(z * 0.45)}L${n(-z * 0.5)} ${n(z * 0.6)}Z`;
    const q = k ? crumb : leaf;
    return `<g transform="translate(${n(x * R)} ${n(y * R)}) rotate(${n(dir)}) scale(${sq.toFixed(2)} 1) rotate(${t})"><path d="${q}" transform="translate(${n(z * 0.2)} ${n(z * 0.35)})" fill="#1E0903" opacity=".6"/><path d="${q}" fill="${k ? "#FBEFD4" : "#5F9434"}"/>${k ? `<path d="M${n(-z)} ${n(-z * 0.3)}L${n(z * 0.4)} ${n(z * 0.05)}L${n(z)} ${n(-z * 0.35)}L${n(z * 0.75)} ${n(z * 0.45)}L${n(-z * 0.5)} ${n(z * 0.6)}Z" fill="#C9AE84"/>` : `<path d="M${n(-z * 1.4)} 0Q0 ${n(-z * 0.5)} ${n(z * 1.2)} 0" stroke="#A9D36B" stroke-width="${n(z * 0.28)}" fill="none"/>`}</g>`;
  }).join("");
}
export function meatball(a, R, { seed = 3, light = 1, filter = {}, herbList = HERBS, bounce = 0.9, flip = false } = {}) {
  // Lighting filters invert under a mirrored transform in some renderers. So when the scene is mirrored,
  // un-mirror the meat and move its sun instead.
  const f = flip ? -1 : 1;
  const id = a.add("ball" + R + seed, (i) => `<path id="${i}" d="${lumpy(R, seed)}"/>`), use = (more) => `<use href="#${id}" ${more}/>`, clip = a.clip(use(""));
  const base = a.rad([[0, "#E59A62"], [0.2, "#C8733C"], [0.48, "#9A4A24"], [0.76, "#5E2612"], [1, "#2A0E06"]], -R * 0.34 * f, -R * 0.4, R * 1.6);
  const sear = [[-0.5, 0.36, 0.3, 0.2, -30], [0.2, 0.5, 0.34, 0.2, 10], [-0.2, -0.78, 0.34, 0.12, -8], [-0.82, -0.1, 0.12, 0.3, 0], [0.6, -0.5, 0.2, 0.22, 30], [0.02, 0.06, 0.22, 0.12, 20]]
    .map(([x, y, rx, ry, t]) => `<ellipse cx="${n(x * R)}" cy="${n(y * R)}" rx="${n(rx * R)}" ry="${n(ry * R)}" transform="rotate(${t} ${n(x * R)} ${n(y * R)})"/>`).join("");
  const shade = a.rad([[0.5, "#120402", 0], [0.78, "#120402", 0.5], [1, "#0A0204", 0.95]], -R * 0.3, -R * 0.36, R * 1.36);
  return (
    (flip ? '<g transform="scale(-1 1)">' : "") + `<g filter="${meatFilter(a, { ...filter, sun: flip ? 308 : 232 })}">${use(`fill="${base}"`)}<g clip-path="${clip}" fill="#4A1C0C" opacity=".5" filter="${a.blur(n(R * 0.05))}">${sear}</g></g>` + (flip ? "</g>" : "") +
    herbs(R, herbList) + use(`fill="${shade}"${light < 1 ? ` opacity="${light}"` : ""}`) +
    // light coming back off the beam: a thin cool edge on the side that faces it
    (bounce ? `<g clip-path="${clip}" opacity="${bounce}">${use(`fill="none" stroke="${a.lin([[0.55, "#4FB8FF", 0], [0.8, "#4FB8FF", 0.6], [1, "#9ADBFF", 0.9]], 0, 0, 1, 0.15)}" stroke-width="${n(R * 0.07)}" filter="${a.blur(n(R * 0.025))}"`)}</g>` : ""));
}

// ------------------------------------------------------------------ belt
export function belt(a, R, y, h, bow, rivets = 13) {
  const w0 = sqrt(R * R - y * y) + 2, y1 = y + h, w1 = sqrt(R * R - y1 * y1) + 2;
  const at = (u, t) => { const w = w0 + (w1 - w0) * t, x = -w * cos(u); return [x, y + h * t + bow * sin(u)]; };
  const band = `M${n(-w0)} ${n(y)}A${n(w0)} ${n(bow)} 0 0 0 ${n(w0)} ${n(y)}L${n(w1)} ${n(y1)}A${n(w1)} ${n(bow)} 0 0 1 ${n(-w1)} ${n(y1)}Z`;
  const f = a.lin([[0, "#1A1512"], [0.16, "#75685C"], [0.3, "#C9BBA8"], [0.45, "#6A5C50"], [0.72, "#29221E"], [1, "#0B0808"]], -w0, 0, w0, 0, true);
  let r = "";
  for (let i = 0; i < rivets; i++) { const u = PI * ((i + 0.5) / rivets), [x, yy] = at(u, 0.5); r += `<g transform="translate(${n(x)} ${n(yy)}) scale(${Math.max(0.35, sin(u)).toFixed(2)} 1)">${rivet(a, 0, 0, h * 0.17, true)}</g>`; }
  return path(band, "#0A0302", `transform="translate(0 ${n(h * 0.22)})" opacity=".55" filter="${a.blur(n(h * 0.12))}"`) + path(band, f) +
    `<path d="M${n(-w0)} ${n(y + 1.5)}A${n(w0)} ${n(bow)} 0 0 0 ${n(w0)} ${n(y + 1.5)}" fill="none" stroke="#F3DFC4" stroke-width="${n(h * 0.06)}" opacity=".45"/>` + r;
}

// ------------------------------------------------------------------ reel
/** Flat reel art, radius 100, to be set in perspective by the caller. */
export function reelFace(a, { holes = 5, pack = 82, spin = -90, hub = 1 } = {}) {
  const hr = 23.5, at = 57, P = [];
  for (let i = 0; i < holes; i++) { const t = rad(spin + (360 / holes) * i); P.push([at * cos(t), at * sin(t)]); }
  const hole = (x, y, r) => `M${n(x - r)} ${n(y)}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0Z`;
  const plate = `M-100 0a100 100 0 1 0 200 0a100 100 0 1 0 -200 0Z` + P.map(([x, y]) => hole(x, y, hr)).join("");
  // Lathe-turned metal: opposing wedges of light around the hub.
  const wedge = (t, w, c, o) => { const x = (q) => `${n(130 * cos(rad(q)))} ${n(130 * sin(rad(q)))}`; return `<path d="M0 0L${x(t - w)}L${x(t + w)}Z" fill="${c}" opacity="${o}"/>`; };
  const sheen = [[-128, 17, "#fff", 0.95], [52, 14, "#fff", 0.6], [-58, 15, "#1A1F28", 0.55], [128, 19, "#1A1F28", 0.6], [-170, 12, "#2A313B", 0.45], [10, 10, "#DCE8F5", 0.4], [88, 9, "#C39B78", 0.45]].map((q) => wedge(...q)).join("");
  let turns = ""; for (let r = 26; r < pack; r += 4.5) turns += `<circle r="${n(r)}"/>`;
  return (
    circ(0, 0, 97, "#07090E") + circ(0, 0, pack, a.rad([[0.2, "#2A1C16"], [0.75, "#15100F"], [1, "#0A0809"]], 0, 0, pack)) +
    `<g fill="none" stroke="#6B4A36" stroke-width="1" opacity=".55">${turns}</g>` +
    `<g clip-path="${a.clip(`<circle r="${pack}"/>`)}" opacity=".5" filter="${a.blur(4)}">${wedge(-130, 12, "#C79A78", 0.8)}${wedge(50, 9, "#8FB6D8", 0.6)}</g>` +
    `<g clip-path="${a.clip(`<path clip-rule="evenodd" d="${plate}"/>`)}">${path(plate, "#8E99A6", 'fill-rule="evenodd"')}<g filter="${a.blur(7)}">${sheen}</g></g>` +
    `<g fill="none"><circle r="97.5" stroke="${a.lin([[0, "#FFFFFF"], [0.4, "#8C97A4"], [0.75, "#2A303A"], [1, "#7E8895"]], 0, 0, 1, 1)}" stroke-width="5"/><circle r="91" stroke="#1C222B" stroke-width="1.6" opacity=".6"/><circle r="89.4" stroke="#fff" stroke-width="1" opacity=".5"/>` +
    P.map(([x, y]) => `<circle cx="${n(x)}" cy="${n(y)}" r="${hr + 0.6}" stroke="${a.lin([[0, "#1B2029"], [0.5, "#56606C"], [1, "#FFFFFF"]], 0, 0, 1, 1)}" stroke-width="3"/>`).join("") + `</g>` +
    (hub ? circ(1.5, 3, 21, "#05070C", 'opacity=".5"') + circ(0, 0, 19, a.lin([[0, "#FFFFFF"], [0.45, "#98A3B0"], [1, "#2B313B"]], 0, 0, 1, 1)) +
      circ(0, 0, 13, a.lin([[0, "#39414C"], [0.6, "#A7B2BE"], [1, "#F4F9FF"]], 0, 0, 1, 1)) + circ(0, 0, 6.5, "#0B0E14") + circ(-0.8, -0.8, 4, a.lin([[0, "#E8EFF7"], [1, "#4B545F"]], 0, 0, 1, 1)) : ""));
}
/** A reel in space: face squashed by the camera turn, film and back flange behind it. */
export function reel(a, x, y, r, { yaw = 25, deep = 0.2, side = 1, part = PLAIN, ...o } = {}) {
  const k = cos(rad(yaw)), t = r * deep * side, s = r / 100;
  const rim = (dx, rr, f) => `<ellipse cx="${n(dx)}" rx="${n(rr * k)}" ry="${n(rr)}" fill="${f}"/>`;
  const steel = a.lin([[0, "#E9F0F8"], [0.3, "#77828E"], [0.6, "#262C35"], [0.85, "#6F6259"], [1, "#1A1D23"]]);
  const pk = (o.pack ?? 82) * s, film = a.lin([[0, "#4A3428"], [0.25, "#8A5D3C"], [0.42, "#1D1512"], [0.8, "#120D0C"], [1, "#2B1E18"]]);
  let edges = ""; for (let i = 1; i < 6; i++) edges += `<ellipse cx="${n(t * (0.12 + i * 0.13))}" rx="${n(pk * k)}" ry="${n(pk)}"/>`;
  return `<g transform="translate(${n(x)} ${n(y)})">` + rim(t, r, steel) + rim(t * 0.9, r * 0.97, "#0A0D13") +
    `<path d="M0 ${n(-pk)}H${n(t * 0.85)}A${n(pk * k)} ${n(pk)} 0 0 ${side > 0 ? 1 : 0} ${n(t * 0.85)} ${n(pk)}H0Z" fill="${film}"/><g fill="none" stroke="#C08A58" stroke-width="${n(r * 0.008)}" opacity=".45">${edges}</g>` +
    rim(t * 0.08, r, steel) + `<g transform="scale(${n(1)}) matrix(${(k * s).toFixed(3)} 0 0 ${s.toFixed(3)} 0 0)">${part("reel", reelFace(a, o))}</g></g>`;
}

// ------------------------------------------------------------------ lens
/** Cylinder section between x0 and x1, axis along x, end faces squashed by k. */
export const drum = (x0, r0, x1, r1, k, fill, more = "") =>
  path(`M${n(x0)} ${n(-r0)}A${n(r0 * k)} ${n(r0)} 0 0 0 ${n(x0)} ${n(r0)}L${n(x1)} ${n(r1)}A${n(r1 * k)} ${n(r1)} 0 0 0 ${n(x1)} ${n(-r1)}Z`, fill, more);

export function lens(a, r, { yaw = 25, len = 1, x0 = 0, on = 1, knurl = 26 } = {}) {
  const k = sin(rad(yaw)), c = cos(rad(yaw)) * len, X = (v) => x0 + v * r * c;
  const st = a.lin(STEEL), gun = a.lin(GUN), face = a.lin([[0, "#E8EFF7"], [0.4, "#7C8793"], [1, "#1B2028"]], 0, 0, 1, 1);
  const q = (x, rr, f, m = "") => ell(x, 0, rr * k, rr, f, m);
  const edge = (x, rr, o = 0.8) => `<path d="M${n(x)} ${n(-rr)}A${n(rr * k)} ${n(rr)} 0 0 0 ${n(x)} ${n(rr)}" fill="none" stroke="#fff" stroke-width="${n(r * 0.018)}" opacity="${o * 0.6}"/>`;
  let out = "";
  // flange bolted to the ball
  out += q(X(-0.02), r * 1.16, "#120403", `opacity=".6" filter="${a.blur(n(r * 0.09))}" transform="translate(${n(-r * 0.04)} ${n(r * 0.09)})"`);
  out += drum(X(0), r * 1.1, X(0.16), r * 1.1, k, st) + q(X(0.16), r * 1.1, face);
  for (let i = 0; i < 10; i++) { const t = (i / 10) * 2 * PI + 0.2; out += `<g transform="translate(${n(X(0.16) + r * 0.98 * k * cos(t))} ${n(r * 0.98 * sin(t))}) scale(${Math.max(0.55, k).toFixed(2)} 1)">${rivet(a, 0, 0, r * 0.052)}</g>`; }
  // barrel, focus ring, barrel, hood
  out += drum(X(0.16), r * 0.8, X(0.62), r * 0.8, k, gun) + edge(X(0.36), r * 0.8, 0.4);
  out += drum(X(0.62), r * 0.92, X(1.22), r * 0.92, k, st);
  let ribs = "";
  for (let i = 1; i < knurl; i++) { const t = PI * (i / knurl) - PI / 2, y = r * 0.92 * sin(t), dx = -r * 0.92 * k * cos(t); ribs += `M${n(X(0.7) + dx)} ${n(y)}H${n(X(1.14) + dx)}`; }
  out += `<path d="${ribs}" stroke="#0C0F15" stroke-width="${n(r * 0.032)}" opacity=".75"/><path d="${ribs}" transform="translate(0 ${n(r * 0.022)})" stroke="#fff" stroke-width="${n(r * 0.012)}" opacity=".35"/>`;
  out += q(X(1.22), r * 0.92, face) + drum(X(1.22), r * 0.82, X(1.5), r * 0.82, k, gun);
  out += drum(X(1.5), r * 0.9, X(2.05), r * 1.0, k, st) + edge(X(1.62), r * 0.915, 0.5) + edge(X(1.93), r * 0.98, 0.7);
  // front element
  const F = X(2.05), glass = r * 0.86;
  out += q(F, r, a.lin([[0, "#FFFFFF"], [0.35, "#9AA6B3"], [0.7, "#2B323C"], [1, "#8FA9C2"]], 0, 0, 1, 1)) + q(F, r * 0.93, "#0A1020");
  if (on) {
    const cx = F - glass * k * 0.12;
    out += q(F, glass, a.rad([[0, "#FFFFFF"], [0.3, "#F2FBFF"], [0.48, "#A9E1FF"], [0.68, "#4FB8FF"], [0.88, "#1766C4"], [1, "#0B2A66"]], 0.45, 0.5, 0.56, undefined, undefined, false));
    out += `<g fill="none" stroke="#fff"><ellipse cx="${n(cx)}" rx="${n(glass * 0.78 * k)}" ry="${n(glass * 0.78)}" stroke-width="${n(r * 0.02)}" opacity=".45"/><ellipse cx="${n(cx)}" rx="${n(glass * 0.56 * k)}" ry="${n(glass * 0.56)}" stroke-width="${n(r * 0.024)}" opacity=".6"/></g>`;
  } else {
    out += q(F, glass, a.rad([[0, "#27426B"], [0.6, "#0E1E3D"], [1, "#060B18"]], 0.4, 0.35, 0.7, undefined, undefined, false));
  }
  return { svg: out, x: F, r: glass, k };
}

// ------------------------------------------------------------------ eye
/** The small red eye: a porthole with a steel lid, never a light source. gaze and lid are 0..1 style numbers. */
export function eye(a, r, { squash = 0.92, gaze = [0.2, 0.05], lid = 0.3, tilt = -8, part = PLAIN } = {}) {
  const lidY = -r + 2 * r * lid;
  return `<g transform="rotate(${tilt}) scale(${squash} 1)">` +
    circ(r * 0.05, r * 0.16, r * 1.36, "#140403", `opacity=".6" filter="${a.blur(n(r * 0.12))}"`) +
    circ(0, 0, r * 1.32, a.lin([[0, "#FFFFFF"], [0.3, "#AEB9C5"], [0.62, "#39414C"], [1, "#96A1AD"]], 0, 0, 1, 1)) +
    circ(0, 0, r * 1.14, a.lin([[0, "#20262F"], [0.6, "#6D7783"], [1, "#E6EEF6"]], 0, 0, 1, 1)) + circ(0, 0, r * 1.03, "#0D0304") +
    [0, 1, 2, 3, 4, 5].map((i) => rivet(a, r * 1.23 * cos(rad(i * 60 + 30)), r * 1.23 * sin(rad(i * 60 + 30)), r * 0.06)).join("") +
    `<g clip-path="${a.clip(`<circle r="${n(r)}"/>`)}">` +
    circ(0, 0, r, a.rad([[0, "#FF6A4D"], [0.35, "#E5231C"], [0.7, "#98100F"], [1, "#3A0406"]], r * gaze[0], r * gaze[1], r * 1.05)) +
    part("pupil", circ(r * gaze[0], r * gaze[1], r * 0.42, "#1D0204") + circ(r * gaze[0], r * gaze[1], r * 0.62, "none", `stroke="#FF8A6B" stroke-width="${n(r * 0.05)}" opacity=".55"`)) +
    part("lid", `<path d="M${n(-r * 1.1)} ${n(-r * 1.1)}H${n(r * 1.1)}V${n(lidY)}Q0 ${n(lidY + r * 0.2)} ${n(-r * 1.1)} ${n(lidY)}Z" fill="#160304" opacity=".55" transform="translate(0 ${n(r * 0.14)})"/>` +
    `<path d="M${n(-r * 1.1)} ${n(-r * 1.1)}H${n(r * 1.1)}V${n(lidY)}Q0 ${n(lidY + r * 0.2)} ${n(-r * 1.1)} ${n(lidY)}Z" fill="${a.lin([[0, "#6B7581"], [0.45, "#C9D3DE"], [0.8, "#7A8490"], [1, "#3B434E"]])}"/>`) +
    `</g>` + ell(r * (gaze[0] - 0.26), r * (gaze[1] - 0.12), r * 0.13, r * 0.17, "#fff", 'opacity=".95"') + `</g>`;
}

// ------------------------------------------------------------------ noodles
export function noodle(a, d, w) {
  const id = a.add("n" + d, (i) => `<path id="${i}" d="${d}"/>`);
  const s = (c, k, t = 0) => `<use href="#${id}" stroke="${c}" stroke-width="${n(w * k)}"${t ? ` x="${n(-w * t)}" y="${n(-w * t)}"` : ""}/>`;
  return `<g fill="none" stroke-linecap="round" stroke-linejoin="round">` + s("#5E3506", 1) + s("#C98A22", 0.88) + s(C.pasta, 0.68, 0.05) + s("#FBD878", 0.4, 0.11) + s("#FFF6D6", 0.13, 0.17) + `</g>`;
}

// ------------------------------------------------------------------ beam
/**
 * Light in haze: brightest at the glass, falling away fast, soft at the edges, softer with distance.
 * One gradient seen through one soft mask. Stacked translucent blurs band badly at low alpha.
 * Local frame, axis along +x.
 */
export function beam(a, r0, len, spread, { gain = 1, rays = 1, dust = 60, seed = 4 } = {}) {
  const r1 = r0 + len * Math.tan(rad(spread)), apex = -r0 / Math.tan(rad(spread)), L = len - apex, o = (x) => (x - apex) / L;
  const fill = a.rad([[o(0), "#F6FDFF", 1], [o(len * 0.05), "#DFF4FF", 0.94], [o(len * 0.14), "#A4DDFF", 0.78], [o(len * 0.28), "#66BEFC", 0.56], [o(len * 0.5), "#439BEC", 0.33], [o(len * 0.75), "#3480D6", 0.14], [1, "#2A6CC4", 0]].map(([x, c, q]) => [+x.toFixed(3), c, +Math.min(1, q * gain).toFixed(3)]), apex, 0, L);
  const w = (p, q) => `M${n(-r0 * 0.2)} ${n(r0 * p)}L${n(len)} ${n(r1 * p)}V${n(r1 * q)}L${n(-r0 * 0.2)} ${n(r0 * q)}Z`;
  const box = `x="${n(-r0)}" y="${n(-r1 * 1.4)}" width="${n(len + r0)}" height="${n(r1 * 2.8)}"`;
  const soft = (k, dev, o2, list) => `<g opacity="${o2}" filter="${a.blur(n(len * dev))}">${list.map(([p, q, v]) => path(w(p * k, q * k), "#fff", v < 1 ? `opacity="${v}"` : "")).join("")}</g>`;
  const mask = a.add(`bm${r0}${len}${spread}`, (i) => `<mask id="${i}" maskUnits="userSpaceOnUse" ${box}>` +
    soft(1, 0.024, 0.42, [[-1.06, 1.06, 1]]) + soft(1, 0.007, 0.4, [[-0.95, 0.95, 1]]) + soft(1, 0.026, 0.4, [[-0.6, 0.58, 1]]) +
    (rays ? soft(1, 0.005, 0.3 * rays, [[-0.9, -0.62, 0.7], [-0.5, -0.36, 0.6], [-0.08, 0.1, 0.5], [0.3, 0.42, 0.6], [0.6, 0.88, 0.7]]) : "") + `</mask>`);
  const rnd = rng(seed), motes = ["", ""];
  for (let i = 0; i < dust; i++) { const x = len * (0.06 + 0.86 * rnd()), h = r0 + (r1 - r0) * (x / len), y = h * (rnd() * 1.7 - 0.85); motes[i % 2] += `M${n(x)} ${n(y)}h.01`; }
  return `<rect ${box} fill="${fill}" mask="url(#${mask})"/>` +
    (dust ? `<g fill="none" stroke="#EAF7FF" stroke-linecap="round"><path d="${motes[0]}" stroke-width="${n(len * 0.0018 + 1)}" opacity=".5"/><path d="${motes[1]}" stroke-width="${n(len * 0.0028 + 1)}" opacity=".32"/></g>` : "");
}
export function bloom(a, r, k = 1) {
  return circ(0, 0, r * 3.6, a.rad([[0, "#CDEEFF", 0.6 * k], [0.25, "#6FC6FF", 0.3 * k], [0.6, "#3E93E6", 0.08 * k], [1, "#2A6CC4", 0]], 0, 0, r * 3.6));
}

// ------------------------------------------------------------------ badge
export function badge(a, inner, { ring = 26, rx = 228, bg } = {}) {
  const fr = (i, more) => `<rect x="${i}" y="${i}" width="${1024 - 2 * i}" height="${1024 - 2 * i}" rx="${rx - i * 0.94}" ${more}/>`;
  const edge = a.lin([[0, "#EAF8FF"], [0.22, C.blue], [0.5, "#0F4793"], [0.76, "#2F93E6"], [1, "#CFEFFF"]], 0.08, 0, 0.92, 1);
  return fr(0, `fill="${edge}"`) + fr(ring - 7, 'fill="#04102B"') + `<g clip-path="${a.clip(fr(ring, ""))}">${fr(ring, `fill="${bg}"`)}${inner}</g>` +
    fr(ring + 1, `fill="none" stroke="${C.sky}" stroke-width="2.5" opacity=".55"`);
}

// ------------------------------------------------------------------ small sizes
/** Pixel-fitted drawings for 32 and 16. No legs, rivets or stars: two reels, a ball, a lens and the beam. */
export function smallBadge(a, size, inner, { ring, bg, rx = 0.223 }) {
  const fr = (i, more) => `<rect x="${i}" y="${i}" width="${size - 2 * i}" height="${size - 2 * i}" rx="${n(size * rx - i)}" ${more}/>`;
  return fr(0, `fill="${ring}"`) + fr(1, `fill="${bg}"`) + `<g clip-path="${a.clip(fr(1, ""))}">${inner}</g>`;
}

// ------------------------------------------------------------------ the name
/** Three-part name: ARTIFICIAL LIGHT over a small AND and a large MEATBALLS, one shared width. */
export function name(a, x, y, w, { top = "#FFFFFF", bottom, and = top, rule = C.blue } = {}) {
  const l1 = type("ARTIFICIAL LIGHT", { x, y: 0, width: w, track: 0.012 });
  const gap = l1.cap * 0.17, wa = w * 0.136, wm = w - wa - w * 0.03;
  const m = type("MEATBALLS", { x: x + w - wm, y: 0, width: wm, track: 0.012 });
  const an = type("AND", { x, y: 0, width: wa, track: 0.012 });
  const h = l1.cap + gap + m.cap, y1 = y + l1.cap, y2 = y + h;
  const fill = bottom ?? a.lin([[0, "#B9E6FF"], [0.55, "#74CAFF"], [1, "#4FB8FF"]], 0, -m.cap, 0, 0, true);
  return { h, w, svg: `<path d="${l1.d}" fill="${top}" transform="translate(0 ${n(y1)})"/><path d="${an.d}" fill="${and}" transform="translate(0 ${n(y2 - m.cap + an.cap + m.cap * 0.13)})"/><rect x="${n(x)}" y="${n(y2 - m.cap + an.cap + m.cap * 0.13 + an.cap * 0.22)}" width="${n(wa)}" height="${n(an.cap * 0.1)}" fill="${rule}"/><path d="${m.d}" fill="${fill}" transform="translate(0 ${n(y2)})"/>` };
}
