import { describe, expect, expectTypeOf, it } from "vitest";
import * as z from "zod/mini";
import good from "../../../../fixtures/engine/good.json" with { type: "json" };
import refused from "../../../../fixtures/engine/refused.json" with { type: "json" };
import { audioModelManifest, audioResult, type AudioResult, type EngineInputs, type EngineJob, engineInputs, inspectResult, type InspectResult, type JobInputs, type JobResults, postFxResult, type PostFxResult, type PrevisSpec, voiceDirection } from "./index";

type Changed = { what: string; at: string; value: unknown };

/** One of the good ones with one thing changed. */
function changed(from: unknown, { at, value }: Changed): unknown {
  const made: unknown = structuredClone(from);
  const path = at.split("/").slice(1);
  const name = path.pop() ?? "";
  const thing = path.reduce((inside, part) => (inside as Record<string, unknown>)[part], made) as Record<string, unknown>;
  if (value === null) delete thing[name];
  else thing[name] = value;
  return made;
}

describe("what the ALM Engine is asked for", () => {
  it.each(good.jobs)("is $what, here and on the server", ({ type, input }) => {
    expect(engineInputs[type as EngineJob].parse(input)).toEqual(input);
  });

  it.each(refused.jobs)("is never $what, here or on the server", (one) => {
    const from = good.jobs.find(({ what }) => what === one.of);
    if (!from) throw new Error(`There is no ${one.of}.`);
    const { type } = from;
    expect(engineInputs[type as EngineJob].safeParse(changed(from.input, one)).success).toBe(false);
  });

  it("is what its jobs take", () => {
    expectTypeOf<Pick<JobInputs, EngineJob>>().toEqualTypeOf<EngineInputs>();
    expectTypeOf<JobInputs["previs"]["spec"]>().toEqualTypeOf<PrevisSpec>();
  });
});

describe("what an inspect job answers", () => {
  it.each(good.inspected)("can be that $what, here and on the server", ({ result }) => {
    expect(inspectResult.parse(result)).toEqual(result);
    expectTypeOf<JobResults["inspect"]>().toEqualTypeOf<InspectResult>();
  });

  it.each(refused.inspected)("never has $what", (one) => {
    expect(inspectResult.safeParse(changed(good.inspected.find(({ what }) => what === one.of)?.result, one)).success).toBe(false);
  });
});

describe("what a postfx job answers", () => {
  it.each(good.fixed)("can be that $what, here and on the server", ({ result }) => {
    expect(postFxResult.parse(result)).toEqual(result);
    expectTypeOf<JobResults["postfx"]>().toEqualTypeOf<PostFxResult>();
  });

  it.each(refused.fixed)("never has $what", (one) => {
    expect(postFxResult.safeParse(changed(good.fixed.find(({ what }) => what === one.of)?.result, one)).success).toBe(false);
  });
});

describe("how a line should sound", () => {
  const direction = z.strictObject(voiceDirection);
  it.each(good.directed)("can be $what, here and on the server", ({ input }) => {
    expect(direction.parse(input)).toEqual(input);
  });

  it.each(refused.directed)("is never $what, here or on the server", ({ input }) => {
    expect(direction.safeParse(input).success).toBe(false);
  });
});

describe("what an audio job answers", () => {
  it.each(good.sounded)("can be that $what, here and on the server", ({ result }) => {
    expect(audioResult.parse(result)).toEqual(result);
    expectTypeOf<JobResults["audio"]>().toEqualTypeOf<AudioResult>();
  });

  it.each(refused.sounded)("never has $what", (one) => {
    expect(audioResult.safeParse(changed(good.sounded.find(({ what }) => what === one.of)?.result, one)).success).toBe(false);
  });
});

describe("somebody's voice", () => {
  it("is never copied without a yes, in any job that has one", () => {
    const { input } = good.jobs.find(({ what }) => what === "a sound with everything set") ?? {};
    for (const no of [null, false]) expect(engineInputs.audio.safeParse(changed(input, { what: "", at: "/consentVerified", value: no })).success).toBe(false);
  });
});

describe("a local audio model", () => {
  it("says what its code, its weights and its sounds are under", () => {
    for (const model of good.audioModels) expect(audioModelManifest.parse(model)).toEqual(model);
  });

  it.each(refused.audioModels)("is never $what", (one) => {
    expect(audioModelManifest.safeParse(changed(good.audioModels.find(({ id }) => id === one.of), one)).success).toBe(false);
  });
});
