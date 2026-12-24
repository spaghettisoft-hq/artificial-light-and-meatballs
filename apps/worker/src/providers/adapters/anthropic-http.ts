import * as z from "zod/mini";
import type { MakeAdapter } from "../types.ts";
import { httpLlm, type Piece } from "./http-llm.ts";
import { fitSchema, promptWithSchema } from "./llm-schema.ts";

const MAX_TOKENS = 64_000;
const FORMATS = new Set<unknown>(["date-time", "time", "date", "duration", "email", "hostname", "uri", "ipv4", "ipv6", "uuid"]);
const RULES = {
  isClosed: true,
  keywords: new Set(["type", "enum", "items", "anyOf", "allOf", "properties", "additionalProperties", "required", "$ref", "$defs", "title", "description", "format", "minItems"]),
  holds: (keyword: string, value: unknown): boolean => (keyword === "format" ? FORMATS.has(value) : keyword === "minItems" ? value === 0 || value === 1 : true),
};

const event = z.object({
  type: z.string(),
  error: z.optional(z.unknown()),
  delta: z.nullish(z.object({ type: z.nullish(z.string()), text: z.optional(z.string()), stop_reason: z.nullish(z.string()) })),
});
const ENDS: ReadonlyMap<string, Piece["end"]> = new Map([["end_turn", "done"], ["stop_sequence", "done"], ["max_tokens", "long"], ["model_context_window_exceeded", "long"], ["refusal", "refused"]]);

/** Claude, through Anthropic's own API with a key of the director's. The subscription is `claude-cli.ts`. */
const make: MakeAdapter = (entry, access) =>
  httpLlm(entry, access, {
    sign: (secret) => ({ "x-api-key": secret, "anthropic-version": "2023-06-01" }),
    probePath: "/models",
    request({ model, role, prompt, schema, pictures }) {
      // Current models turn a forced tool down, so the shape goes in `output_config`.
      const shape = schema && fitSchema(schema, RULES);
      const text = schema && !shape ? promptWithSchema(prompt, schema) : prompt;
      return {
        path: "/messages",
        body: {
          model: model.model,
          max_tokens: MAX_TOKENS,
          stream: true,
          ...(role.trim() && { system: role }),
          messages: [{ role: "user", content: [...pictures.map(({ mime, base64 }) => ({ type: "image", source: { type: "base64", media_type: mime, data: base64 } })), { type: "text", text }] }],
          output_config: { effort: model.effort, ...(shape && { format: { type: "json_schema", schema: shape } }) },
        },
      };
    },
    read(said) {
      const { type, error, delta } = event.parse(said);
      if (type === "error") return { error: error ?? "unknown" };
      if (type === "content_block_delta" && delta?.type === "text_delta") return { text: delta.text };
      if (type === "message_delta" && delta?.stop_reason) return { end: ENDS.get(delta.stop_reason) ?? "other" };
      return {};
    },
  });
export default make;
