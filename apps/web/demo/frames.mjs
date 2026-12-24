/**
 * Original placeholder frames for a throwaway studio, so covers, boards and players can be judged
 * with pictures in them. Real stills stay out of Git.
 */
const W = 1920;
const H = 1080;

const person = (x, y, size, fill) =>
  `<g transform="translate(${x} ${y}) scale(${size})" fill="${fill}"><circle cy="-150" r="52"/><path d="M-112 60c0-120 40-150 112-150s112 30 112 150z"/></g>`;

const gradient = (id, from, to, extra = 'x2="0" y2="1"') =>
  `<linearGradient id="${id}" ${extra}><stop stop-color="${from}"/><stop offset="1" stop-color="${to}"/></linearGradient>`;

const stars = (count, seed) =>
  Array.from({ length: count }, (_, n) => {
    const x = (Math.sin(n * 12.9898 + seed) * 43758.5453) % 1;
    const y = (Math.sin(n * 78.233 + seed) * 12345.6789) % 1;
    return `<circle cx="${Math.abs(x) * W}" cy="${Math.abs(y) * 560}" r="${1 + (n % 3)}" opacity="${0.35 + (n % 5) / 9}"/>`;
  }).join("");

export const FRAMES = {
  alps: `<defs>${gradient("a", "#0b1a33", "#3d5f86")}${gradient("b", "#dfeefc", "#6f8fb0")}</defs>
    <rect width="${W}" height="${H}" fill="url(#a)"/><g fill="#fff">${stars(70, 3)}</g>
    <path d="M0 720 330 330l210 240 260-390 360 470 250-260 510 420v270H0z" fill="url(#b)"/>
    <path d="m800 180 130 170-60 40-70-60-90 70-40-70zM330 330l80 92-70 40-60-30zM1410 390l110 90-90 30-70-40z" fill="#fff"/>
    <path d="M0 860c400-120 760-60 1080-20s600-10 840-90v330H0z" fill="#0c1626"/>
    <path d="M900 905h180l70 175H830z" fill="#ffd27a"/><path d="M900 905h180l12 30H888z" fill="#fff3d2"/>
    ${person(990, 1010, 0.42, "#0c1626")}`,
  scrapbook: `<defs>${gradient("a", "#3a281b", "#1b110b")}</defs><rect width="${W}" height="${H}" fill="url(#a)"/>
    <g transform="rotate(-6 640 540)"><rect x="330" y="230" width="600" height="640" fill="#f4ecdb"/><rect x="370" y="270" width="520" height="460" fill="#7fa7b8"/><circle cx="780" cy="370" r="46" fill="#f8d98a"/><path d="M370 610c180-90 330-60 520-30v150H370z" fill="#3f6b57"/>${person(560, 670, 0.9, "#24333c")}${person(720, 680, 0.86, "#8b3f2b")}</g>
    <g transform="rotate(5 1300 560)"><rect x="1040" y="300" width="520" height="560" fill="#f4ecdb"/><rect x="1076" y="336" width="448" height="396" fill="#d9a05b"/>${person(1230, 680, 0.78, "#4b2b20")}${person(1390, 684, 0.76, "#284352")}</g>`,
  boardroom: `<defs>${gradient("a", "#2b3640", "#11161b")}${gradient("w", "#cfe3ee", "#7fa0b3")}</defs>
    <rect width="${W}" height="${H}" fill="url(#a)"/><g fill="url(#w)"><rect x="140" y="120" width="460" height="420"/><rect x="640" y="120" width="640" height="420"/><rect x="1320" y="120" width="460" height="420"/></g>
    <g fill="#5f7c8d" opacity=".7"><path d="M660 540V360h90v-70h80v250zM900 540V320h110v220zM1080 540V260h70v280z"/></g>
    ${[340, 620, 1300, 1580].map((x) => person(x, 720, 1.05, "#0d1216")).join("")}
    <path d="M180 760h1560l180 320H0z" fill="#3b2a20"/><path d="M180 760h1560l14 24H166z" fill="#7b5a44"/>
    ${person(960, 700, 1.25, "#0a0e11")}<rect x="925" y="800" width="58" height="104" rx="10" fill="#9fe0ff"/>`,
  tarmac: `<defs>${gradient("a", "#f2a65a", "#5a4a78")}</defs><rect width="${W}" height="${H}" fill="url(#a)"/>
    <circle cx="1390" cy="560" r="120" fill="#ffe2ad"/><rect y="690" width="${W}" height="390" fill="#2a2636"/>
    <path d="M0 860h1920v14H0zM820 940h280v16H820z" fill="#f2d9a8" opacity=".5"/>
    <path d="M360 610h820c120 0 190 40 220 84-60 36-150 46-260 46H420l-210-210h70z" fill="#efe9f2"/>
    <path d="m700 700 280 170h90L930 690z" fill="#cfc4d8"/><g fill="#5a4a78">${Array.from({ length: 11 }, (_, n) => `<circle cx="${520 + n * 56}" cy="652" r="13"/>`).join("")}</g>`,
  console: `<rect width="${W}" height="${H}" fill="#071018"/><g fill="none" stroke="#1f4a63" stroke-width="3"><path d="M0 270h1920M0 540h1920M0 810h1920M480 0v1080M960 0v1080M1440 0v1080"/></g>
    <rect x="230" y="220" width="560" height="560" fill="#0f2a3a"/><rect x="1130" y="220" width="560" height="560" fill="#0f2a3a"/>
    ${person(510, 690, 1.9, "#4fb8d8")}${person(1410, 690, 1.9, "#4fb8d8")}
    <rect x="230" y="860" width="1460" height="56" fill="#12303f"/><rect x="230" y="860" width="430" height="56" fill="#ff8f2a"/>
    <path d="M790 500h340" stroke="#ff8f2a" stroke-width="6" stroke-dasharray="26 26"/>`,
  alarm: `<defs><radialGradient id="a"><stop stop-color="#ff5a45"/><stop offset=".5" stop-color="#8f1616"/><stop offset="1" stop-color="#1c0406"/></radialGradient></defs>
    <rect width="${W}" height="${H}" fill="url(#a)"/><path d="M960 160 1500 0H420z" fill="#ffb3a1" opacity=".5"/>
    ${person(420, 900, 1.5, "#180305")}${person(960, 860, 2, "#120204")}${person(1520, 910, 1.45, "#180305")}<rect y="940" width="${W}" height="140" fill="#0c0102"/>`,
  phones: `<defs>${gradient("a", "#10243a", "#04080f")}${gradient("c", "#f0b36b", "#a8442e")}${gradient("d", "#6fb4c9", "#2b4f6d")}</defs>
    <rect width="${W}" height="${H}" fill="url(#a)"/><path d="M740 540c120-150 320-150 440 0" fill="none" stroke="#dff3ff" stroke-width="8" stroke-dasharray="2 26" stroke-linecap="round"/>
    <g><rect x="420" y="150" width="380" height="780" rx="54" fill="#0a0d12"/><rect x="440" y="172" width="340" height="736" rx="38" fill="url(#c)"/><rect x="1120" y="150" width="380" height="780" rx="54" fill="#0a0d12"/><rect x="1140" y="172" width="340" height="736" rx="38" fill="url(#d)"/></g>
    ${person(610, 848, 1.35, "#3a1711")}${person(1310, 848, 1.35, "#10202c")}`,
  tree: `<defs>${gradient("a", "#f7d9a0", "#8fb7a0")}</defs><rect width="${W}" height="${H}" fill="url(#a)"/>
    <g fill="#6f9488" opacity=".55"><path d="M0 640V420h120v-90h90v140h110v-220h100v220h140v-90h120v260zM1240 640V360h110v-130h90v200h130v-80h120v110h230v180z"/></g>
    <path d="M0 640c500-70 1300-80 1920 0v440H0z" fill="#4e7a4c"/><path d="M0 860c600-90 1300-70 1920 20v200H0z" fill="#3a5f3c"/>
    <path d="M900 900c40-160 10-280-30-400l70 60 30-120 40 130 80-70c-60 110-70 260-30 400z" fill="#3a2718"/>
    <g fill="#d9772e"><circle cx="960" cy="280" r="220"/><circle cx="760" cy="380" r="150"/><circle cx="1170" cy="380" r="160"/></g><g fill="#f0a24a"><circle cx="900" cy="230" r="130"/><circle cx="1130" cy="320" r="90"/></g>
    ${person(1380, 930, 1.25, "#22303a")}`,
  bedroom: `<defs>${gradient("a", "#0d1526", "#05080f")}<radialGradient id="g"><stop stop-color="#9fd8ff" stop-opacity=".75"/><stop offset="1" stop-color="#9fd8ff" stop-opacity="0"/></radialGradient></defs>
    <rect width="${W}" height="${H}" fill="url(#a)"/><rect x="1260" y="130" width="380" height="440" fill="#1a2d4d"/><path d="M1450 130v440M1260 350h380" stroke="#0a1120" stroke-width="14"/><circle cx="1540" cy="230" r="46" fill="#e9f1ff"/>
    <circle cx="800" cy="600" r="430" fill="url(#g)"/>${person(690, 760, 1.6, "#1a2536")}<rect x="850" y="600" width="70" height="126" rx="12" fill="#d8f0ff" transform="rotate(12 885 660)"/>
    <path d="M160 800c300-120 900-90 1500 20v260H160z" fill="#22304a"/>`,
};

export const frameSvg = (name) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}">${FRAMES[name]}</svg>`;
