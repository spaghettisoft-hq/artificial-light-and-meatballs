import * as z from "zod/mini";
import type { DataOf } from "../../../web/src/protocol/index.ts";
import { askFor } from "../agents/ask.ts";
import { MODELS } from "../agents/models.ts";
import type { JobContext } from "../job.ts";
import { detail, log } from "../log.ts";
import { type Along, drawOnly, keep } from "./draw-person.ts";
import { type Drawer, madeBy } from "./drawer.ts";
import type { Person } from "./person.ts";
import { LATER } from "./turns.ts";

type Recipe = NonNullable<DataOf<"character">["recipes"]>[number];

/** Far apart in light, distance and what the body does, so that what holds in both holds nearly anywhere. */
const TRIES = [
  { name: "close, at night", prompt: "A medium close-up in a small kitchen at night. The only light is one warm lamp, low and from the side. The person sits at the table in three-quarter view, leans in and is in the middle of saying something they mean." },
  { name: "wide, in daylight", prompt: "A full shot in a windy street on a bright overcast day, with shops and parked cars out of focus behind. The person walks toward us, mid-step, and looks past the camera at somebody we don't see." },
] as const;

const verdict = z.object({ isSame: z.boolean(), off: z.string() });
const JUDGE = "You hold pictures of one character side by side. The first is how they are meant to look. The second is from a film. Say whether everybody who knows the first would take the second for the same person: the shape of the face, hairline, brows, eyes, nose, mouth, chin, skin, hair and beard, marks, age, build, and the clothes. Another pose, expression, distance or light is meant to be there and is no difference. `off` names in one short sentence what has drifted, as what should be there, such as “The scar goes through the left eyebrow”. It is empty when nothing has.";

const showsThem = (name: string) => (picture: number): string =>
  `Picture ${picture} is ${name}. It says who they are: the same face, hair, build and clothes. Take nothing else from it: not the pose, the background or the light.`;

/**
 * Tries out how to get somebody right: in two scenes that have little in common, from the front alone and the
 * words, as in every scene later. What a try gets wrong is put into the words, and it is tried once more.
 */
export async function findTheWay(ctx: JobContext, { person, front, exactly, wears, drawer }: { person: Person; front: string; exactly: string; wears: string; drawer: Drawer }): Promise<Omit<Recipe, "id">> {
  const name = person.data.name || "this person";
  const base = `${name}: ${exactly.trim()}${wears.trim() ? ` Wears: ${wears.trim()}` : ""}`;
  const along: Along[] = [{ assetId: front, words: showsThem(name), isNeeded: true }];
  const tried = await Promise.all(TRIES.map(async (scene) => {
    let words = base;
    for (let attempt = 1; ; attempt++) {
      const drawn = await drawOnly(ctx, { prompt: `${scene.prompt}\n\nThe only person in it is ${words}\n\nIt is the same kind of picture as the one that comes with this, made in the same way from the same materials.`, along, aspect: "16:9, lying", rank: LATER, ...drawer });
      const { isSame, off } = await judge(ctx, front, drawn.made.path);
      if (isSame !== false || !off.trim() || attempt === 2) return { scene, words, isSame, drawn };
      words = `${words} ${off.trim()}`;
    }
  }));
  const best = Math.max(0, tried.findIndex(({ isSame }) => isSame));
  const learned = [...new Set(tried.flatMap(({ words }) => words.slice(base.length).trim() || []))].join(" ");
  const proofs = await Promise.all(tried.map(({ drawn, scene }) => keep(ctx, person, `${name}, ${scene.name}`, drawn)));
  return {
    ...madeBy(tried[best]?.drawn.by ?? drawer.by), words: [base, learned].filter(Boolean).join(" "),
    params: { holds: tried.filter(({ isSame }) => isSame).length, of: tried.length },
    referenceAssetIds: [front],
    ...(proofs[best] && { proofAssetId: proofs[best] }),
  };
}

async function judge(ctx: JobContext, frontId: string, path: string): Promise<{ isSame: boolean | undefined; off: string }> {
  const front = await ctx.library.find("asset", frontId, null, ctx.signal);
  if (!front) return { isSame: undefined, off: "" };
  const { derived, sha256, mime } = front.data;
  const known = await ctx.files.download(derived.proxy ?? sha256, derived.proxy ? "image/webp" : mime, ctx.signal);
  try {
    return await askFor({ model: MODELS.sameness, role: JUDGE, prompt: "Is it the same person?", images: [known, path], shape: verdict }, { folder: ctx.folder, signal: ctx.signal, minutes: 3 });
  } catch (error) {
    ctx.signal.throwIfAborted();
    // Without a judge the picture still shows him what came of it.
    log("nobody could say whether it is them", { error: detail(error) });
    return { isSame: undefined, off: "" };
  }
}
