import type { JobType } from "../job.ts";
import { audio } from "./audio.ts";
import { crew } from "./crew.ts";
import { derive } from "./derive.ts";
import { develop } from "./develop.ts";
import { draw } from "./draw.ts";
import { exportCut } from "./export.ts";
import { generate } from "./generate.ts";
import { icon } from "./icon.ts";
import { inspect } from "./inspect.ts";
import { kit } from "./kit.ts";
import { mockup } from "./mockup.ts";
import { notes } from "./notes.ts";
import { panel } from "./panel.ts";
import { pitch } from "./pitch.ts";
import { place } from "./place.ts";
import { postfx } from "./postfx.ts";
import { previs } from "./previs.ts";
import { produce } from "./produce.ts";
import { proof } from "./proof.ts";
import { quote } from "./quote.ts";
import { render } from "./render.ts";
import { transcribe } from "./transcribe.ts";
import { voice } from "./voice.ts";
import { write } from "./write.ts";

/** Everything this worker can do. To add a job type, write its file and list it here. */
export const jobs: readonly JobType[] = [derive, voice, render, exportCut, pitch, write, crew, notes, panel, quote, produce, draw, place, kit, mockup, develop, proof, generate, transcribe, icon, previs, postfx, inspect, audio];
