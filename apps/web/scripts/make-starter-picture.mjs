// Draws the picture that a first film starts with, and writes src/onboarding/starter.webp.
//
//   node scripts/make-starter-picture.mjs
//
// It is ALM's own drawing, under the license of this repository, so anybody's first film may go anywhere. It has
// more than one thing to move in on: the plate, the cat, the window and the clock.
import { writeFileSync } from "node:fs";
import { chromium } from "@playwright/test";

const [WIDTH, HEIGHT] = [1600, 900];

const strand = (d, color = "#f2c14e", width = 13) => `<path d="${d}" fill="none" stroke="${color}" stroke-width="${width}" stroke-linecap="round"/>`;

const wall = `<rect width="1600" height="900" fill="#1f3a3d"/><g fill="#fff" opacity=".035"><circle cx="1330" cy="180" r="270"/><circle cx="700" cy="560" r="330"/></g>`;

const night = `<g transform="translate(150 110)"><rect x="-22" y="-22" width="424" height="344" rx="10" fill="#122427"/><rect width="380" height="300" fill="#1b2350"/>
  <circle cx="276" cy="92" r="46" fill="#fbf0cf"/><circle cx="296" cy="80" r="40" fill="#1b2350"/>
  <g fill="#fbf0cf"><circle cx="60" cy="56" r="4"/><circle cx="142" cy="120" r="3"/><circle cx="104" cy="186" r="3"/><circle cx="214" cy="44" r="3"/><circle cx="330" cy="170" r="3"/></g>
  <path d="M0 300v-62h54v-34h70v52h60v-30h84v44h50v-24h62v54z" fill="#0f1531"/><g fill="#f0a24a"><rect x="72" y="222" width="14" height="18"/><rect x="204" y="244" width="14" height="18"/></g>
  <path d="M190 0v300M0 150h380" stroke="#122427" stroke-width="14"/><rect x="-40" y="318" width="460" height="22" rx="6" fill="#8a5a34"/></g>`;

const clock = `<g transform="translate(1330 236)"><circle r="104" fill="#7a2217"/><circle r="84" fill="#fbf6ea"/><g stroke="#241f1d" stroke-linecap="round"><path d="M0 0L-26-34" stroke-width="13"/><path d="M0 0L6-62" stroke-width="9"/><g stroke-width="7"><path d="M0-72v-1M72 0h1M0 72v1M-72 0h-1"/></g></g><circle r="9" fill="#c0422c"/></g>`;

const lamp = `<path d="M800 0v128" stroke="#122427" stroke-width="9"/><path d="M640 262L250 700H1350L960 262z" fill="#ffdf9a" opacity=".13"/><path d="M730 262L520 700H1080L870 262z" fill="#ffdf9a" opacity=".12"/>
  <path d="M640 262c14-88 78-140 160-140s146 52 160 140z" fill="#c0422c"/><path d="M668 236c18-58 62-90 110-96" stroke="#e98a6c" stroke-width="12" fill="none" stroke-linecap="round"/><ellipse cx="800" cy="262" rx="160" ry="17" fill="#ffe9b0"/>`;

const table = `<path d="M0 676h1600v224H0z" fill="#7a4a2c"/><path d="M0 676h1600v26H0z" fill="#b6794b"/><g stroke="#5f381f" stroke-width="6" opacity=".6"><path d="M0 770h1600M0 846h1600"/></g><ellipse cx="800" cy="724" rx="470" ry="42" fill="#ffdf9a" opacity=".16"/>`;

/** Spaghetti, sauce, and a dent where something round used to be. */
const plate = `<g transform="translate(610 700)"><ellipse cx="6" cy="46" rx="252" ry="30" fill="#2b170b" opacity=".45"/><ellipse cy="22" rx="250" ry="44" fill="#dfe5ea"/><ellipse cy="14" rx="250" ry="42" fill="#f6f8f9"/><ellipse cy="12" rx="186" ry="28" fill="#dfe5ea"/>
  <path d="M-168 10c4-92 88-122 166-122s164 32 168 122c-60 22-274 22-334 0z" fill="#d99a2b"/>
  ${strand("M-150-2c30-60 90-88 150-90")}${strand("M-156 12c60-46 130-20 170-62", "#ffd978")}${strand("M-120 18c40-70 180-10 236-70")}${strand("M150 6c-20-60-70-92-130-98", "#ffd978")}${strand("M156 14c-70-34-140 2-230-46")}${strand("M-60 20c50-34 140-6 190-30", "#ffd978")}${strand("M-134-34c50-50 110-20 176-58", "#ffd978", 11)}
  ${strand("M170 8c40 10 60 30 44 44", "#f2c14e", 12)}
  <path d="M-88-74c30-34 128-42 174-6 30 24 8 52-28 48-20 26-54 8-74 10-40 10-104-18-72-52z" fill="#b5301d"/><ellipse cx="2" cy="-76" rx="54" ry="21" fill="#7a1a10"/><path d="M-46-70c14 14 80 16 96 0" stroke="#dc6a4c" stroke-width="7" fill="none" stroke-linecap="round"/>
  <g fill="#6fa53c"><ellipse cx="-70" cy="-52" rx="13" ry="6" transform="rotate(-24 -70 -52)"/><ellipse cx="84" cy="-48" rx="13" ry="6" transform="rotate(30 84 -48)"/></g></g>
  <g transform="translate(326 742) rotate(-7)"><path d="M0 0h170" stroke="#aeb8c4" stroke-width="15" stroke-linecap="round"/><path d="M168-15h52M168 0h56M168 15h52M170-15v30" stroke="#aeb8c4" stroke-width="8" stroke-linecap="round"/></g>`;

/** Looks away, with sauce on the chin. */
const cat = `<g transform="translate(1120 0)"><ellipse cx="6" cy="742" rx="180" ry="24" fill="#2b170b" opacity=".45"/>
  <path d="M120 720c120 6 158-70 122-150-10-24-46-16-38 12 16 50-6 80-76 78z" fill="#d97b2b"/><path d="M236 566c-10-22-40-14-34 10 4 12 6 22 6 30l38-8c-2-14-6-24-10-32z" fill="#fbf0e0"/>
  <path d="M-150 742c-20-190 40-300 150-300s168 110 150 300z" fill="#e58a35"/><path d="M-62 742c-14-120 16-190 62-190s76 70 62 190z" fill="#fbf0e0"/>
  <g stroke="#b8601c" stroke-width="16" stroke-linecap="round"><path d="M-128 600l40 8M-134 656l42 4M128 600l-40 8M134 656l-42 4"/></g>
  <path d="M-138 344l-4-128 96 56zM138 344l4-128-96 56z" fill="#e58a35"/><path d="M-116 300l-2-50 42 26zM116 300l2-50-42 26z" fill="#f0b9a0"/>
  <path d="M-164 384c0-94 74-136 164-136s164 42 164 136-74 128-164 128-164-34-164-128z" fill="#e58a35"/>
  <g stroke="#b8601c" stroke-width="15" stroke-linecap="round"><path d="M0 262v46M-36 270l6 34M36 270l-6 34"/></g>
  <path d="M-76 456c0-40 34-58 76-58s76 18 76 58-34 52-76 52-76-12-76-52z" fill="#fbf0e0"/>
  <g fill="#fdfcf4"><ellipse cx="-68" cy="372" rx="38" ry="42"/><ellipse cx="68" cy="372" rx="38" ry="42"/></g><g fill="#1a1412"><ellipse cx="-46" cy="362" rx="15" ry="22"/><ellipse cx="90" cy="362" rx="15" ry="22"/></g>
  <g fill="#e58a35"><path d="M-110 366c0-50 84-56 84 0-26-18-58-18-84 0z"/><path d="M26 366c0-56 84-50 84 0-26-18-58-18-84 0z"/></g>
  <path d="M-15 416h30l-15 17z" fill="#c4543c"/><path d="M0 432c-4 22-34 22-38 6M0 432c4 22 34 22 38 6" stroke="#4a1016" stroke-width="7" fill="none" stroke-linecap="round"/>
  <path d="M-34 462c20 16 56 14 74-4 10 24-6 40-34 40-26 0-44-14-40-36z" fill="#b5301d"/><circle cx="58" cy="478" r="7" fill="#b5301d"/>
  <g stroke="#fbf0e0" stroke-width="5" stroke-linecap="round" opacity=".9"><path d="M-92 440l-84-14M-92 456l-86 10M92 440l84-14M92 456l86 10"/></g>
  <g fill="#fbf0e0"><ellipse cx="-44" cy="732" rx="42" ry="22"/><ellipse cx="44" cy="732" rx="42" ry="22"/></g></g>`;

const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${WIDTH}" height="${HEIGHT}" viewBox="0 0 1600 900">${wall}${night}${clock}${lamp}${table}${plate}${cat}</svg>`;

const browser = await chromium.launch();
try {
  const page = await browser.newPage();
  const url = await page.evaluate(async ([source, width, height]) => {
    const image = new Image();
    image.src = `data:image/svg+xml,${encodeURIComponent(source)}`;
    await image.decode();
    const canvas = Object.assign(document.createElement("canvas"), { width, height });
    canvas.getContext("2d").drawImage(image, 0, 0, width, height);
    return canvas.toDataURL("image/webp", 0.9);
  }, [svg, WIDTH, HEIGHT]);
  writeFileSync(new URL("../src/onboarding/starter.webp", import.meta.url), Buffer.from(url.split(",")[1], "base64"));
} finally {
  await browser.close();
}
