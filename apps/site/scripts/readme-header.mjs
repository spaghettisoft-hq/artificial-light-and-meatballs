#!/usr/bin/env node
// Draws the moving header of the repository's README, for a dark and for a light page, into brand/readme.
//
//   node apps/site/scripts/readme-header.mjs
//
// GitHub shows it as a picture, so it has no script and gets nothing from elsewhere: the type and the meat are inside it.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { projectionistRig, VIEW_BOX } from "../../web/src/art/projectionist-rig.ts";

const at = (path) => fileURLToPath(new URL(path, import.meta.url));
const inline = (type, path) => `data:${type};base64,${readFileSync(at(path)).toString("base64")}`;
const HUBOT = inline("font/woff2", "../node_modules/@fontsource-variable/hubot-sans/files/hubot-sans-latin-wght-normal.woff2");
const rig = projectionistRig(inline("image/webp", "../../web/src/art/projectionist-meat.webp"));

const THEMES = {
  dark: { glow: "#0f3a4c", from: "#07111c", to: "#101822", ink: "#eef6fa", soft: "#9ebccd", beam: "#cdeeff", faint: 0.05 },
  light: { glow: "#ffffff", from: "#eef5f9", to: "#dfeaf1", ink: "#0b1622", soft: "#456274", beam: "#6fd3f2", faint: 0.08 },
};

const arm = `<g class="arm"><g stroke-linecap="round"><path d="M-172 62L-236-150" stroke="#0b0e13" stroke-width="30"/><path d="M-172 62L-236-150" stroke="#aeb8c4" stroke-width="21"/><path d="M-179 58L-241-146" stroke="#f6faff" stroke-width="5"/></g><circle cx="-243" cy="-174" r="41" fill="url(#knob)"/><ellipse cx="-257" cy="-190" rx="12" ry="8" fill="#fff" opacity=".85" transform="rotate(-38 -257 -190)"/></g><circle cx="-172" cy="62" r="31" fill="#8d98a4" stroke="#14181f" stroke-width="5"/>`;

const style = `@font-face{font-family:Hubot;font-weight:200 900;src:url(${HUBOT}) format("woff2")}
text{font-family:Hubot,-apple-system,"Segoe UI",sans-serif}
.pj-shutter,.pj-light{opacity:0}
.pj-reel{animation:turn 7s linear infinite}.pj-lid{animation:blink 5.2s linear infinite}.pj-body{animation:bob 5s ease-in-out infinite}
.beam{animation:flicker 3.1s linear infinite}.arm{transform-origin:-172px 62px;animation:pull 7s cubic-bezier(.3,0,.2,1) infinite}
@keyframes turn{to{transform:rotate(360deg)}}
@keyframes blink{0%,95.5%,100%{transform:none}97.5%{transform:translateY(44px)}}
@keyframes bob{50%{transform:translateY(5px)}}
@keyframes flicker{0%,100%{opacity:1}42%{opacity:.9}47%{opacity:.99}71%{opacity:.94}}
@keyframes pull{0%,62%,84%,100%{transform:none}68%,71%{transform:rotate(-52deg)}76%{transform:rotate(7deg)}80%{transform:rotate(-2deg)}}
@media(prefers-reduced-motion:reduce){*{animation:none!important}}`;

const draw = ({ glow, from, to, ink, soft, beam, faint }) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1200 470" role="img" aria-label="AI video shouldn’t be a slot machine. Artificial Light and Meatballs.">
<style>${style}</style>
<defs>
<radialGradient id="glow" cx=".08" cy="0" r=".8"><stop stop-color="${glow}"/><stop offset="1" stop-color="${glow}" stop-opacity="0"/></radialGradient>
<linearGradient id="ground" x2="1" y2="1"><stop stop-color="${from}"/><stop offset="1" stop-color="${to}"/></linearGradient>
<linearGradient id="light"><stop stop-color="${beam}" stop-opacity=".6"/><stop offset="1" stop-color="${beam}" stop-opacity="${faint}"/></linearGradient>
<radialGradient id="knob" cx=".34" cy=".3" r=".8"><stop stop-color="#ff8a74"/><stop offset=".35" stop-color="#e0282e"/><stop offset="1" stop-color="#4a070b"/></radialGradient>
<clipPath id="edge"><rect width="1200" height="470" rx="16"/></clipPath><filter id="soft"><feGaussianBlur stdDeviation="6"/></filter>
</defs>
<g clip-path="url(#edge)">
<rect width="1200" height="470" fill="url(#ground)"/><rect width="1200" height="470" fill="url(#glow)"/>
<g class="beam"><path d="M392 226L1240 40V520L392 312Z" fill="url(#light)" filter="url(#soft)"/></g>
<svg x="84" y="8" width="326" height="460" viewBox="${VIEW_BOX}" overflow="visible">${arm}${rig}</svg>
<g fill="${ink}" font-weight="640" letter-spacing="-3" font-size="74"><text x="468" y="222">AI video shouldn’t</text><text x="468" y="304">be a slot machine</text></g>
<text x="470" y="362" font-size="25" font-weight="540" letter-spacing="-.4" fill="${soft}">Artificial Light and Meatballs</text>
</g></svg>
`;

mkdirSync(at("../../../brand/readme"), { recursive: true });
for (const [name, theme] of Object.entries(THEMES)) writeFileSync(at(`../../../brand/readme/header-${name}.svg`), draw(theme));
