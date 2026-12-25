import * as z from "zod/mini";
import { AgentError } from "../../agents/types.ts";
import type { Usage } from "../tokens.ts";
import type { MakeAdapter } from "../types.ts";
import { httpLlm, type Piece } from "./http-llm.ts";
import { fitSchema, promptWithSchema } from "./llm-schema.ts";

const MAX_TOKENS = 64_000;
const RULES = {
  keywords: new Set(["type", "enum", "items", "prefixItems", "anyOf", "properties", "additionalProperties", "required", "$ref", "$defs", "title", "description", "format", "minItems", "maxItems", "minimum", "maximum"]),
};

const count = z.nullish(z.number());

const event = z.object({
  usageMetadata: z.nullish(z.object({ promptTokenCount: count, cachedContentTokenCount: count, candidatesTokenCount: count, thoughtsTokenCount: count })),
  error: z.optional(z.unknown()),
  promptFeedback: z.nullish(z.object({ blockReason: z.nullish(z.string()) })),
  candidates: z.nullish(z.array(z.object({
    content: z.nullish(z.object({ parts: z.nullish(z.array(z.object({ text: z.nullish(z.string()), thought: z.nullish(z.boolean()) }))) })),
    finishReason: z.nullish(z.string()),
  }))),
});
const ENDS: ReadonlyMap<string, Piece["end"]> = new Map([
  ["STOP", "done"], ["MAX_TOKENS", "long"],
  ...["SAFETY", "RECITATION", "BLOCKLIST", "PROHIBITED_CONTENT", "SPII"].map((reason) => [reason, "refused"] as const),
]);

/** Each piece has the count so far. The first ones don't have the answer in it yet. */
function countIn(said: z.infer<typeof event>["usageMetadata"]): Usage | undefined {
  if (said?.promptTokenCount == null) return undefined;
  const cached = said.cachedContentTokenCount ?? 0;
  const [spoken, thought] = [said.candidatesTokenCount, said.thoughtsTokenCount];
  return { input: Math.max(0, said.promptTokenCount - cached), cached, ...((spoken != null || thought != null) && { output: (spoken ?? 0) + (thought ?? 0) }) };
}

/** Gemini, through Google's own API with a key of the director's. The subscription is `agy-cli.ts`. */
const make: MakeAdapter = (entry, access) =>
  httpLlm(entry, access, {
    mostOutput: MAX_TOKENS,
    // Google also takes the key in the address, and an address ends up in logs.
    sign: (secret) => ({ "x-goog-api-key": secret }),
    probePath: "/models",
    request({ model, role, prompt, schema, pictures }) {
      // The name is part of the address, so it can't be allowed to lead anywhere else.
      if (!/^[a-z0-9][\w.-]*$/i.test(model.model)) throw new AgentError("broken", `${entry.label} has no model with that name.`);
      const shape = schema && fitSchema(schema, RULES);
      const text = schema && !shape ? promptWithSchema(prompt, schema) : prompt;
      return {
        path: `/models/${model.model}:streamGenerateContent?alt=sse`,
        body: {
          ...(role.trim() && { systemInstruction: { parts: [{ text: role }] } }),
          contents: [{ role: "user", parts: [...pictures.map(({ mime, base64 }) => ({ inlineData: { mimeType: mime, data: base64 } })), { text }] }],
          generationConfig: {
            maxOutputTokens: MAX_TOKENS,
            thinkingConfig: { thinkingLevel: model.effort.toUpperCase() },
            ...(schema && { responseMimeType: "application/json" }),
            ...(shape && { responseJsonSchema: shape }),
          },
        },
      };
    },
    read(said) {
      const { error, promptFeedback, candidates, usageMetadata } = event.parse(said);
      const usage = countIn(usageMetadata);
      if (promptFeedback?.blockReason) return { end: "refused", usage };
      const [first] = candidates ?? [];
      const text = first?.content?.parts?.filter(({ thought }) => !thought).map((part) => part.text ?? "").join("");
      return { error, text, usage, end: first?.finishReason ? (ENDS.get(first.finishReason) ?? "other") : undefined };
    },
  });
export default make;
