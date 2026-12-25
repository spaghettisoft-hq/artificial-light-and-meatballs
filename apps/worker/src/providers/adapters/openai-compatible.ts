import * as z from "zod/mini";
import type { Usage } from "../tokens.ts";
import type { MakeAdapter } from "../types.ts";
import { httpLlm, type Piece } from "./http-llm.ts";
import { fitSchema, promptWithSchema } from "./llm-schema.ts";

/** What an entry's `http.dialect` can say. A provider that speaks this way needs no code of its own. */
const dialectOf = z.strictObject({
  /** What the longest answer is called. */
  maxTokensField: z._default(z.enum(["max_tokens", "max_completion_tokens"]), "max_tokens"),
  maxTokens: z._default(z.int().check(z.positive()), 32_000),
  /** `json_object` is for somebody who can't be held to a schema and gets it in the prompt. */
  json: z._default(z.enum(["json_schema", "json_object"]), "json_schema"),
  /** Where the effort goes. Without it the model chooses, because many turn down a field they don't know. */
  effortField: z.optional(z.literal("reasoning_effort")),
  /** Something free that needs the key, when anybody can read the list of models. */
  probePath: z._default(z.string().check(z.regex(/^(\/[a-z0-9][a-z0-9_-]*)+$/)), "/models"),
  /** `usage.cost` is what it cost, in dollars. */
  saysCost: z._default(z.boolean(), false),
  /** Sent along with every question. */
  body: z._default(z.record(z.string(), z.unknown()), {}),
});

const STRICT = {
  isClosed: true,
  isFull: true,
  keywords: new Set([
    "type", "enum", "items", "anyOf", "properties", "additionalProperties", "required", "$ref", "$defs", "title", "description",
    "minLength", "maxLength", "pattern", "minimum", "maximum", "exclusiveMinimum", "exclusiveMaximum", "multipleOf", "minItems", "maxItems",
  ]),
};

const words = z.optional(z.nullable(z.object({ content: z.nullish(z.string()), refusal: z.nullish(z.string()) })));
/** A piece of an answer has a `delta`, and an answer that comes at once has a `message`. */
const tokens = z.nullish(z.number());
/** A piece without choices comes last and says what it used. Some also say what that cost, in dollars. */
const used = z.nullish(z.object({
  prompt_tokens: tokens, completion_tokens: tokens, total_tokens: tokens, cost: tokens,
  prompt_tokens_details: z.nullish(z.object({ cached_tokens: tokens, cache_write_tokens: tokens })),
}));
const event = z.object({ error: z.optional(z.unknown()), usage: used, choices: z.nullish(z.array(z.object({ delta: words, message: words, finish_reason: z.nullish(z.string()) }))) });
const ENDS: ReadonlyMap<string, Piece["end"]> = new Map([["stop", "done"], ["length", "long"], ["content_filter", "refused"]]);

/** Everybody who speaks OpenAI's chat completions, in the cloud or on this machine. */
const make: MakeAdapter = (entry, access) => {
  const dialect = dialectOf.parse(entry.http?.dialect ?? {});

  function format(schema: object): object {
    if (dialect.json === "json_object") return { type: "json_object" };
    const strict = fitSchema(schema, STRICT);
    // A schema that strict mode would turn down is sent as it is, and is then a wish.
    const isStrict = strict !== undefined && "type" in strict && strict.type === "object";
    return { type: "json_schema", json_schema: { name: "answer", strict: isStrict, schema: isStrict ? strict : schema } };
  }

  function countIn(said: z.infer<typeof used>): Usage | undefined {
    if (!said) return undefined;
    const { prompt_tokens: asked, completion_tokens: written, total_tokens: total, prompt_tokens_details: details } = said;
    // What it cost is enough, also when it cost nothing.
    const cost = dialect.saysCost && said.cost != null && said.cost >= 0 ? { cost: said.cost } : undefined;
    if (asked == null || written == null) return cost;
    const [cached, kept] = [details?.cached_tokens ?? 0, details?.cache_write_tokens ?? 0];
    return {
      input: Math.max(0, asked - cached - kept), cached, written: kept,
      // xAI leaves what a model only thought out of `completion_tokens`, and has it in the total.
      output: Math.max(written, (total ?? 0) - asked),
      ...cost,
    };
  }

  return httpLlm(entry, access, {
    mostOutput: dialect.maxTokens,
    sign: (secret) => ({ authorization: `Bearer ${secret}` }),
    probePath: dialect.probePath,
    request({ model, role, prompt, schema, pictures }) {
      const text = schema && dialect.json === "json_object" ? promptWithSchema(prompt, schema) : prompt;
      const seen = pictures.map(({ mime, base64 }) => ({ type: "image_url", image_url: { url: `data:${mime};base64,${base64}` } }));
      return {
        path: "/chat/completions",
        body: {
          ...dialect.body,
          model: model.model,
          stream: true,
          messages: [...(role.trim() ? [{ role: "system", content: role }] : []), { role: "user", content: seen.length > 0 ? [...seen, { type: "text", text }] : text }],
          ...(schema && { response_format: format(schema) }),
          ...(dialect.effortField && { [dialect.effortField]: model.effort }),
          // What costs nothing may talk as long as it likes.
          ...(entry.billing.kind === "metered" && { [dialect.maxTokensField]: dialect.maxTokens, stream_options: { include_usage: true } }),
        },
      };
    },
    read(said) {
      const { error, choices, usage: count } = event.parse(said);
      const usage = countIn(count);
      const [first] = choices ?? [];
      const spoken = first?.delta ?? first?.message;
      if (spoken?.refusal) return { end: "refused", usage };
      return { error, usage, text: spoken?.content ?? undefined, end: first?.finish_reason ? (ENDS.get(first.finish_reason) ?? "other") : undefined };
    },
  });
};
export default make;
