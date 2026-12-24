// Invented people, places and a brand for the demo. Nobody here is real, and nothing here is footage.

const svg = (body, w = 1600, h = 900) => new TextEncoder().encode(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">${body}</svg>`);

const PEOPLE = {
  nonna: { skin: "#e8a676", hair: "#d9dde2", shirt: "#6d2b45", back: ["#2b3a2e", "#8a5a34"], bun: true, glasses: true },
  chef: { skin: "#c9794d", hair: "#2a1a14", shirt: "#f3efe6", back: ["#14303a", "#4e8a8c"], hat: true, moustache: true },
  host: { skin: "#f0bd8f", hair: "#b4432a", shirt: "#1f4a63", back: ["#1b1d3a", "#6a4b8a"], long: true },
  courier: { skin: "#8a5236", hair: "#15110f", shirt: "#e0862b", back: ["#7a2f22", "#e3a04c"], cap: true },
};
const MOODS = { calm: "M-70 92q70 52 140 0", shout: "M-62 80q62-34 124 0q-10 90-62 90t-62-90z", worried: "M-60 116q60-52 120 0" };

/** One drawn person in one mood. The same person looks the same each time. */
export function portrait(name, mood = "calm", turn = 0) {
  const { skin, hair, shirt, back, ...look } = PEOPLE[name];
  const open = mood === "shout";
  return svg(`<defs><linearGradient id="b" x2="1" y2="1"><stop stop-color="${back[0]}"/><stop offset="1" stop-color="${back[1]}"/></linearGradient></defs>
    <rect width="1600" height="900" fill="url(#b)"/><g fill="#fff" opacity=".07"><circle cx="${260 + turn}" cy="240" r="190"/><circle cx="1330" cy="${600 - turn}" r="260"/></g>
    <g transform="translate(${800 + turn} 480) rotate(${turn / 30})">
      ${look.long ? `<path d="M-215-60c-30-260 460-260 430 0l30 330h-490z" fill="${hair}"/>` : ""}
      <path d="M-420 520c10-220 160-270 420-270s410 50 420 270z" fill="${shirt}"/><rect x="-62" y="150" width="124" height="150" rx="50" fill="${skin}"/>
      <ellipse cx="-188" cy="10" rx="36" ry="52" fill="${skin}"/><ellipse cx="188" cy="10" rx="36" ry="52" fill="${skin}"/>
      <ellipse rx="186" ry="222" fill="${skin}"/>
      ${look.hat ? `<path d="M-180-130h360l-26-90c80-120-90-190-150-110-60-90-190-20-150 60-80 0-90 60-34 140z" fill="#fdfcf8"/>` : look.cap ? `<path d="M-190-90c0-190 380-190 380 0l120 26H-190z" fill="#2c3442"/>` : `<path d="M-192-40c-10-230 394-230 384 0-60-90-300-110-384 0z" fill="${hair}"/>`}
      ${look.bun ? `<circle cy="-246" r="70" fill="${hair}"/>` : ""}
      <g fill="#fff"><ellipse cx="-72" cy="-20" rx="44" ry="${open ? 52 : 38}"/><ellipse cx="72" cy="-20" rx="44" ry="${open ? 52 : 38}"/></g>
      <g fill="#1a1412"><circle cx="${-64 + turn / 12}" cy="-14" r="18"/><circle cx="${80 + turn / 12}" cy="-14" r="18"/></g>
      ${look.glasses ? `<g fill="none" stroke="#1a1412" stroke-width="11"><circle cx="-72" cy="-20" r="62"/><circle cx="72" cy="-20" r="62"/><path d="M-10-20h20"/></g>` : ""}
      <ellipse cy="44" rx="34" ry="42" fill="#000" opacity=".14"/>
      ${look.moustache ? `<path d="M0 78c-40-26-120-8-138 34 60 10 110 6 138-14 28 20 78 24 138 14-18-42-98-60-138-34z" fill="${hair}"/>` : ""}
      <path d="${MOODS[mood]}" fill="${open ? "#4a1016" : "none"}" stroke="#4a1016" stroke-width="13" stroke-linecap="round" transform="translate(0 ${look.moustache ? 26 : 8})"/>
    </g>`);
}

const kitchen = `<rect width="1600" height="900" fill="#1f3a3d"/><path d="M0 640h1600v260H0z" fill="#7a4a2c"/><path d="M0 640h1600v26H0z" fill="#b6794b"/><rect x="180" y="130" width="420" height="300" fill="#f3d9a0"/><path d="M390 130v300M180 280h420" stroke="#1f3a3d" stroke-width="16"/><g fill="#c0422c"><rect x="820" y="420" width="260" height="220" rx="20"/><path d="M780 440h340v30H780z"/></g><g stroke="#f3efe6" stroke-width="16" fill="none" opacity=".5" stroke-linecap="round"><path d="M880 380q-40-60 0-120t0-120M960 380q-40-60 0-120t0-120M1040 380q-40-60 0-120t0-120"/></g>`;
const booth = `<rect width="1600" height="900" fill="#131a2b"/><rect x="330" y="160" width="940" height="430" fill="#f0a24a"/><rect x="370" y="200" width="860" height="350" fill="#2f1d3f"/><path d="M0 700h1600v200H0z" fill="#0b0f1a"/><g fill="#e4e9f2"><rect x="760" y="560" width="80" height="150" rx="40"/><path d="M792 700h16v120h-16z"/></g><circle cx="1130" cy="260" r="26" fill="#ff4f43"/>`;
const timer = `<rect width="1600" height="900" fill="#e8dcc4"/><circle cx="800" cy="470" r="290" fill="#c0422c"/><circle cx="800" cy="470" r="220" fill="#fbf6ea"/><path d="M800 470V300M800 470l120 70" stroke="#241f1d" stroke-width="20" stroke-linecap="round"/><path d="M740 150h120v50H740z" fill="#7a2217"/>`;
const phone = `<rect width="1600" height="900" fill="#2c4a3a"/><rect x="610" y="90" width="380" height="720" rx="56" fill="#0b0f12"/><rect x="634" y="116" width="332" height="668" rx="36" fill="#f5efe4"/><circle cx="800" cy="330" r="86" fill="#c0422c"/><rect x="690" y="470" width="220" height="24" rx="12" fill="#241f1d"/><rect x="720" y="516" width="160" height="16" rx="8" fill="#241f1d" opacity=".4"/><rect x="690" y="660" width="220" height="70" rx="35" fill="#e0862b"/>`;

export const PLACES = { kitchen: svg(kitchen), booth: svg(booth), timer: svg(timer), phone: svg(phone) };

const noodle = (stroke) => `<path d="M60 150c70-120 140 60 210-40s120-70 170 10" fill="none" stroke="${stroke}" stroke-width="26" stroke-linecap="round"/>`;
const word = (fill) => `<text x="250" y="262" text-anchor="middle" font-family="Georgia, serif" font-size="74" font-weight="700" fill="${fill}">Al Dente</text>`;

export const LOGOS = {
  "Al Dente master": svg(noodle("#e0862b") + word("#7a2217"), 500, 300),
  "Al Dente reversed": svg(noodle("#f2c14e") + word("#fbf6ea"), 500, 300),
  "Al Dente noodle": svg(`<circle cx="250" cy="150" r="140" fill="#c0422c"/><g transform="translate(75 45) scale(.7)">${noodle("#fbf6ea")}</g>`, 500, 300),
};

const RATE = 22_050;

/** A sound made of arithmetic: notes in turn, each a few decaying sines. */
export function tune(notes, { beat = 0.3, bright = 2 } = {}) {
  const samples = new Int16Array(Math.ceil(notes.length * beat * RATE));
  for (let at = 0; at < samples.length; at += 1) {
    const time = at / RATE;
    const pitch = notes[Math.floor(time / beat)];
    const since = time % beat;
    let value = 0;
    for (let part = 1; pitch && part <= bright; part += 1) value += Math.sin(2 * Math.PI * pitch * part * time) / part;
    samples[at] = value * 9000 * Math.exp(-since * 5) * Math.min(1, since * 200);
  }
  const header = Buffer.alloc(44);
  header.write("RIFF", 0);
  header.writeUInt32LE(36 + samples.byteLength, 4);
  header.write("WAVEfmt ", 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(RATE, 24);
  header.writeUInt32LE(RATE * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36);
  header.writeUInt32LE(samples.byteLength, 40);
  return new Uint8Array(Buffer.concat([header, Buffer.from(samples.buffer)]));
}
