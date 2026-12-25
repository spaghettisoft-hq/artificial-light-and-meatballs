// Take C, "Close-Up": he turns the lens on you. Big glass, dark room.
import { Art, C, PLAIN, badge, beam, belt, eye, g, lens, lumpy, meatball, n, name, noodle, path, rad, reel, rivet, smallBadge, stars, STEEL, type } from "./lib.mjs";

const YAW = 56, TITLE = "Artificial Light and Meatballs";
export const ball = (a, R, { flip = true, filter = {} } = {}) => meatball(a, R, { seed: 3, flip, filter: { seed: 23, ...filter } });
/**
 * `flip` says that the whole drawing is going to be mirrored, as the mark is. `part` can wrap the parts that move
 * by name: legs, reel, pupil, lid and lens. `meat` stands in for the ball.
 */
export function projector(a, R, { tilt = 13, filter = {}, lensR = 128, legs = true, flip = true, part = PLAIN, meat } = {}) {
  const u = R / 200, st = a.lin(STEEL, 0, 0, 1, 0);
  const L = lens(a, lensR * u, { yaw: YAW, len: 1.0, knurl: 34 });
  const at = [R * 0.3, R * 0.12], t = rad(tilt);
  const post = (x0, y0, x1, y1, w) => `<path d="M${n(x0 * u)} ${n(y0 * u)}L${n(x1 * u)} ${n(y1 * u)}" stroke="#0B0E14" stroke-width="${n(w * u + 6 * u)}"/><path d="M${n(x0 * u)} ${n(y0 * u)}L${n(x1 * u)} ${n(y1 * u)}" stroke="#7C8793" stroke-width="${n(w * u)}"/>`;
  const d = (q) => q.replace(/-?\d+/g, (v) => n(v * u));
  const leg = legs ? noodle(a, d("M-112 140C-170 176 -188 256 -130 262C-88 264 -90 208 -126 218"), 27 * u) + noodle(a, d("M98 150C160 176 180 248 126 258C84 262 86 208 122 216"), 27 * u) + noodle(a, d("M-14 180C20 232 10 304 -40 304C-84 300 -72 248 -38 262"), 29 * u) : "";
  const art = part("legs", leg) + post(-70, -300, -40, -180, 22) + post(84, -290, 60, -180, 18) +
    reel(a, 96 * u, -262 * u, 98 * u, { yaw: 34, pack: 60, spin: -60, deep: 0.22, part }) +
    reel(a, -74 * u, -300 * u, 142 * u, { yaw: 34, pack: 86, spin: -90, deep: 0.22, part }) +
    (meat ?? ball(a, R, { flip, filter })) + belt(a, R, 74 * u, 24 * u, 34 * u) +
    `<path d="M${n(-112 * u)} ${n(-178 * u)}A${n(210 * u)} ${n(210 * u)} 0 0 1 ${n(116 * u)} ${n(-176 * u)}L${n(100 * u)} ${n(-146 * u)}A${n(200 * u)} ${n(200 * u)} 0 0 0 ${n(-96 * u)} ${n(-148 * u)}Z" fill="${st}"/>` +
    [-84, -42, 0, 42, 84].map((x) => rivet(a, x * u, (-Math.sqrt(193 * 193 - x * x)) * u + 3 * u, 4.4 * u)).join("") +
    g(`translate(${n(-104 * u)} ${n(-52 * u)})`, eye(a, 31 * u, { squash: 0.86, gaze: [0.28, 0.12], lid: 0.3, tilt: -6, part })) +
    "";
  return { art, front: g(`translate(${n(at[0])} ${n(at[1])}) rotate(${tilt})`, part("lens", L.svg)), tilt, x: at[0] + L.x * Math.cos(t), y: at[1] + L.x * Math.sin(t), r: L.r, k: L.k };
}
const glow = (a, r, k = 1) => `<circle r="${n(r * 3)}" fill="${a.rad([[0, "#EAF8FF", 0.95 * k], [0.16, "#BFE9FF", 0.6 * k], [0.34, "#5CBBFF", 0.28 * k], [0.65, "#2F86DC", 0.08 * k], [1, "#1766C4", 0]], 0, 0, r * 3)}"/>`;
const shine = (a, p, len, spread, o) => g(`translate(${n(p.x)} ${n(p.y)}) rotate(${p.tilt})`, beam(a, p.r * 0.96, len, spread, o));

/** Body, then the light, then the lens over the root of the beam, then bloom off the glass. */
const lit = (a, p, len, spread, o, k = 0.8) => p.art + shine(a, p, len, spread, o) + p.front + g(`translate(${n(p.x)} ${n(p.y)})`, glow(a, p.r * 0.9, k));

export function icon() {
  const a = new Art("c"), p = projector(a, 232, { filter: { wobble: 14 }, tilt: 14, lensR: 134 }), at = [410, 604];
  const inner = g(`translate(1024 0) scale(-1 1)`, stars(31, 1024, 1024, 44, (x, y) => Math.hypot(x - at[0], y - at[1]) > 330 && y < 600, 2) + g(`translate(${at})`, lit(a, p, 620, 27, { dust: 22, gain: 1.15 })));
  return a.svg(1024, 1024, badge(a, inner, { bg: a.rad([[0, "#1A3A80"], [0.4, "#0C1A40"], [0.8, "#060A1A"], [1, "#030409"]], 330, 700, 820) }), TITLE);
}

export function small(size) {
  const a = new Art("cs"), bg = a.lin([[0, "#16357A"], [1, "#050816"]], 0, 1, 1, 0);
  if (size <= 16) return a.svg(16, 16, smallBadge(a, 16, path("M6 7L1 5.4V15H3L8 13.4Z", a.lin([[0, "#6FC0FA"], [1, "#1B4E9E"]], 6, 0, 1, 0, true)) +
    `<circle cx="7.4" cy="4" r="1.9" fill="#93A1B1"/><circle cx="7.4" cy="4" r=".7" fill="#10182E"/><circle cx="11.4" cy="4.2" r="2.9" fill="#0A1024"/><circle cx="11.5" cy="4.2" r="2.7" fill="#EDF3F9"/><circle cx="11.5" cy="4.2" r="1" fill="#10182E"/>` +
    `<circle cx="10.9" cy="10.4" r="3.8" fill="${a.lin([[0, "#E08A4C"], [0.55, "#B4562A"], [1, "#6E2A12"]])}"/><circle cx="6.5" cy="10.5" r="3.5" fill="#0A1024"/><circle cx="6.5" cy="10.5" r="2.9" fill="#4FB8FF"/><circle cx="6.5" cy="10.5" r="2" fill="#fff"/><rect x="11" y="8.4" width="2" height="2" rx=".5" fill="#FF2F22"/>`, { ring: "#4FB8FF", bg }), TITLE);
  const holes = (x, y, r, h, t) => [0, 1, 2, 3, 4].map((i) => `<circle cx="${n(x + r * Math.cos(rad(t + i * 72)))}" cy="${n(y + r * Math.sin(rad(t + i * 72)))}" r="${h}"/>`).join("");
  const steel = a.lin([[0, "#FFFFFF"], [0.5, "#C3CDD8"], [1, "#6C7886"]], 1, 0, 0, 1);
  const inner = path("M13 14.6L0 11V31H6L15 25.6Z", a.lin([[0, "#CDEEFF"], [0.45, "#4FA6F0"], [1, "#1B4E9E"]], 12, 0, 0, 0, true)) +
    `<circle cx="13.6" cy="9.4" r="4" fill="${steel}"/><g fill="#10182E">${holes(13.6, 9.4, 2.2, 0.8, -54)}</g><circle cx="21.8" cy="8.6" r="5.7" fill="#0A1024"/><circle cx="22" cy="8.6" r="5.4" fill="${steel}"/><g fill="#10182E">${holes(22, 8.6, 3.1, 1.1, -90)}</g>` +
    `<circle cx="20.6" cy="20.8" r="7.6" fill="${a.rad([[0, "#EFA064"], [0.45, "#BF6230"], [1, "#5E2410"]], 23.4, 17.4, 11.6)}"/><path d="M15.4 15.2A7.8 7.8 0 0 1 25.8 15.2L24.6 16.6A6 6 0 0 0 16.6 16.6Z" fill="#D3DCE6"/>` +
    `<circle cx="16" cy="21" r="6" fill="#39424E"/><circle cx="13" cy="21" r="6.2" fill="${steel}"/><circle cx="13" cy="21" r="4.9" fill="#0E3F8C"/><circle cx="13" cy="21" r="4.5" fill="${a.rad([[0, "#FFFFFF"], [0.4, "#E4F6FF"], [0.72, "#7CCBFF"], [1, "#2F93E6"]], 13, 21, 4.5)}"/>` +
    `<circle cx="23.4" cy="19" r="2.1" fill="#E7EEF5"/><circle cx="23.2" cy="19.2" r="1.45" fill="#E5231C"/>`;
  return a.svg(32, 32, smallBadge(a, 32, inner, { ring: "#4FB8FF", bg }), TITLE);
}

export function mono() {
  const a = new Art("cm"), hole = (x, y, q) => `M${n(x - q)} ${n(y)}a${n(q)} ${n(q)} 0 1 0 ${n(2 * q)} 0a${n(q)} ${n(q)} 0 1 0 ${n(-2 * q)} 0Z`;
  const r = (x, y, q, t) => `<path fill-rule="evenodd" d="${hole(x, y, q)}${[0, 1, 2, 3, 4].map((i) => hole(x + q * 0.57 * Math.cos(rad(t + i * 72)), y + q * 0.57 * Math.sin(rad(t + i * 72)), q * 0.215)).join("")}"/>`;
  const l = (d) => `<path d="${d}" fill="none" stroke="currentColor" stroke-width="26" stroke-linecap="round"/>`;
  const id = a.add("mask", (i) => `<mask id="${i}" maskUnits="userSpaceOnUse" x="-600" y="-600" width="1200" height="1200"><rect x="-600" y="-600" width="1200" height="1200" fill="#fff"/><circle cx="-128" cy="40" r="152"/></mask>`);
  return a.svg(1024, 1024, `<g transform="translate(620 590)" fill="currentColor">${r(62, -336, 138, -90)}${r(-142, -286, 84, -54)}<g mask="url(#${id})"><path fill-rule="evenodd" d="${lumpy(208, 3, 0.7)}${hole(118, -56, 34)}"/><path d="M-200 -112L-570 -170V350L-150 170Z"/></g><path fill-rule="evenodd" d="${hole(-128, 40, 134)}${hole(-128, 40, 98)}"/><circle cx="-128" cy="40" r="70"/>${l("M112 164C170 190 188 266 130 272C88 274 90 218 126 226")}${l("M-56 200C-104 232-138 300-82 306C-44 308-46 256-80 266")}${l("M26 200C-2 244 8 318 54 314C96 310 84 258 50 272")}</g>`, TITLE);
}

export function lockup(mode = "dark") {
  const dark = mode === "dark", a = new Art(dark ? "cl" : "cw"), R = 226, at = [300, 548], p = projector(a, R, { filter: { wobble: 13 }, tilt: 2, lensR: 126 });
  const nm = name(a, 170, 0, 1290, dark ? {} : { top: "#0B1228", bottom: "#1560B8", rule: "#1560B8" }), Y = at[1] + p.y;
  const body = g(`translate(2400 0) scale(-1 1)`, g(`translate(${at})`, lit(a, p, 1900, 10.5, { dust: dark ? 90 : 0, gain: dark ? 0.86 : 0.7, rays: 0.8 }, dark ? 0.8 : 0.35))) + g(`translate(0 ${n(Y - nm.h / 2 + 18)})`, nm.svg);
  return a.svg(2400, 1080, body, TITLE, "0 10 2400 1080");
}

export function title(film = "THE LAST FORK") {
  const a = new Art("ct"), R = 262, at = [396, 620], p = projector(a, R, { filter: { wobble: 16 }, tilt: 8, lensR: 134 });
  const pre = type("ARTIFICIAL LIGHT AND MEATBALLS PRESENTS", { x: 130, y: 0, width: 860, track: 0.2 }), nm = type(film, { x: 126, y: 0, width: 868, track: 0.01 }), top = 628;
  const body = `<rect width="1920" height="1080" fill="${a.rad([[0, "#142C64"], [0.36, "#0A1533"], [0.75, "#050817"], [1, "#020308"]], 1180, 640, 1250)}"/>` +
    g(`translate(1920 0) scale(-1 1)`, stars(77, 1920, 1080, 120, (x, y, q) => Math.hypot(x - at[0], y - at[1] + 160) > 620 && !(x > 700 && y > 430 && q > 10), 5) + g(`translate(${at})`, lit(a, p, 1650, 17, { dust: 120, gain: 1 }, 0.95))) +
    g(`translate(0 ${n(top + pre.cap)})`, path(pre.d, "#DDF4FF")) + g(`translate(0 ${n(top + pre.cap + 44 + nm.cap)})`, path(nm.d, a.lin([[0, "#A9DCFF"], [0.4, "#E6F6FF"], [1, "#FFFFFF"]], 126, 0, 994, 0, true)));
  return a.svg(1920, 1080, body, `Artificial Light and Meatballs presents ${film}`);
}
