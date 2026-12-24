// Take A, "The Projectionist": the whole character, three-quarter view, painted light.
import { Art, C, badge, beam, bloom, belt, eye, g, lens, lumpy, meatball, n, noodle, path, rad, name, reel, rivet, smallBadge, stars, STEEL, type } from "./lib.mjs";

const YAW = 27;
/** Ball centered on 0,0. Returns art plus where the light leaves the glass. */
export function projector(a, R, { legs = true, tilt = -4, filter = {}, on = 1, film = false, lid = 0.3 } = {}) {
  const u = R / 200;
  const st = a.lin(STEEL, 0, 0, 1, 0), stv = a.lin([[0, "#EFF5FB"], [0.3, "#98A3AF"], [0.7, "#3A424D"], [1, "#171B22"]]);
  const L = lens(a, 84 * u, { yaw: YAW, x0: 0, on, len: 1.08 });
  const at = [R * 0.74, R * 0.08];
  // legs: three strands, each its own idea of a foot
  const leg = legs ? [
    noodle(a, `M${n(-108 * u)} ${n(140 * u)}C${n(-172 * u)} ${n(182 * u)} ${n(-186 * u)} ${n(262 * u)} ${n(-128 * u)} ${n(268 * u)}C${n(-84 * u)} ${n(270 * u)} ${n(-86 * u)} ${n(212 * u)} ${n(-124 * u)} ${n(222 * u)}`, 27 * u),
    noodle(a, `M${n(96 * u)} ${n(150 * u)}C${n(166 * u)} ${n(176 * u)} ${n(184 * u)} ${n(254 * u)} ${n(128 * u)} ${n(262 * u)}C${n(86 * u)} ${n(264 * u)} ${n(88 * u)} ${n(210 * u)} ${n(124 * u)} ${n(220 * u)}`, 27 * u),
    noodle(a, `M${n(-6 * u)} ${n(178 * u)}C${n(26 * u)} ${n(232 * u)} ${n(18 * u)} ${n(312 * u)} ${n(-34 * u)} ${n(312 * u)}C${n(-78 * u)} ${n(308 * u)} ${n(-66 * u)} ${n(254 * u)} ${n(-32 * u)} ${n(270 * u)}`, 29 * u),
  ].join("") : "";
  // deck: a low riveted plate the reels stand on, following the curve of the ball
  const at2 = (r, t) => `${n(r * Math.cos(rad(t)))} ${n(r * Math.sin(rad(t)))}`;
  const saddle = (r0, r1, t0, t1) => `M${at2(r1, t0)}A${n(r1)} ${n(r1)} 0 0 1 ${at2(r1, t1)}L${at2(r0, t1)}A${n(r0 * 1.25)} ${n(r0 * 1.25)} 0 0 0 ${at2(r0, t0)}Z`;
  const plate = saddle(R * 0.9, R * 1.05, -122, -50), wide = a.lin([[0, "#1C222B"], [0.14, "#8D98A5"], [0.3, "#F4F9FF"], [0.44, "#8E99A6"], [0.7, "#39414C"], [0.86, "#7D6E62"], [1, "#1A1D24"]], 0, 0, 1, 0);
  const deck = path(plate, "#0A0302", `opacity=".7" transform="translate(${n(3 * u)} ${n(8 * u)})" filter="${a.blur(n(4 * u))}"`) + path(plate, wide) +
    `<path d="M${at2(R * 1.045, -121)}A${n(R * 1.045)} ${n(R * 1.045)} 0 0 1 ${at2(R * 1.045, -51)}" fill="none" stroke="#fff" stroke-width="${n(2.2 * u)}" opacity=".7"/>` +
    [-116, -103, -90, -77, -64, -55].map((t) => rivet(a, R * 0.975 * Math.cos(rad(t)), R * 0.975 * Math.sin(rad(t)), 4.4 * u)).join("");
  const arm = (x0, y0, x1, y1, w0, w1) => { const t = Math.atan2(y1 - y0, x1 - x0), s = Math.sin(t), c = Math.cos(t); return path(`M${n((x0 - s * w0) * u)} ${n((y0 + c * w0) * u)}L${n((x1 - s * w1) * u)} ${n((y1 + c * w1) * u)}L${n((x1 + s * w1) * u)} ${n((y1 - c * w1) * u)}L${n((x0 + s * w0) * u)} ${n((y0 - c * w0) * u)}Z`, st) + `<path d="M${n((x0 - s * w0) * u)} ${n((y0 + c * w0) * u)}L${n((x1 - s * w1) * u)} ${n((y1 + c * w1) * u)}" stroke="#fff" stroke-width="${n(2 * u)}" opacity=".6"/>`; };
  const strip = film ? `<g fill="none"><path d="M${n(196 * u)} ${n(-262 * u)}C${n(226 * u)} ${n(-196 * u)} ${n(232 * u)} ${n(-150 * u)} ${n(196 * u)} ${n(-96 * u)}" stroke="#0B0807" stroke-width="${n(13 * u)}"/><path d="M${n(196 * u)} ${n(-262 * u)}C${n(226 * u)} ${n(-196 * u)} ${n(232 * u)} ${n(-150 * u)} ${n(196 * u)} ${n(-96 * u)}" stroke="#B47A4C" stroke-width="${n(9 * u)}" stroke-dasharray="${n(2.6 * u)} ${n(5 * u)}" opacity=".8"/></g>` : "";
  const art =
    leg + strip + arm(-86, -326, -52, -172, 13, 21) + arm(118, -268, 92, -166, 10, 17) +
    reel(a, 118 * u, -276 * u, 92 * u, { yaw: YAW, holes: 5, pack: 60, spin: -62, deep: 0.19 }) +
    reel(a, -84 * u, -322 * u, 138 * u, { yaw: YAW, holes: 5, pack: 86, spin: -90, deep: 0.17 }) +
    meatball(a, R, { filter }) + belt(a, R, 62 * u, 25 * u, 30 * u) + deck +
    g(`translate(${n(-26 * u)} ${n(-62 * u)})`, eye(a, 33 * u, { gaze: [0.3, 0.1], lid, squash: 0.95 })) +
    g(`translate(${n(at[0])} ${n(at[1])}) rotate(${tilt})`, L.svg);
  const t = rad(tilt);
  return { art, tilt, x: at[0] + L.x * Math.cos(t), y: at[1] + L.x * Math.sin(t), r: L.r, k: L.k };
}
export const light = (a, p, len, spread, o = {}) =>
  g(`translate(${n(p.x)} ${n(p.y)}) rotate(${p.tilt})`, beam(a, p.r * 0.9, len, spread, o), g(`scale(${(0.55).toFixed(2)} 1)`, bloom(a, p.r, o.gain ?? 1)));

export function icon() {
  const a = new Art("a");
  const p = projector(a, 222, { filter: { wobble: 13 } }), at = [330, 634];
  const bg = a.rad([[0, "#1C3F86"], [0.42, "#0E1F4C"], [0.8, "#070D22"], [1, "#04060F"]], 760, 620, 780);
  const inner = stars(8, 1024, 1024, 60, (x, y, q) => Math.hypot(x - at[0], y - at[1]) > 260 && !(x > 600 && y > 330 && y < 880) && y > 40 && y < 800, 3) +
    g(`translate(${at[0]} ${at[1]})`, light(a, p, 520, 27, { dust: 22, gain: 1.15 }), p.art, g(`translate(${n(p.x)} ${n(p.y)}) scale(.5 1)`, bloom(a, p.r * 0.8, 0.7)));
  return a.svg(1024, 1024, badge(a, inner, { bg }), "Artificial Light and Meatballs");
}

export function small(size) {
  const a = new Art("as");
  if (size <= 16) {
    const inner = path("M10 9.6L16 6.2V15L10 12.2Z", a.lin([[0, "#F2FBFF"], [0.3, "#9ADBFF"], [1, "#2F86DC"]], 10, 0, 16, 0, true)) +
      `<circle cx="5" cy="4.6" r="2.9" fill="#E9F0F8"/><circle cx="5" cy="4.6" r="1" fill="#10182E"/><circle cx="9.6" cy="5.4" r="2" fill="#C2CDD9"/><circle cx="9.6" cy="5.4" r=".7" fill="#10182E"/>` +
      `<circle cx="5.6" cy="10.8" r="3.7" fill="${a.lin([[0, "#E08A4C"], [0.55, "#B4562A"], [1, "#6E2A12"]])}"/><rect x="8.4" y="9.6" width="2.6" height="2.8" rx=".4" fill="#EAF1F8"/><rect x="4.6" y="9.4" width="1.8" height="1.6" rx=".5" fill="#FF2F22"/>`;
    return a.svg(16, 16, smallBadge(a, 16, inner, { ring: "#4FB8FF", bg: "#0C1A40" }), "Artificial Light and Meatballs");
  }
  const holes = (x, y, r, h, k, t) => Array.from({ length: k }, (_, i) => `<circle cx="${n(x + r * Math.cos(rad(t + (i * 360) / k)))}" cy="${n(y + r * Math.sin(rad(t + (i * 360) / k)))}" r="${h}"/>`).join("");
  const steel = a.lin([[0, "#FFFFFF"], [0.5, "#C3CDD8"], [1, "#77838F"]], 0, 0, 1, 1);
  const inner = path("M20.5 18.2L32 11.5V29.5L20.5 23.4Z", a.lin([[0, "#F6FDFF"], [0.25, "#A9E1FF"], [0.65, "#4FA6F0"], [1, "#2468BE"]], 20, 0, 31, 0, true)) +
    `<circle cx="9.6" cy="9" r="5.6" fill="${steel}"/><g fill="#10182E">${holes(9.6, 9, 3.2, 1.15, 5, -90)}</g><circle cx="18.7" cy="10.6" r="3.9" fill="${steel}"/><g fill="#10182E">${holes(18.7, 10.6, 2.1, 0.8, 5, -54)}</g>` +
    `<circle cx="11" cy="21" r="7.4" fill="${a.rad([[0, "#EFA064"], [0.45, "#BF6230"], [1, "#5E2410"]], 8.4, 17.6, 11.4)}"/>` +
    `<path d="M5.8 15.4A7.6 7.6 0 0 1 16.2 15.4L15 16.8A5.9 5.9 0 0 0 7 16.8Z" fill="#D3DCE6"/>` +
    `<path d="M16.4 17.2H18.2V18H21.6V23.6H18.2V24.4H16.4Z" fill="${a.lin([[0, "#FFFFFF"], [0.35, "#C3CDD8"], [0.6, "#5B6672"], [1, "#B9A18C"]])}"/><rect x="21" y="17.8" width="1.2" height="6" rx=".6" fill="#F6FDFF"/>` +
    `<circle cx="10.6" cy="19.4" r="2.2" fill="#E7EEF5"/><circle cx="10.8" cy="19.6" r="1.5" fill="#E5231C"/>`;
  return a.svg(32, 32, smallBadge(a, 32, inner, { ring: "#4FB8FF", bg: a.lin([[0, "#070D22"], [1, "#16357A"]], 0, 0, 1, 1) }), "Artificial Light and Meatballs");
}

export function mono() {
  const a = new Art("am"), r = (x, y, q, t) => `M${n(x - q)} ${y}a${q} ${q} 0 1 0 ${2 * q} 0a${q} ${q} 0 1 0 ${-2 * q} 0Z` + [0, 1, 2, 3, 4].map((i) => { const h = q * 0.215, X = x + q * 0.58 * Math.cos(rad(t + i * 72)), Y = y + q * 0.58 * Math.sin(rad(t + i * 72)); return `M${n(X - h)} ${n(Y)}a${n(h)} ${n(h)} 0 1 0 ${n(2 * h)} 0a${n(h)} ${n(h)} 0 1 0 ${n(-2 * h)} 0Z`; }).join("");
  const leg = (d) => `<path d="${d}" fill="none" stroke="currentColor" stroke-width="26" stroke-linecap="round"/>`;
  return a.svg(1024, 1024, `<g transform="translate(352 600)" fill="currentColor"><path fill-rule="evenodd" d="${r(-84, -326, 134, -90)}"/><path fill-rule="evenodd" d="${r(140, -262, 86, -60)}"/><path fill-rule="evenodd" d="${lumpy(196, 3)}M-66 -66a36 36 0 1 0 72 0a36 36 0 1 0 -72 0Z"/><path d="M206 -72H232V-54H274V-62H330V-76L364 -82V96L330 90V76H274V68H232V86H206Z"/><path d="M394 -66L640 -190V206L394 80Z"/>${leg("M-108 160C-172 192-186 262-128 268C-84 270-86 212-124 222")}${leg("M96 170C166 186 184 254 128 262C86 264 88 210 124 220")}${leg("M-6 190C26 232 18 312-34 312C-78 308-66 254-32 270")}</g>`, "Artificial Light and Meatballs");
}

export function lockup(mode = "dark") {
  const a = new Art(mode === "dark" ? "al" : "aw"), R = 222, at = [272, 566], p = projector(a, R, { filter: { wobble: 13 }, tilt: 0 });
  const X = at[0] + p.x, Y = at[1] + p.y, nm = name(a, 980, 0, 1280, mode === "dark" ? {} : { top: "#0B1228", bottom: "#1560B8", rule: "#1560B8" });
  const body = `<g transform="translate(${n(X)} ${n(Y)})"${mode === "dark" ? "" : ' opacity=".8"'}>${beam(a, p.r * 0.9, 1560, 17, { dust: mode === "dark" ? 90 : 0, gain: mode === "dark" ? 0.9 : 0.8, rays: 0.8 })}${mode === "dark" ? g("scale(.55 1)", bloom(a, p.r)) : ""}</g>` +
    g(`translate(${at[0]} ${at[1]})`, p.art) + g(`translate(0 ${n(Y - nm.h / 2)})`, nm.svg);
  return a.svg(2400, 1080, body, "Artificial Light and Meatballs", "0 10 2400 1080");
}

export function title(film = "THE LAST FORK") {
  const a = new Art("at"), R = 238, at = [306, 672], p = projector(a, R, { filter: { wobble: 14 }, tilt: -7 });
  const t = rad(p.tilt), X = at[0] + p.x, Y = at[1] + p.y;
  const pre = type("ARTIFICIAL LIGHT AND MEATBALLS PRESENTS", { x: 900, y: 0, width: 900, track: 0.2 }), nm = type(film, { x: 896, y: 0, width: 908, track: 0.01 });
  const mid = Y + Math.tan(t) * (1350 - X), h = pre.cap + 44 + nm.cap, top = mid - h / 2;
  const body = `<rect width="1920" height="1080" fill="${a.rad([[0, "#17306C"], [0.4, "#0B1838"], [0.8, "#050A1A"], [1, "#03050C"]], 1000, 560, 1150)}"/>` +
    stars(21, 1920, 1080, 150, (x, y, q) => Math.hypot(x - at[0], y - at[1] + 60) > 520 && !(x > 700 && Math.abs(y - (Y + Math.tan(t) * (x - X))) < 110 + (x - X) * 0.32 && q > 10), 6) +
    g(`translate(${at[0]} ${at[1]})`, light(a, p, 1750, 15.5, { dust: 130, gain: 0.95 }), p.art) +
    g(`translate(0 ${n(top + pre.cap)})`, path(pre.d, "#DDF4FF")) + g(`translate(0 ${n(top + h)})`, path(nm.d, a.lin([[0, "#FFFFFF"], [0.6, "#E6F6FF"], [1, "#A9DCFF"]], 896, 0, 1804, 0, true)));
  return a.svg(1920, 1080, body, `Artificial Light and Meatballs presents ${film}`);
}
