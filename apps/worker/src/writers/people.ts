import * as z from "zod/mini";
import { plainName } from "../../../web/src/film/index.ts";
import type { DataOf, EntityOf } from "../../../web/src/protocol/index.ts";
import { askFor } from "../agents/ask.ts";
import { MODELS } from "../agents/models.ts";
import { page, part, readRole } from "../agents/prompts.ts";
import { WRITERS as MODEL_OF } from "../agents/standing.ts";
import { follow, type Going } from "../chain.ts";
import type { JobContext } from "../job.ts";
import { detail, log } from "../log.ts";
import type { Snapshot } from "../snapshot.ts";
import { briefFor, describePerson } from "./brief.ts";
import { WRITERS } from "./cast.ts";
import { joinCast } from "./casting.ts";
import { firstWho } from "./editor.ts";
import type { WrittenScene } from "./script.ts";
import { beatsIn, checkPictures, describeUnseen, knownIn, unknownIn } from "./shots.ts";

/** A finished script: who says and does what, and all of it to read. */
export type Told = { beats: WrittenScene["beats"]; text: readonly string[] };
type Person = EntityOf<"character">;

const VERSIONS = 3;
/** So many of the cast show how people are described here. */
const EXAMPLES = 3;

const answer = z.object({
  people: z.array(z.object({
    name: z.string(), role: z.enum(["main", "minor"]), isReal: z.boolean(), who: z.string(), talks: z.string(),
    versions: z.array(z.object({ look: z.string(), clothes: z.string() })).check(z.minLength(1)),
  })),
});
type Drafted = z.infer<typeof answer>["people"][number];

/**
 * Finds everybody in a finished script whom ALM doesn't know, says who they are and puts them in the film, while the
 * script is cut into scenes. Whoever the director would choose himself waits for his yes as a `mockup`, with three sketches on
 * the way. Everybody else is an extra. They belong to the studio, so that somebody he approves can come back in the next
 * film, and until then only this film's casting leads to them. When nobody can say it, the film goes on without.
 */
export async function draftPeople(ctx: JobContext, now: Snapshot, script: Told, going: Going): Promise<Person[]> {
  try {
    const drafted = await describeAll(ctx, now, script);
    const known = new Set(knownIn(now).map(({ data }) => plainName(data.name)));
    const fresh = drafted.filter(({ name }, index) => plainName(name) !== "" && !known.has(plainName(name)) && drafted.findIndex((one) => plainName(one.name) === plainName(name)) === index)
      // Whoever is in it most comes first, in the casting and with the sketches. He knows the star by then.
      .toSorted((a, b) => rowsWith(script, b.name) - rowsWith(script, a.name));
    if (fresh.length === 0) return [];
    const people = fresh.map((one): Person => ({
      id: ctx.writes.idFor(`person/${plainName(one.name)}`), kind: "character", projectId: null, rev: 1, data: characterOf(one), deleted: false, updatedAt: "", updatedBy: { type: "agent", name: WRITERS },
    }));
    // Before the scenes, so he sees them come to life while he waits.
    await ctx.writes.signedBy(WRITERS).change("people", "Found new people", people.map(({ id, kind, projectId, data }) => ({ op: "create" as const, kind, id, projectId, data: { ...data } })));
    await joinCast(ctx, now, "people-cast", people.map(({ id, data }) => ({ role: data.name, characterId: id })));
    await Promise.all(fresh.map(async ({ role, versions }, index) => {
      const person = people[index];
      if (role !== "main" || !person) return;
      const input = { characterId: person.id, count: VERSIONS, versions: versions.slice(0, VERSIONS).map(({ look, clothes }) => ({ description: look.trim(), wardrobe: clothes.trim() })) };
      // Without sketches he still finds them on their card, and can ask for some there.
      await follow(ctx, going, `mockup/${person.id}`, "mockup", input).catch((error: unknown) => {
        ctx.signal.throwIfAborted();
        log("the sketches didn't start", { name: person.data.name, error: detail(error) });
      });
    }));
    return people;
  } catch (error) {
    ctx.signal.throwIfAborted();
    log("nobody could say who is new", { error: detail(error) });
    return [];
  }
}

/** In how many rows of a script somebody speaks, does something or is spoken of. */
const rowsWith = ({ text }: Told, name: string): number => text.filter((row) => ` ${plainName(row)} `.includes(` ${plainName(name)} `)).length;

/** The script the editor made. */
export function toldIn({ data: { title, premise, lines, parts = [] } }: EntityOf<"pitch">): Told {
  const said = (id: string) => lines.filter((line) => line.part === id).map(({ speaker, text, action }) => `${speaker ? `${speaker}: ` : ""}${text}${action ? ` (${action})` : ""}`);
  return { beats: beatsIn(lines), text: [`“${title}”`, premise, "", ...parts.flatMap(({ id, name, what }) => [`## ${name}`, "", what, "", ...said(id), ""])] };
}

function characterOf({ name, role, isReal, who, talks, versions: [first] }: Drafted): DataOf<"character"> {
  return {
    name: name.trim(), description: first?.look.trim() ?? "", wardrobe: first?.clothes.trim() ?? "", notes: [], mannerisms: "", referenceAssetIds: [],
    likeness: isReal ? "parodyPending" : "fictional", stage: role === "main" ? "mockup" : "extra", role,
    ...(who.trim() && { backstory: who.trim() }), ...(talks.trim() && { speechStyle: talks.trim() }),
  };
}

async function describeAll({ folder, signal }: JobContext, now: Snapshot, { beats, text }: Told): Promise<Drafted[]> {
  const unknown = unknownIn(now, beats);
  const cast = knownIn(now).filter(({ data }) => data.likeness !== "blocked");
  const examples = cast.filter(({ data }) => data.description.trim()).slice(0, EXAMPLES);
  const prompt = page(
    briefFor(now),
    part("Who has a face already", cast.map(({ data }) => `- ${data.name}`)),
    part("How people are described in this studio", examples.map(describePerson)),
    part("Who may not be seen or named", describeUnseen(now)),
    part("Who speaks in the script and has no face yet", unknown.map((name) => `- ${name}`)),
    part("The finished script", text),
  );
  const check = ({ people }: z.infer<typeof answer>): string | undefined => {
    const names = new Set(people.map(({ name }) => plainName(name)));
    const missing = unknown.filter((name) => !names.has(plainName(name)));
    const few = people.filter(({ role, versions }) => role === "main" && versions.length < VERSIONS).map(({ name }) => name);
    const blocked = checkPictures(now, people.map(({ name, versions }) => ({ title: name, action: versions.map(({ look, clothes }) => `${look} ${clothes}`).join(" "), camera: "", who: [] })));
    return [missing.length > 0 && `${missing.join(", ")} missing from \`people\``, few.length > 0 && `${few.join(", ")} is main and needs ${VERSIONS} versions`, blocked].filter(Boolean).join("; ") || undefined;
  };
  const role = page(await readRole("people"), await readRole("kit"));
  const { said } = await firstWho([MODELS.script, MODEL_OF.openai, MODEL_OF.google], (model) => askFor({ model, role, shape: answer, prompt, check }, { folder, signal, minutes: 3 }));
  return said.people;
}
