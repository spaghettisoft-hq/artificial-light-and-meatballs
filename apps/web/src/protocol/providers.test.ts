// @vitest-environment node
import { describe, expect, it } from "vitest";
import { inWords, money, priceAt, sumByUnit } from "./credits";
import { canonicalId, PROVIDERS, unitOf, vendorName, writtenName } from "./providers";
import { settings, settingsResponse } from "./settings";

describe("the names in the settings", () => {
  it("mean the subscriptions, and never the APIs that cost money", () => {
    for (const old of ["anthropic", "openai", "google"]) expect(PROVIDERS.get(canonicalId(old))?.billing).toBe("subscription");
    for (const api of ["anthropic-api", "openai-api"]) expect(PROVIDERS.get(canonicalId(api))?.billing).toBe("metered");
    expect(["anthropic", "openai", "google"].map(vendorName)).toEqual(["Claude", "GPT", "Gemini"]);
    expect(["openai-api", "xai", "from-tomorrow"].map(vendorName)).toEqual(["OpenAI API", "Grok", "from-tomorrow"]);
  });

  it("go there and back without a loss, and no two share one", () => {
    const ids = [...PROVIDERS.keys()];
    expect(ids.map(writtenName).map(canonicalId)).toEqual(ids);
    expect(new Set(ids.map(writtenName)).size).toBe(ids.length);
    for (const api of ["anthropic-api", "openai-api"]) expect(PROVIDERS.has(api)).toBe(false);
  });

  it("shows pictures of a private film to a model on this computer", () => {
    const local = [...PROVIDERS.values()].filter(({ isLocal }) => isLocal);
    expect(local.map(({ id }) => id)).toEqual(["ollama", "lmstudio"]);
    for (const { capabilities } of local) expect(capabilities).toContain("images");
  });

  it("may be somebody that only a newer release has", () => {
    const usage = { windows: [], drawUntil: 80 };
    const read = settingsResponse.parse({ settings: { writers: ["from-tomorrow"], editor: "xai" }, models: [{ vendor: "from-tomorrow", model: "m", state: "ready" }], chatgpt: null, allowances: { claude: usage } });
    expect(read.settings).toMatchObject({ writers: ["from-tomorrow"], editor: "xai" });
    expect(read.models).toHaveLength(1);
    expect(read.allowances).toEqual({ claude: usage });
    // An API from before allowances has none.
    expect(settingsResponse.parse({ settings: {}, models: [], chatgpt: null }).allowances).toEqual({});
    expect(settings.parse({})).toMatchObject({ writers: ["anthropic", "openai", "google"], editor: "anthropic", roughVoices: "own" });
  });
});

describe("money", () => {
  it("says what it is in", () => {
    expect([0, 50, 100, 123, 4200].map((amount) => priceAt("fal", amount))).toEqual(["$0.00", "$0.50", "$1.00", "$1.23", "$42.00"]);
    expect([0, 50, 100, 123, 4200].map((amount) => priceAt("higgsfield", amount))).toEqual(["0 credits", "0.5 credits", "1 credit", "1.23 credits", "42 credits"]);
    expect(money("none", 100)).toBe("1");
    expect(unitOf("fake")).toBe("credits");
  });

  it("never adds dollars to credits", () => {
    const sums = sumByUnit([{ provider: "higgsfield", hundredths: 300 }, { provider: "fal", hundredths: 123 }, { provider: "elevenlabs", hundredths: 200 }, { provider: "openai", hundredths: 7 }]);
    expect([...sums]).toEqual([["credits", 500], ["usd", 130]]);
    expect(inWords(sums)).toBe("5 credits and $1.30");
  });
});
