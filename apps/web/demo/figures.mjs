// People nobody has met, drawn whole and from every side, for the demo's character sheets.

const INK = "#2a211f";
const FLOOR = 1130;

export const FOLK = {
  margo: {
    skin: "#e7ae86", blush: "#d98364", hair: "#3b2a2a", eyes: "#3c6a68", wide: 1, bob: true,
    outfits: {
      raincoat: { top: "#e9b52f", shade: "#b97f16", legs: "#33475a", feet: "#a8372c", hem: 800, hood: true, buttons: "#5d4310" },
      jumper: { top: "#5f8e9c", shade: "#3f6673", legs: "#4a3b46", feet: "#d8c7ae", hem: 690, stripes: "#f0e7d8" },
      wedding: { top: "#2f5b46", shade: "#1c3c2d", legs: "#c99c7c", feet: "#a8372c", hem: 900, sash: "#e9b52f" },
    },
  },
  crumb: {
    skin: "#dd9a78", blush: "#c4694f", hair: "#d5d2ca", eyes: "#4a5a72", wide: 1.36, beard: true, cap: "#22324a",
    outfits: { jumper: { top: "#31496b", shade: "#1d2f49", legs: "#5b5349", feet: "#2b2522", hem: 740, knit: "#46628a" } },
  },
};

const BROWS = { neutral: 0, happy: -5, sad: 13, angry: -17, surprised: 3, afraid: 15, sly: -9 };
const MOUTHS = {
  neutral: ["M-24 0q24 7 48 0"],
  happy: ["M-36-6q36 44 72 0q-36 10-72 0z", true],
  sad: ["M-20 12q20-18 40 0"],
  angry: ["M-28 -4h56q-4 22-28 22t-28-22z", true],
  surprised: ["M-15 4a15 20 0 1 0 30 0a15 20 0 1 0-30 0z", true],
  afraid: ["M-30 6q8-14 15 0t15 0 15 0 15 0"],
  sly: ["M-26 4q34 12 50-14"],
};

/** `turn` is 0 for the front, about 0.5 for three-quarter, 1 for the side and 2 for the back. */
function head(who, turn, mood) {
  const { skin, blush, hair, eyes, bob, beard, cap } = who;
  const back = turn === 2;
  const side = turn === 1;
  const x = back ? 0 : turn * 50;
  const gap = 38 * (1 - 0.45 * (back ? 0 : turn));
  const wideEyes = mood === "surprised" || mood === "afraid";
  const eye = (at, sign) => {
    const lid = mood === "sly" || mood === "angry" ? 8 : wideEyes ? 17 : 12;
    const shut = mood === "happy";
    return `<g transform="translate(${at} -4)">${
      shut
        ? `<path d="M-13 2q13-15 26 0" fill="none" stroke="${INK}" stroke-width="6" stroke-linecap="round"/>`
        : `<ellipse rx="14" ry="${lid}" fill="#fffaf2"/><circle r="${wideEyes ? 6 : 8}" cx="${side ? 4 : turn * 5}" fill="${eyes}"/><circle r="4" cx="${side ? 5 : turn * 5}" fill="${INK}"/>`
    }<path d="M-17 ${-24 + BROWS[mood] * -sign * 0.5 - (wideEyes ? 9 : 0)}q17-9 34 ${BROWS[mood] * sign * 1}" fill="none" stroke="${beard ? "#aba69b" : hair}" stroke-width="8" stroke-linecap="round"/></g>`;
  };
  const [mouth, filled] = MOUTHS[mood];
  const face = back
    ? ""
    : `<g fill="${blush}" opacity=".35"><ellipse cx="${x - gap - 14}" cy="28" rx="17" ry="11"/><ellipse cx="${x + gap + (side ? 4 : 14)}" cy="28" rx="${side ? 10 : 17}" ry="11"/></g>
       ${side ? "" : eye(x - gap, 1)}${eye(side ? 56 : x + gap, side ? 1 : -1)}
       ${side ? `<path d="M80-6q34 26 6 38z" fill="${skin}"/>` : `<path d="M${x + turn * 14 - 2} 4q${10 + turn * 14} 24-6 28" fill="none" stroke="${blush}" stroke-width="7" stroke-linecap="round"/>`}
       ${beard ? `<path d="M${x - 78 + turn * 30} 26q${78 - turn * 30} 34 ${156 - turn * 62} 0q10 104-${78 - turn * 31} 116q-88-12-${78 - turn * 31}-116z" fill="${hair}"/>` : ""}
       <path d="${mouth}" transform="translate(${side ? 60 : x + turn * 6} ${beard ? 66 : 54}) scale(${side ? 0.6 : 1 - turn * 0.2} 1)" fill="${filled ? "#6b2323" : "none"}" stroke="#6b2b2a" stroke-width="7" stroke-linecap="round" stroke-linejoin="round"/>`;
  const behind = bob
    ? side
      ? `<path d="M46-104C-60-150-128-70-112 20c4 40-2 66-12 84 40 14 92 8 118-14z" fill="${hair}"/>`
      : `<path d="M-104 0c-16-160 224-160 208 0 0 50 2 78 14 100-70 24-166 24-236 0 12-22 14-50 14-100z" fill="${hair}"/>`
    : "";
  const fringe = back
    ? bob
      ? `<path d="M-104 0c-16-160 224-160 208 0 0 50 2 78 14 100-70 26-166 26-236 0 12-22 14-50 14-100z" fill="${hair}"/><path d="M-60-60c-14 60-12 110-6 160M10-90c0 70 2 130 0 198M64-60c12 60 12 100 8 158" stroke="#fff" stroke-opacity=".08" stroke-width="8" fill="none"/>`
      : `<path d="M-90-10c0-120 180-120 180 0 0 60-20 84-90 88-70-4-90-28-90-88z" fill="${hair}"/>`
    : bob
      ? side
        ? `<path d="M82-54C66-130-60-140-98-40c-10 34 0 70 20 90 34-10 46-50 44-84 40 6 82 0 116-20z" fill="${hair}"/>`
        : `<path d="M-98 6c-10-150 206-156 198 0-10-32-28-52-${40 - turn * 30}-62-40 34-100 42-${130 + turn * 10} 30-14 8-22 18-28 32z" fill="${hair}"/>`
      : side
        ? `<path d="M-88 20c-20-60 0-90 20-100l20 90z" fill="${hair}"/>`
        : `<path d="M-92 30c-10-40-4-70 6-84l12 70zM92 30c10-40 4-70-6-84l-12 70z" fill="${hair}"/>`;
  const hat = cap
    ? `<path d="M-108-44c-20-104 236-104 216 0z" fill="${cap}"/><path d="M-100-52h200v30h-200z" fill="#141f30"/>${
        back ? "" : `<path d="M${side ? 30 : -84 + turn * 60}-24q${side ? 60 : 84}-16 ${side ? 100 : 168} 0q-14 26-${side ? 100 : 168} 6z" fill="#0f1724"/><circle cx="${side ? 74 : x}" cy="-72" r="15" fill="#d8b04a"/>`
      }`
    : "";
  return `${behind}<ellipse rx="88" ry="102" fill="${skin}"/>${side || back ? "" : `<ellipse rx="88" ry="102" fill="url(#lit)"/>`}
    ${bob ? "" : side ? `<ellipse cx="-14" cy="8" rx="16" ry="24" fill="${blush}" opacity=".6"/>` : ""}${face}${fringe}${hat}`;
}

const line = (points, width, color) => `<path d="M${points.map((point) => point.join(" ")).join("L")}" fill="none" stroke="${color}" stroke-width="${width}" stroke-linecap="round" stroke-linejoin="round"/>`;

/** Joints are offsets from the shoulder or the hip, for the arm or leg on the left and the right of the picture. */
const STANDING = { arms: [[[-34, 120], [-30, 235]], [[34, 120], [30, 235]]], legs: [[[0, 150], [0, 290]], [[0, 150], [0, 290]]], lean: 0, drop: 0 };

export const POSES = {
  stands: STANDING,
  points: { ...STANDING, arms: [[[-50, 100], [6, 190]], [[110, -30], [230, -86]]], lean: 3 },
  shrugs: { ...STANDING, arms: [[[-70, 90], [-150, 20]], [[70, 90], [150, 20]]] },
  climbs: { arms: [[[-60, 80], [-16, 160]], [[80, 30], [150, -60]]], legs: [[[-30, 140], [-60, 280]], [[70, 60], [80, 190]]], lean: 9, drop: 0 },
  laughs: { ...STANDING, arms: [[[-60, 100], [30, 150]], [[60, 100], [-20, 165]]], lean: -9 },
};

function body(who, outfit, turn, mood, pose) {
  const { top, shade, legs, feet, hem, hood, buttons, stripes, sash, knit } = outfit;
  const { wide } = who;
  const back = turn === 2;
  const side = turn === 1;
  const narrow = side ? 0.62 : 1 - 0.14 * (back ? 0 : turn);
  const shoulder = 92 * narrow * (1 + (wide - 1) * 0.6);
  const hip = 48 * narrow * wide;
  const bottom = 124 * narrow * wide;
  const belly = 118 * wide * narrow;
  const leg = ([knee, foot], sign) => {
    const at = side ? sign * 12 : sign * hip;
    const end = [at + foot[0], 800 + foot[1]];
    const toe = side ? 30 : back ? 0 : sign * 8 + turn * 26;
    return `${line([[at, hem - 24], [at + knee[0], 800 + knee[1]], end], 62, legs)}
      <path d="M${end[0] - 38} ${end[1] - 80}h76v74q${toe + 8} 6 ${toe + 6} 34H${end[0] - 40}q-4-60 2-108z" fill="${feet}"/>`;
  };
  const arm = ([elbow, hand], sign) => {
    const at = [side ? 0 : sign * (shoulder - 16), 372];
    const point = ([x, y]) => [at[0] + x * (side ? 0.4 : 1), at[1] + y];
    return `<circle cx="${point(hand)[0]}" cy="${point(hand)[1] + 14}" r="27" fill="${who.skin}"/>${line([at, point(elbow), point(hand)], 60, sign < 0 || side ? shade : top)}${line([at, point(elbow), point(hand)], 50, top)}`;
  };
  const coat = `M${-shoulder} 372q6-62 ${shoulder}-66 ${shoulder - 6} 4 ${shoulder} 66Q${belly + 6} ${(372 + hem) / 2} ${bottom} ${hem}Q0 ${hem + 26} ${-bottom} ${hem}Q${-belly - 6} ${(372 + hem) / 2} ${-shoulder} 372z`;
  const bands = stripes
    ? `<g clip-path="url(#coat)" stroke="${stripes}" stroke-width="15" fill="none">${[400, 446, 492, 538, 584, 630, 676].map((y) => `<path d="M-200 ${y}q200 26 400 0"/>`).join("")}</g>`
    : knit
      ? `<g clip-path="url(#coat)" stroke="${knit}" stroke-width="6" stroke-dasharray="4 13" fill="none">${[420, 450, 480, 510, 540, 570, 600, 630, 660, 690, 720].map((y) => `<path d="M-240 ${y}q240 30 480 0"/>`).join("")}</g>`
      : "";
  const middle = back ? 0 : side ? 58 * wide : turn * 44;
  const front = `${sash ? `<path d="M${-belly * 0.9} 560q${belly * 0.9} 34 ${belly * 1.8} 0v34q-${belly * 0.9} 34-${belly * 1.8} 0z" fill="${sash}"/>` : ""}${
    buttons && !back
      ? `<path d="M${middle} 330Q${middle + 12} 560 ${middle} ${hem + 10}" stroke="${shade}" stroke-width="5" fill="none"/>${[420, 510, 600, 690].map((y) => `<circle cx="${middle - 16}" cy="${y}" r="8" fill="${buttons}"/>`).join("")}
         ${side ? "" : [-1, 1].map((sign) => `<path d="M${sign * 62 * narrow + middle * 0.6 - 26} 640h52v12h-52z" fill="${shade}"/>`).join("")}`
      : ""
  }`;
  const hoodShape = hood
    ? back
      ? `<path d="M-84 330q84-52 168 0-10 128-84 146-74-18-84-146z" fill="${shade}"/><path d="M-66 338q66-36 132 0-8 96-66 112-58-16-66-112z" fill="${top}"/>`
      : `<path d="M${side ? -98 : -92} 350q${side ? 20 : 92}-90 ${side ? 150 : 184} 0-90 40-${side ? 150 : 184} 0z" fill="${shade}"/>`
    : `<path d="M-46 318h92v24q-46 20-92 0z" fill="${shade}"/>`;
  const [left, right] = pose.arms;
  const near = side ? arm(right, 1) : "";
  const [a, b] = pose.legs;
  return `<g transform="translate(300 0) rotate(${pose.lean} 0 780)">
    <defs><clipPath id="coat"><path d="${coat}"/></clipPath></defs>
    ${leg(a, -1)}${leg(b, 1)}
    ${side ? "" : back ? "" : arm(left, -1) + arm(right, 1)}
    <rect x="-34" y="250" width="68" height="90" rx="28" fill="${who.skin}"/><rect x="-34" y="262" width="68" height="40" fill="#000" opacity=".12"/>
    ${back ? "" : hoodShape}
    <path d="${coat}" fill="${top}"/>${bands}<path d="${coat}" fill="url(#round)"/>${front}
    ${back ? arm(left, -1) + arm(right, 1) : ""}${near}
    <g transform="translate(${side ? 8 : back ? 0 : turn * 6} 178)">${head(who, turn, mood)}</g>
    ${back ? hoodShape : ""}
  </g>`;
}

const PAPER = { sheet: ["#e9eaea", "#c9cbcc"], dusk: ["#46617a", "#1b2836"], lamp: ["#f1c069", "#7d3f27"], sea: ["#a9c6c9", "#587f8a"] };

/** `view` is the part of the drawing to show. The whole person is 600 by 1200. */
export function figure(name, { outfit, turn = 0, mood = "neutral", pose = "stands", view = [40, 40, 520, 1130], paper = "sheet", back = "" } = {}) {
  const who = FOLK[name];
  const wear = who.outfits[outfit ?? Object.keys(who.outfits)[0]];
  const [light, dark] = PAPER[paper];
  const [x, y, w, h] = view;
  const scale = Math.max(1, 1000 / Math.max(w, h));
  return svg(
    `<defs>
      <linearGradient id="paper" gradientUnits="userSpaceOnUse" x1="0" y1="0" x2="0" y2="1200"><stop stop-color="${light}"/><stop offset=".84" stop-color="${light}"/><stop offset="1" stop-color="${dark}"/></linearGradient>
      <linearGradient id="round"><stop stop-color="#000" stop-opacity=".22"/><stop offset=".34" stop-color="#fff" stop-opacity=".1"/><stop offset="1" stop-color="#000" stop-opacity=".2"/></linearGradient>
      <radialGradient id="lit" cx=".36" cy=".3" r=".8"><stop stop-color="#fff" stop-opacity=".22"/><stop offset=".6" stop-color="#fff" stop-opacity="0"/><stop offset="1" stop-color="#000" stop-opacity=".12"/></radialGradient>
      <radialGradient id="ground"><stop stop-color="#000" stop-opacity=".34"/><stop offset="1" stop-color="#000" stop-opacity="0"/></radialGradient>
    </defs>
    <rect x="${x}" y="${y}" width="${w}" height="${h}" fill="url(#paper)"/>${back}
    <ellipse cx="306" cy="${FLOOR - 6}" rx="${190 * who.wide}" ry="26" fill="url(#ground)"/>
    ${body(who, wear, turn, mood, POSES[pose])}`,
    view,
    [Math.round(w * scale), Math.round(h * scale)],
  );
}

const HEAD = [140, 20, 320, 320];
export const face = (name, mood, more = {}) => figure(name, { mood, view: HEAD, ...more });

/** What hands do, close up. */
export function hands(name, holding) {
  const { skin, blush, outfits } = FOLK[name];
  const { top, shade } = Object.values(outfits)[0];
  const thing = {
    mug: `<path d="M210 110h170v200q-85 40-170 0z" fill="#f3efe6"/><path d="M380 150q80 0 74 70t-80 60" fill="none" stroke="#f3efe6" stroke-width="26"/><path d="M210 180h170v26H210z" fill="#a8372c"/>`,
    matches: `<path d="M270 60l24 210" stroke="#c99c5a" stroke-width="16" stroke-linecap="round"/><path d="M262 66c-34-50 10-60 4-104 50 40 46 84 10 106z" fill="#f2a02e"/>`,
  }[holding];
  return svg(
    `<rect width="600" height="450" fill="#dfe1e1"/>${line([[-20, 440], [130, 330]], 190, shade)}${line([[-20, 440], [130, 330]], 172, top)}
     ${line([[620, 440], [470, 340]], 190, shade)}${line([[620, 440], [470, 340]], 172, top)}
     <circle cx="196" cy="280" r="78" fill="${skin}"/><circle cx="404" cy="290" r="78" fill="${skin}"/>${thing}
     ${[0, 1, 2, 3].map((n) => line([[178, 226 + n * 34], [268 - n * 4, 222 + n * 34]], 32, skin) + line([[186, 243 + n * 34], [262 - n * 4, 239 + n * 34]], 4, blush)).join("")}
     ${[0, 1, 2, 3].map((n) => line([[424, 236 + n * 34], [332 + n * 4, 232 + n * 34]], 32, skin) + line([[416, 253 + n * 34], [338 + n * 4, 249 + n * 34]], 4, blush)).join("")}`,
    [0, 0, 600, 450],
    [1200, 900],
  );
}

export const THINGS = {
  lantern: svg(
    `<rect width="600" height="600" fill="#dfe1e1"/><ellipse cx="300" cy="530" rx="170" ry="22" fill="#000" opacity=".16"/><path d="M200 170q100-160 200 0" fill="none" stroke="#6e5322" stroke-width="14"/>
     <path d="M220 170h160l24 44H196z" fill="#b98a35"/><path d="M212 214h176v230H212z" fill="#f7d98a"/><path d="M300 400c-56-40-22-84 0-126 24 44 56 84 0 126z" fill="#f08c2b"/><path d="M212 214h176M212 444h176M256 214v230M344 214v230" stroke="#8d6623" stroke-width="12"/><path d="M190 444h220v66q-110 26-220 0z" fill="#b98a35"/>`,
    [0, 0, 600, 600],
    [900, 900],
  ),
  flask: svg(
    `<rect width="600" height="600" fill="#dfe1e1"/><ellipse cx="300" cy="540" rx="120" ry="18" fill="#000" opacity=".16"/><rect x="222" y="170" width="156" height="370" rx="26" fill="#3f6673"/><path d="M222 260h156v44H222zM222 420h156v20H222z" fill="#f0e7d8"/><rect x="236" y="76" width="128" height="104" rx="18" fill="#c9c4b8"/><path d="M250 190v330" stroke="#fff" stroke-opacity=".25" stroke-width="14"/>`,
    [0, 0, 600, 600],
    [900, 900],
  ),
};

function svg(content, view, [width, height]) {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="${view.join(" ")}">${content}</svg>`;
}
