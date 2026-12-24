#!/usr/bin/env node
// Writes down which Higgsfield models and voices ALM can use. It only reads, and costs nothing.
//
//   node scripts/higgsfield-models.mjs
//
// Run it when Higgsfield adds a model. A model that needs more than a prompt and a first frame is left out.
import { execFile } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { promisify } from "node:util";

const FILE = new URL("../apps/web/src/production/models/catalogue.json", import.meta.url);
const VOICES = new URL("../apps/web/src/cast/paid-voices.json", import.meta.url);
/** The one that speaks a line in a chosen voice. */
const SPEAKER = { id: "text2speech_v2", kept: ["variant", "voice_type", "voice_id"] };
/** What a recipe can set, and what a picture can be used as. */
const KEPT = ["duration", "resolution", "aspect_ratio", "mode", "sound", "generate_audio", "quality", "start_image", "end_image", "image_references", "video_references", "audio_references"];
/** They fix a finished file or fill a form. They don't make a shot. */
const TOOLS = /upscale|topaz|deflicker|background|depth|fps_boost|outpaint|edit|inpaint|studio|autosprite|jutsu|layer|vector|stylist|relight|enhancer|_shots|multiplier|sam_3|styles|hf_mult|cast$/;

const run = promisify(execFile);
const ask = async (...args) => {
  const child = run("higgsfield", [...args, "--json"], { maxBuffer: 1e8 });
  // The CLI waits for a prompt on an input that stays open.
  child.child.stdin.end();
  return JSON.parse((await child).stdout);
};

const all = await ask("model", "list");
const queue = all.filter(({ type, job_type }) => (type === "video" || type === "image") && !TOOLS.test(job_type)).values();
const models = [];
await Promise.all(
  Array.from({ length: 4 }, async () => {
    for (const { job_type: id, display_name: name, type: makes } of queue) {
      const { params } = await ask("model", "get", id);
      if (params.some((param) => param.required && !["prompt", "start_image"].includes(param.name))) continue;
      const accepts = {};
      for (const { name: param, default: usual, enum: options, required } of params) {
        if (!KEPT.includes(param)) continue;
        accepts[param] = { ...(options && { options }), ...(usual !== null && { usual }), ...(required && { required }) };
      }
      models.push({ id, name, makes, accepts });
    }
  }),
);
const { params: spoken, display_name: speaker } = await ask("model", "get", SPEAKER.id);
const accepts = Object.fromEntries(spoken.filter(({ name }) => SPEAKER.kept.includes(name)).map(({ name, enum: options }) => [name, { ...(options && { options }) }]));
models.push({ id: SPEAKER.id, name: speaker, makes: "audio", accepts });
models.sort((a, b) => a.makes.localeCompare(b.makes) || a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
await writeFile(FILE, `[\n${models.map((model) => `  ${JSON.stringify(model)}`).join(",\n")}\n]\n`);

// Voices that somebody made on the account can be of real people, so they never go in the repo.
const { items } = await ask("voices", "list", "--size", "100");
const more = await ask("voices", "list", "--size", "100", "--cursor", "100");
const presets = [...items, ...more.items].filter(({ voice_type }) => voice_type === "preset");
const voices = [...new Map(presets.map(({ id, name }) => [id, { id, name }])).values()].sort((a, b) => a.name.localeCompare(b.name));
await writeFile(VOICES, `[\n${voices.map((voice) => `  ${JSON.stringify(voice)}`).join(",\n")}\n]\n`);
console.log(`${models.length} models, ${voices.length} voices`);
