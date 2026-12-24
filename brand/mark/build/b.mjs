// Take B, "Full Beam": enamel badge. Flat color, heavy keylines, the beam as one hard shape.
import { Art, C, g, lumpy, n, name, path, rad, smallBadge, type } from "./lib.mjs";

const K = "#071334", TITLE = "Artificial Light and Meatballs";
const BANDS = ["#FFFFFF", "#CFEFFF", "#8AD5FF", "#4FB8FF"];
const c = (x, y, r, f, m = "") => `<circle cx="${n(x)}" cy="${n(y)}" r="${n(r)}" fill="${f}" ${m}/>`;

/** Light as stepped enamel: each band is one stop darker, and each edge is an arc centered on the lamp. */
export function wedge(a, r0, spread, len, cuts = [0.2, 0.42, 0.7]) {
  const apex = -r0 / Math.tan(rad(spread)), L = len - apex, y = (x) => (x - apex) * Math.tan(rad(spread));
  const shape = `M0 ${n(-r0)}L${n(len)} ${n(-y(len))}V${n(y(len))}L0 ${n(r0)}Z`;
  return `<g clip-path="${a.clip(`<path d="${shape}"/>`)}"><rect x="-10" y="${n(-y(len))}" width="${n(len + 10)}" height="${n(2 * y(len))}" fill="${BANDS[3]}"/>` +
    cuts.map((q, i) => [q, BANDS[i]]).reverse().map(([q, f]) => c(apex, 0, L * q + (-apex) * (1 - q), f)).join("") + `</g>`;
}

function reel(x, y, r, spin, id, a) {
  const holes = (q, s) => [0, 1, 2, 3, 4].map((i) => c(r * 0.57 * Math.cos(rad(spin + i * 72)) + s, r * 0.57 * Math.sin(rad(spin + i * 72)) + s, r * q, "#2A1612")).join("");
  return g(`translate(${n(x)} ${n(y)})`, c(0, 0, r + 9, K), c(0, 0, r, "#AFBBC9"), `<g clip-path="${a.clip(`<circle r="${r}"/>`)}">${c(-r * 0.13, -r * 0.13, r * 0.98, "#EDF3F9")}</g>`,
    `<path d="M${n(-r * 0.86)} ${n(-r * 0.12)}A${n(r * 0.87)} ${n(r * 0.87)} 0 0 1 ${n(-r * 0.12)} ${n(-r * 0.86)}" fill="none" stroke="#fff" stroke-width="${n(r * 0.06)}" stroke-linecap="round"/>`,
    [0, 1, 2, 3, 4].map((i) => { const X = r * 0.57 * Math.cos(rad(spin + i * 72)), Y = r * 0.57 * Math.sin(rad(spin + i * 72)), q = r * 0.235; return c(X, Y, q, K) + `<path d="M${n(X - q * 0.7)} ${n(Y + q * 0.35)}A${n(q * 0.8)} ${n(q * 0.8)} 0 0 0 ${n(X + q * 0.7)} ${n(Y + q * 0.35)}Z" fill="#6A3A22"/>`; }).join(""),
    c(0, 0, r * 0.2, K), c(0, 0, r * 0.11, C.pasta));
}

const leg = (d, w = 30) => `<g fill="none" stroke-linecap="round" stroke-linejoin="round"><path d="${d}" stroke="${K}" stroke-width="${w + 16}"/><path d="${d}" stroke="#D99A25" stroke-width="${w}"/><path d="${d}" stroke="${C.pasta}" stroke-width="${n(w * 0.66)}" transform="translate(-3 -3)"/><path d="${d}" stroke="#FFF0BF" stroke-width="${n(w * 0.17)}" transform="translate(-6 -6)"/></g>`;

/** Side view, ball radius 200 at 0,0. Light leaves at (x, y). */
export function projector(a, { legs = true, lid = 0.34 } = {}) {
  const R = 200, out = lumpy(R, 3, 1.25, 30), clip = a.clip(`<path d="${out}"/>`);
  // ground meat as flat patches: sear below the base tone, a few lit crumbs above it, and small pits
  const patch = (list, seed) => list.map(([x, y, q, k], i) => { const t = (Math.atan2(y, x) * 180) / Math.PI + 90; return `<path d="${lumpy(q * R, seed + i, 6, 9)}" transform="translate(${n(x * R)} ${n(y * R)}) rotate(${n(t)}) scale(1 ${k})"/>`; }).join("");
  const crumbs = `<g fill="#8E3F1D" opacity=".7">${patch([[-0.62, 0.22, 0.19, 0.6], [0.14, -0.56, 0.2, 0.5], [0.46, -0.2, 0.2, 0.6], [-0.8, -0.16, 0.16, 0.5], [0.06, 0.32, 0.2, 0.6], [-0.44, -0.62, 0.17, 0.5], [0.56, 0.2, 0.15, 0.6], [-0.3, 0.36, 0.12, 0.7], [0.5, -0.62, 0.14, 0.5]], 40)}</g>` +
    `<g fill="#4F1D0C" opacity=".75">${patch([[-0.3, 0.82, 0.2, 0.45], [0.3, 0.8, 0.18, 0.5], [0.7, 0.58, 0.14, 0.5]], 60)}</g>` +
    `<g fill="#E39A62" opacity=".75">${patch([[-0.5, 0.02, 0.09, 0.6], [-0.2, -0.44, 0.1, 0.55], [-0.7, 0.42, 0.08, 0.6], [0.3, -0.34, 0.08, 0.6], [-0.08, 0.16, 0.07, 0.7], [0.3, 0.14, 0.07, 0.6]], 80)}</g>` +
    `<g fill="#5A220F">${[[-0.44, 0.34], [0.3, -0.66], [-0.66, -0.4], [0.62, -0.02], [0.2, 0.44], [-0.02, -0.78], [0.4, 0.06], [-0.84, 0.08]].map(([x, y], i) => `<ellipse cx="${n(x * R)}" cy="${n(y * R)}" rx="${7 + (i % 3) * 2}" ry="${5 + (i % 2) * 2}"/>`).join("")}</g>`;
  const leaf = (x, y, t) => `<g transform="translate(${n(x * R)} ${n(y * R)}) rotate(${t})"><path d="M-17 0C-9-13 9-13 17 0C9 13-9 13-17 0Z" fill="#6FA53C"/><path d="M-15 0C-8-12 8-12 15 0Z" fill="#A4D05F"/></g>`;
  const crumb = (x, y, t) => `<g transform="translate(${n(x * R)} ${n(y * R)}) rotate(${t})"><path d="M-12-5L4-9L13 0L6 8L-9 7Z" fill="#FFF3D9"/></g>`;
  const w = (y) => Math.sqrt(R * R - y * y) + 1;
  const belt = `M${n(-w(76))} 76Q0 116 ${n(w(76))} 76L${n(w(108))} 108Q0 148 ${n(-w(108))} 108Z`;
  const barrel = (x0, r0, x1, r1) => `M${x0} ${-r0}L${x1} ${-r1}V${r1}L${x0} ${r0}Z`;
  const metal = (d, id) => path(d, "#EDF3F9") + `<g clip-path="${a.clip(`<path d="${d}"/>`)}"><rect x="150" y="6" width="260" height="140" fill="#AFBBC9"/><rect x="150" y="44" width="260" height="140" fill="#6E7C8E"/><rect x="150" y="-52" width="260" height="12" fill="#fff"/></g>`;
  const parts = [barrel(168, 84, 201, 84), barrel(200, 60, 259, 60), barrel(258, 74, 301, 74), barrel(300, 66, 384, 90)];
  const ribs = [-54, -36, -18, 0, 18, 36, 54].map((y) => `M264 ${y}H294`).join("");
  const art =
    (legs ? leg("M-104 150C-172 178-190 262-130 268C-86 270-88 214-124 222") + leg("M92 158C160 178 182 250 126 260C84 264 86 210 120 218") + leg("M-8 184C28 232 18 314-36 312C-80 308-68 254-34 268", 32) : "") +
    `<g fill="none" stroke-linecap="round"><path d="M-78 -300L-50 -170M128 -262L92 -160" stroke="${K}" stroke-width="44"/><path d="M-78 -300L-50 -170M128 -262L92 -160" stroke="#8795A6" stroke-width="26"/></g>` +
    reel(136, -274, 86, -54, 1, a) + reel(-82, -324, 134, -90, 2, a) +
    `<path d="${out}" fill="${K}" stroke="${K}" stroke-width="20" stroke-linejoin="round"/>` +
    `<g clip-path="${clip}"><path d="${out}" fill="#6E2C13"/>${c(-28, -30, 196, "#A64D24")}${c(-62, -68, 136, "#CB7139")}<ellipse cx="-104" cy="-118" rx="44" ry="20" transform="rotate(-42 -104 -118)" fill="#F4B585"/>` +
    `${crumbs}</g>` +
    leaf(-0.62, -0.02, 60) + leaf(0.3, 0.3, -30) + leaf(-0.06, -0.72, 15) + crumb(-0.34, 0.3, 20) + crumb(0.52, -0.42, -30) + crumb(-0.18, 0.78, 10) + leaf(-0.62, 0.72, -20) +
    path(belt, "#33405A", `stroke="${K}" stroke-width="9" stroke-linejoin="round"`) + [-150, -92, -31, 31, 92, 150].map((x) => c(x, 92 + 20 * (1 - (x / 186) ** 2), 6.5, C.pasta)).join("") +
    `<path d="M-128 -172A214 214 0 0 1 128 -172L112 -136A176 176 0 0 0 -112 -136Z" fill="#C6D1DD" stroke="${K}" stroke-width="13" stroke-linejoin="round"/><path d="M-116 -170A206 206 0 0 1 40 -204" fill="none" stroke="#fff" stroke-width="9" stroke-linecap="round"/>` + [-88, -30, 30, 88].map((x) => c(x, -Math.sqrt(194 * 194 - x * x) + 5, 6.5, "#4A5870")).join("") +
    `<g transform="translate(-26 -46)">${c(0, 0, 57, K)}${c(0, 0, 48, "#EDF3F9")}<path d="M-34 34A48 48 0 0 0 48 0A48 48 0 0 0 34 -34Z" fill="#AFBBC9"/>${c(0, 0, 38, K)}<g clip-path="${a.clip('<circle r="33"/>')}">${c(0, 0, 33, "#C8171A")}${c(9, 5, 25, "#F0392B")}${c(12, 6, 13, "#2B0307")}<path d="M-40-40H40V${n(-33 + 66 * lid)}Q0 ${n(-22 + 66 * lid)} -40 ${n(-33 + 66 * lid)}Z" fill="#C6D1DD" stroke="${K}" stroke-width="8"/></g>${c(4, 0, 5, "#fff")}</g>` +
    `<g fill="${K}" stroke="${K}" stroke-width="20" stroke-linejoin="round">${parts.map((d) => `<path d="${d}"/>`).join("")}</g><path d="M388 -80Q420 0 388 80Z" fill="#fff" stroke="${K}" stroke-width="10" stroke-linejoin="round"/>` + parts.map(metal).join("") +
    `<path d="${ribs}" stroke="${K}" stroke-width="7" stroke-linecap="round"/>`;
  return { art, x: 396, y: 0, r: 80 };
}

export function icon() {
  const a = new Art("b"), p = projector(a), k = 0.98, t = -15;
  const char = `translate(372 606) rotate(${t}) scale(${k})`;
  const inner = `<rect width="1024" height="1024" fill="#1560B8"/><path d="M0 1024V500L1024 860V1024Z" fill="#0F4B96"/>` + g(char, g(`translate(${p.x} 0)`, `<path d="M0 -80L900 -430V430L0 80Z" fill="${K}" stroke="${K}" stroke-width="26"/>`, wedge(a, 80, 21.2, 560, [0.2, 0.42, 0.68])), p.art);
  const fr = (i, more) => `<rect x="${i}" y="${i}" width="${1024 - 2 * i}" height="${1024 - 2 * i}" rx="${n(228 - i * 0.94)}" ${more}/>`;
  return a.svg(1024, 1024, fr(0, `fill="${K}"`) + fr(10, `fill="#DDF4FF"`) + fr(36, `fill="${K}"`) + `<g clip-path="${a.clip(fr(48, ""))}">${inner}</g>`, TITLE);
}

export function small(size) {
  const a = new Art("bs");
  if (size <= 16) return a.svg(16, 16, smallBadge(a, 16, path("M10 8L15 2.6V12.4L11 11Z", "#6FC6FF") + path("M10 8L12.9 4.9V11.6L11 11Z", "#fff") +
    `<circle cx="4.5" cy="4.7" r="2.8" fill="#fff"/><circle cx="4.5" cy="4.7" r=".95" fill="${K}"/><circle cx="8.7" cy="4.5" r="1.9" fill="#DCE6F0"/><circle cx="8.7" cy="4.5" r=".65" fill="${K}"/><circle cx="6" cy="10.8" r="4.3" fill="${K}"/><circle cx="6" cy="10.8" r="3.7" fill="#BF602E"/><path d="M8.6 8.4L10.9 7.6L11.7 10.9L9.4 11.6Z" fill="#fff" stroke="${K}" stroke-width=".5"/><rect x="5" y="9.4" width="1.8" height="1.6" rx=".5" fill="#FF2F22"/>`, { ring: "#DDF4FF", bg: "#1560B8" }), TITLE);
  const holes = (x, y, r, h, t) => [0, 1, 2, 3, 4].map((i) => `<circle cx="${n(x + r * Math.cos(rad(t + i * 72)))}" cy="${n(y + r * Math.sin(rad(t + i * 72)))}" r="${h}"/>`).join("");
  const inner = path("M20 17L32 4.4V27.4L21.4 22.2Z", K, `stroke="${K}" stroke-width="1.6"`) + path("M20 17L32 4.4V27.4L21.4 22.2Z", "#6FC6FF") + path("M20 17L27.4 9.2V25.1L21.4 22.2Z", "#CFEFFF") + path("M20 17L23.8 13V23.4L21.4 22.2Z", "#fff") +
    `<circle cx="8.8" cy="9" r="6.3" fill="${K}"/><circle cx="8.8" cy="9" r="5.5" fill="#F2F7FB"/><g fill="${K}">${holes(8.8, 9, 3.1, 1.15, -90)}</g><circle cx="17.6" cy="8.6" r="4.6" fill="${K}"/><circle cx="17.6" cy="8.6" r="3.8" fill="#DCE6F0"/><g fill="${K}">${holes(17.6, 8.6, 2.1, 0.8, -54)}</g>` +
    `<circle cx="11.6" cy="21" r="8.2" fill="${K}"/><circle cx="11.6" cy="21" r="7.3" fill="#9E4620"/><circle cx="10.4" cy="19.8" r="5.7" fill="#CB7139"/>` +
    path("M16.2 17.2L20.6 15.6L22.6 22L18.2 23.8Z", "#F2F7FB", `stroke="${K}" stroke-width="1"`) + `<circle cx="10.6" cy="19.2" r="2.5" fill="#fff"/><circle cx="10.8" cy="19.4" r="1.6" fill="#E5231C"/>`;
  return a.svg(32, 32, smallBadge(a, 32, inner, { ring: "#DDF4FF", bg: "#1560B8" }), TITLE);
}

export function mono() {
  const a = new Art("bm"), hole = (x, y, q) => `M${n(x - q)} ${n(y)}a${n(q)} ${n(q)} 0 1 0 ${n(2 * q)} 0a${n(q)} ${n(q)} 0 1 0 ${n(-2 * q)} 0Z`;
  const r = (x, y, q, t) => `<path fill-rule="evenodd" d="${hole(x, y, q)}${[0, 1, 2, 3, 4].map((i) => hole(x + q * 0.57 * Math.cos(rad(t + i * 72)), y + q * 0.57 * Math.sin(rad(t + i * 72)), q * 0.225)).join("")}"/>`;
  const l = (d) => `<path d="${d}" fill="none" stroke="currentColor" stroke-width="30" stroke-linecap="round"/>`;
  return a.svg(1024, 1024, `<g transform="translate(330 610) rotate(-14) scale(.94)" fill="currentColor">${r(-82, -336, 134, -90)}${r(142, -282, 86, -54)}<path fill-rule="evenodd" d="${lumpy(200, 3, 1.25, 30)}${hole(-26, -46, 42)}"/><path d="M216 -82H232V-60H258V-72H300V-66L384 -90V90L300 66V72H258V60H232V82H216Z"/><path d="M412 -84L660 -178V178L412 84Z"/>${l("M-104 160C-172 188-190 268-130 274C-86 276-88 220-124 228")}${l("M92 166C160 186 182 258 126 268C84 272 86 218 120 226")}${l("M-8 196C28 240 18 322-36 320C-80 316-68 262-34 276")}</g>`, TITLE);
}

/** The name is cut into the light and grows with it: every letter keeps its shape because the scale is the distance from the lamp. */
export function lockup() {
  const a = new Art("bl"), p = projector(a), X = 268 + p.x, Y = 560, spread = 8.6, r0 = 80, apex = X - r0 / Math.tan(rad(spread));
  const x0 = X + 120, x1 = 2290, D0 = x0 - apex, ln = Math.log((x1 - apex) / D0), lim = Math.tan(rad(spread)) * 0.8;
  const row = (t, top, bot) => type(t, { track: 0.02, map: (u, v) => { const q = D0 * Math.exp(u * ln); return [apex + q, Y + q * (bot + (top - bot) * v)]; } }).d;
  const len = 2380 - X;
  const body = g(`translate(${X} ${Y})`, `<path d="M0 -80L${len} ${n(-80 - len * Math.tan(rad(spread)))}V${n(80 + len * Math.tan(rad(spread)))}L0 80Z" fill="${K}" stroke="${K}" stroke-width="24" stroke-linejoin="round"/>`, wedge(a, r0, spread, len, [0.1, 0.36, 0.68])) +
    g(`translate(268 ${Y})`, p.art) + path(row("ARTIFICIAL LIGHT", -lim, -lim * 0.08), K) + path(row("AND MEATBALLS", lim * 0.08, lim), K);
  return a.svg(2400, 960, body, TITLE);
}

export function title(film = "THE LAST FORK") {
  const a = new Art("bt"), p = projector(a), t = -11, k = 1.06, at = [330, 704];
  const pre = type("ARTIFICIAL LIGHT AND MEATBALLS PRESENTS", { x: 0, y: 0, width: 830, track: 0.17 }), nm = type(film, { x: 0, y: 0, width: 830, track: 0.01 });
  const body = `<rect width="1920" height="1080" fill="#1560B8"/><path d="M0 1080V800L1920 960V1080Z" fill="#0F4B96"/>` +
    g(`translate(${at}) rotate(${t}) scale(${k})`, g(`translate(${p.x} 0)`, `<path d="M0 -80L1700 -640V640L0 80Z" fill="${K}" stroke="${K}" stroke-width="24"/>`, wedge(a, 80, 18.2, 1700, [0.17, 0.42, 0.72])), p.art,
      g(`translate(${p.x + 214} 10)`, g(`translate(0 ${n(-nm.cap / 2 - 26)})`, path(pre.d, "#0E3F8C")), g(`translate(0 ${n(nm.cap / 2 + 14)})`, path(nm.d, K))));
  return a.svg(1920, 1080, body, `Artificial Light and Meatballs presents ${film}`);
}
