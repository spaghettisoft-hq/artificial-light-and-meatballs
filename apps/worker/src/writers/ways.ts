import { setTimeout as sleep } from "node:timers/promises";
import * as z from "zod/mini";
import type { DataOf, EntityOf } from "../../../web/src/protocol/index.ts";
import { askFor } from "../agents/ask.ts";
import { MODELS } from "../agents/models.ts";
import { page, part, readRole } from "../agents/prompts.ts";
import type { JobContext } from "../job.ts";
import type { Snapshot } from "../snapshot.ts";
import { briefFor, isWholeFilm } from "./brief.ts";
import { isInIt, othersIn, withRows } from "./lines.ts";
import type { WrittenScene } from "./script.ts";
import { checkPictures, describeUnseen } from "./shots.ts";

type Script = EntityOf<"pitch">;
type Line = Script["data"]["lines"][number];
type Part = NonNullable<Script["data"]["parts"]>[number];
type Other = NonNullable<Part["others"]>[number];
/** What we see when a way is up. The writers only wrote its lines. */
const described = z.object({ ways: z.array(z.object({ way: z.string(), action: z.string(), camera: z.string() })) });
export type WayPicture = z.infer<typeof described>["ways"][number];
/** How long the finished scenes wait for it. Without a picture of its own a way looks like the scene does now. */
const GRACE_MS = 5_000;

export const markOfWay = (index: number): string => `W${index + 1}`;

/** Every other way of a script, in order, with its mark. */
export const waysIn = ({ data: { parts = [] } }: Script): { mark: string; part: Part; other: Other }[] =>
  parts.flatMap((part) => (part.others ?? []).map((other) => ({ part, other }))).map((one, index) => ({ mark: markOfWay(index), ...one }));

/**
 * Says what we see in each other way, while the script is cut into scenes. It needs only the script for that, so nobody
 * waits for both one after the other, and everything lands in one change.
 */
export function describeWays({ folder, signal }: Pick<JobContext, "folder" | "signal">, now: Snapshot, script: Script): { after: (scenes: Promise<unknown>) => Promise<WayPicture[]> } {
  const ways = waysIn(script);
  if (ways.length === 0) return { after: async () => [] };
  const late = new AbortController();
  const spoken = ({ speaker, text, action }: Line): string => `${speaker ? `${speaker}: ` : ""}${text}${action ? ` (${action})` : ""}`;
  const parts = [...new Set(ways.map((one) => one.part))].map((one) => [
    `## ${one.name}`, "", "In the script:", ...script.data.lines.filter((line) => line.part === one.id).map(spoken), "",
    ...ways.filter((way) => way.part === one).flatMap(({ mark, other }) => [`${mark}${other.place === "after" ? ", one more scene after it" : ""}: ${other.idea}`, ...other.lines.map((line) => `  ${spoken(line)}`), ""]),
  ].join("\n"));
  const asked = (async () => {
    const role = page(await readRole("ways"), await readRole("camera"), await readRole("kit"));
    const prompt = page(briefFor(now), part("Who may not be seen or named", describeUnseen(now)), part("The other ways", parts));
    const check = ({ ways: all }: z.infer<typeof described>) => checkPictures(now, all.map((way) => ({ ...way, title: "", who: [] })));
    return (await askFor({ model: MODELS.script, role, shape: described, prompt, check }, { folder, signal: AbortSignal.any([signal, late.signal]), minutes: 3 })).ways;
    // It is an extra. Whatever goes wrong with it, the scenes are what he waits for.
  })().catch((): WayPicture[] => []);
  return {
    after: async (scenes) => {
      const isLate = scenes.then(() => sleep(GRACE_MS, [], { ref: false }));
      const pictures = await Promise.race([asked, isLate]);
      late.abort();
      signal.throwIfAborted();
      return pictures;
    },
  };
}

/**
 * The lines of a part that have to stay in one scene, because another way takes the place of all of them at once.
 * In a whole film that is a row of his. A short idea has one row for everything, so there it is the part.
 */
export function together(now: Snapshot, { data: { lines, parts = [] } }: Script): Line[][] {
  return parts.filter(({ others = [] }) => others.some(({ place }) => place === "instead")).flatMap(({ id }) => {
    const own = lines.filter((line) => line.part === id);
    if (!isWholeFilm(now)) return [own];
    const rows = withRows(own);
    return [...new Set(rows.map(({ row }) => row))].map((row) => rows.filter((one) => one.row === row).map(({ line }) => line));
  }).filter((group) => group.length > 1);
}

/** What is said, and nothing about how. The same words are no other way, however somebody blinks at them. */
const said = (lines: readonly Line[]): Line[] => lines.filter(({ text }) => text);
const lettersIn = (lines: readonly Line[]): number => said(lines).reduce((sum, { text }) => sum + text.length, 0);

/**
 * Puts the other ways on the scenes they are for. A way that covers several scenes is cut along the rows they play, so
 * taking it changes one scene and never another. A scene that would say the same has none.
 */
export function withWays(now: Snapshot, script: Script, scenes: readonly WrittenScene[], pictures: readonly WayPicture[], idFor: (step: string) => string): WrittenScene[] {
  const isOther = othersIn(now, script.data.lines);
  const lineOf = new Map(script.data.lines.map((line) => [line.id, line]));
  const linesIn = ({ beats }: WrittenScene): Line[] => beats.flatMap(({ kept }) => lineOf.get(kept?.from?.lineId ?? "") ?? []);
  const own = scenes.map(linesIn);
  const by = (from: string | undefined): string => (from === "owner" || !from ? (from ?? "editor") : (now.get("pitch", from)?.data.writer.vendor ?? "editor"));
  const found = waysIn(script).flatMap(({ mark, part, other }) => {
    const here = own.flatMap((lines, index) => (lines[0]?.part === part.id ? [index] : []));
    const last = here.at(-1);
    if (last === undefined) return [];
    const slices = other.place === "after" ? [{ index: last, lines: other.lines }] : here.map((index, at) => ({ index, lines: slice(other.lines, own[index] ?? [], at === 0, here.length === 1) }));
    const different = other.place === "after" ? slices : slices.filter(({ index, lines }) => lines.length > 0 && !isInIt(said(lines), said(own[index] ?? []), isOther));
    // It was described as one picture, so it is the scene where it has the most to say.
    const main = different.toSorted((a, b) => lettersIn(b.lines) - lettersIn(a.lines))[0];
    const picture = pictures.find(({ way }) => way.trim() === mark);
    return different.map(({ index, lines }) => {
      const seen = index === main?.index && picture?.action.trim() ? { action: picture.action.trim(), camera: picture.camera.trim() } : { action: other.place === "after" ? "" : (scenes[index]?.action ?? ""), camera: "" };
      return {
        index,
        way: {
          id: idFor(`way/${mark}/${index}`), by: by(other.from), what: other.idea, place: other.place, action: seen.action, ...(seen.camera && { camera: seen.camera }),
          lines: lines.map(({ id, speaker, text, action }) => ({ id, text, ...(speaker && { speaker }), ...(action && { action }) })),
        },
      };
    });
  });
  return scenes.map((scene, index) => {
    const ways = found.filter((one) => one.index === index).map(({ way }) => way) satisfies DataOf<"scene">["ways"];
    if (ways.length === 0) return scene;
    const from = new Set((own[index] ?? []).filter(({ text }) => text).map((line) => line.from));
    return { ...scene, ways, way: { id: idFor(`way/up/${index}`), by: from.size === 1 ? by([...from][0]) : "editor", pitchId: script.id } };
  });
}

/** What a way has for the rows of one scene. What belongs to no row goes with the first one. */
function slice(way: readonly Line[], scene: readonly Line[], isFirst: boolean, isOnly: boolean): Line[] {
  if (isOnly) return [...way];
  const rows = new Set(withRows(scene).map(({ row }) => row));
  return withRows(way).filter(({ row }) => (row ? rows.has(row) : isFirst)).map(({ line }) => line);
}
