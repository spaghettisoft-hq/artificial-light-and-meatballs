import * as z from "zod/mini";
import { about, offer, spliceyContext } from "../../../web/src/protocol/splicey.ts";
import { askWords } from "../agents/ask.ts";
import { Overtaken } from "../agents/open-claude.ts";
import { MODELS } from "../agents/models.ts";
import { page, part, readRole } from "../agents/prompts.ts";
import { AgentError } from "../agents/types.ts";
import { writeAlternates } from "../crew/alternates.ts";
import { Desk } from "../crew/desk.ts";
import { scriptWithIds } from "../crew/script.ts";
import { tuneScene } from "../crew/tune.ts";
import { CREW, doing, twoSentences } from "../crew/words.ts";
import { defineJob, type JobContext, JobError } from "../job.ts";
import { writeMemes } from "../memes/options.ts";
import { talk as talkMemes } from "../memes/talk.ts";
import { Snapshot } from "../snapshot.ts";
import { describeBrand, describePerson, secondsOf } from "../writers/brief.ts";

const TOOLS = new Set([
  "read_project", "read_scene", "find", "edit_script", "add_alternates", "list_notes", "update_note", "add_note", "list_characters", "add_character_note",
  "propose_shot", "list_takes", "start_job", "job_status", "request_spending", "list_cuts", "make_cut_version", "history", "undo",
]);

/** How much of the conversation it remembers. */
const TURNS = 6;

const screen = z.looseObject({
  /**
   * Skips the conversation. `alternates` offers other ways to say `beatId`, `memes` writes three options for
   * `assetId`, and `scene` changes `sceneId` and nothing else, and draws it again. `card` is what he says
   * while he goes through his scenes. It changes nothing: the answer is in `reply`, and the page writes it.
   * `splicey` is a turn with Splicey, over the whole studio. See "Splicey" in docs/protocol.md.
   */
  ask: z.optional(z.enum(["alternates", "memes", "scene", "card", "splicey"])),
  /** For `card`: he comes in, says something, or leaves. */
  step: z.optional(z.enum(["open", "say", "close"])),
  /** For `card`: what he is saying, by its id. Asked again with more words, the first answer is dropped. */
  about: z.optional(z.string()),
  /** The picture or clip to be funny about. Without one, the writers look through the library. */
  assetId: z.optional(z.string()),
  cutId: z.optional(z.string()),
  room: z.optional(z.string()),
  sceneId: z.optional(z.string()),
  beatId: z.optional(z.string()),
  frame: z.optional(z.number()),
  selectedIds: z.optional(z.array(z.string())),
});

const result = z.object({
  reply: z.string(),
  offers: z.optional(z.array(offer)),
  about: z.optional(z.array(about)),
  isCutShort: z.optional(z.boolean()),
  /** Oldest first, so undoing goes from the end. */
  changeIds: z.array(z.string()),
  places: z.array(z.object({ label: z.string(), sceneId: z.optional(z.string()), href: z.optional(z.string()) })),
});

/** One request in plain English. It works through ALM's own tools, so every edit is live, signed and undoable. */
export const crew = defineJob({
  type: "crew",
  // A quick ask shouldn't wait behind a long one, and he may be talking while his notes from the wall are at work.
  slots: 5,
  input: z.object({ prompt: z.string(), context: z._default(screen, {}) }),
  result,
  async run(ctx, { prompt, context }) {
    if (context.ask === "scene") return said(tuneScene(ctx, context.sceneId ?? "", prompt));
    if (context.ask === "splicey") {
      const turn = spliceyContext.parse(context);
      if (turn.step === "say") return { ...(await said(ctx.splicey.say(ctx, prompt, turn))), places: [] };
      await said(ctx.splicey.wake(ctx));
      return { reply: "", offers: [], about: [], changeIds: [], places: [] };
    }
    if (context.ask === "card") return { reply: await said(listen(ctx, prompt, context)), changeIds: [], places: [] };
    const now = await Snapshot.read(ctx.http, ctx.projectId, ctx.signal);
    if (context.ask === "alternates") {
      return { reply: await said(writeAlternates(ctx, now, context.beatId ?? "", prompt)), changeIds: [], places: [] };
    }
    if (context.ask === "memes") {
      return { reply: await said(writeMemes(ctx, now, { assetId: context.assetId, wish: prompt })), changeIds: [], places: [] };
    }
    if (now.project.data.type === "meme") return said(talkMemes(ctx, now, { prompt, cutId: context.cutId }));
    // A tool call makes new ids every time, so doing it all again could do it twice.
    if (now.isSecondTry(ctx.jobId)) throw new JobError("The crew was cut off partway, so some of this may be done already. Look at the film, then ask again.");
    const earlier = turns(now, ctx.jobId);
    let calls = 0;
    await using desk = await Desk.open({
      job: ctx, signature: CREW, projectId: now.project.id, tools: TOOLS, knows: (id) => now.has(id),
      onCall: ({ name }) => ctx.progress(Math.min(0.9, ++calls * 0.15), doing(name)),
    });
    const ask = { model: MODELS.crew, role: page(await readRole("crew"), await readRole("kit")), prompt: page(describe(now), describeScreen(now, context), talk(earlier), part("The director says", prompt)), tools: desk.url };
    const reply = await said(
      askWords(ask, { folder: ctx.folder, signal: ctx.signal, minutes: 5, mayRetry: () => !desk.mayHaveActed }).catch((error: unknown) => {
        // What it did before it stopped is real, and he has to be able to take it back.
        if (error instanceof AgentError && desk.edits.length > 0) return `${error.message} What it changed before that is here.`;
        if (error instanceof AgentError && desk.mayHaveActed) return `${error.message} It had already started something, so look before you ask again.`;
        throw error;
      }),
    );
    return { reply: twoSentences(reply), changeIds: desk.edits.map(({ changeId }) => changeId), places: desk.edits.map(({ label, sceneId }) => ({ label, ...(sceneId && { sceneId }) })) };
  },
});

/** One sentence of his, for whoever listens to this film. It reads no film, because the page sends the scene as it is on his screen. */
async function listen({ library, projectId, signal, stacks }: JobContext, prompt: string, { step = "say", about = "" }: z.infer<typeof screen>): Promise<string> {
  const project = projectId === null ? undefined : await library.find("project", projectId, null, signal);
  if (!project || projectId === null) throw new JobError("Open a project first.");
  if (step === "close") await stacks.close(projectId);
  if (step === "open") await stacks.open(projectId, signal);
  if (step !== "say") return "";
  return stacks.say(projectId, about, prompt, signal).catch((error: unknown) => {
    throw error instanceof Overtaken ? new JobError(error.message, { cause: error }) : error;
  });
}

async function said<T>(answer: Promise<T>): Promise<T> {
  try {
    return await answer;
  } catch (error) {
    throw error instanceof AgentError ? new JobError(error.message, { cause: error }) : error;
  }
}

function describe(now: Snapshot): string {
  const { title, idea, fps, stage } = now.project.data;
  const seconds = secondsOf(now);
  return page(
    part("The film", [`“${title}” project=${now.project.id}, ${stage}, ${fps} frames a second, ${seconds ? `meant to run about ${seconds} seconds` : "with no set length"}. Right now it runs ${Math.round(now.film.frames / fps)}.`, idea ? `The idea: ${idea}` : ""]),
    part("The brand", describeBrand(now)),
    part("The cast", now.cast.map(describePerson)),
    part("The script", scriptWithIds(now)),
  );
}

function describeScreen(now: Snapshot, { room, sceneId, beatId, frame, selectedIds = [] }: z.infer<typeof screen>): string {
  const scene = now.get("scene", sceneId ?? now.get("beat", beatId)?.data.sceneId);
  const beat = now.get("beat", beatId);
  const number = (id: string): number => now.scenes.findIndex((one) => one.id === id) + 1;
  return part("What is on their screen", [
    room ? `They are in the ${room} room.` : "",
    scene ? `They are looking at scene ${number(scene.id)}, “${scene.data.title}”. scene=${scene.id}` : "No scene is open, so they may mean the whole film.",
    beat ? `The cursor is on the line “${beat.data.line}”. beat=${beat.id}` : "",
    frame === undefined ? "" : `The film is stopped at frame ${frame}.`,
    ...selectedIds.map((id) => (now.get("scene", id) ? `Selected: scene ${number(id)}. scene=${id}` : "")),
  ].filter(Boolean));
}

type Turn = { prompt: string; reply: string };

/** What they said to each other before, oldest first. */
function turns(now: Snapshot, jobId: string): Turn[] {
  const said = now.list("job").sort((a, b) => a.id.localeCompare(b.id)).flatMap(({ id, data }) => {
    if (data.type !== "crew" || id === jobId || screen.safeParse(data.input.context).data?.ask) return [];
    const { success, data: answer } = result.safeParse(data.result);
    return success ? [{ prompt: String(data.input.prompt), reply: answer.reply }] : [];
  });
  return said.slice(-TURNS);
}

const talk = (earlier: readonly Turn[]): string =>
  part("Earlier in this conversation", earlier.map(({ prompt, reply }) => `Director: ${prompt}\nYou: ${reply}`));
