/** What a provider's own JSON mode understands of JSON Schema. */
export type SchemaRules = {
  keywords: ReadonlySet<string>;
  /** Every object has to list all its fields and allow no others. */
  isClosed?: boolean;
  /** Every field has to be required. */
  isFull?: boolean;
  /** Says no to a value it can't hold, such as `minItems: 2`. */
  holds?: (keyword: string, value: unknown) => boolean;
};

type Json = Readonly<Record<string, unknown>>;
const isJson = (value: unknown): value is Json => typeof value === "object" && value !== null && !Array.isArray(value);

/** Without these a schema means something else, so they can't be turned into words. */
const STRUCTURE = new Set(["type", "enum", "items", "prefixItems", "anyOf", "allOf", "properties", "additionalProperties", "required", "$ref", "$defs"]);
/** Zod writes these next to every whole number. */
const isUsualBound = (value: unknown): boolean => Math.abs(Number(value)) === Number.MAX_SAFE_INTEGER;

/**
 * The same shape in the words a provider knows. A limit it doesn't know, such as `minLength`, moves into the
 * description, where the model still reads it. Undefined means the shape itself can't be said, and then it goes
 * in the prompt. Whoever asked checks the answer against the real schema either way.
 */
export function fitSchema(schema: object, rules: SchemaRules): object | undefined {
  try {
    return fit(schema as Json, rules);
  } catch (error) {
    if (error instanceof NoFit) return undefined;
    throw error;
  }
}

class NoFit extends Error {}

function fit(schema: Json, rules: SchemaRules): Json {
  const fitted: Record<string, unknown> = {};
  const limits: string[] = [];
  const each = (value: unknown): unknown => (isJson(value) ? fit(value, rules) : value);
  for (const [name, given] of Object.entries(schema)) {
    const [keyword, value] = name === "const" ? ["enum", [given]] : [name === "oneOf" ? "anyOf" : name, given];
    if (!rules.keywords.has(keyword) || rules.holds?.(keyword, value) === false) {
      if (STRUCTURE.has(keyword)) throw new NoFit();
      if (!keyword.startsWith("$") && !isUsualBound(value)) limits.push(`${keyword}: ${JSON.stringify(value)}`);
    } else if (keyword === "properties" || keyword === "$defs") {
      fitted[keyword] = Object.fromEntries(Object.entries(value as Json).map(([field, one]) => [field, each(one)]));
    } else if (keyword === "enum" || keyword === "required") fitted[keyword] = value;
    else fitted[keyword] = Array.isArray(value) ? value.map(each) : each(value);
  }
  if (schema.type === "object" || schema.properties) {
    const required = Array.isArray(schema.required) ? schema.required : [];
    if (rules.isClosed && (schema.additionalProperties !== false || !schema.properties)) throw new NoFit();
    if (rules.isFull && Object.keys(schema.properties ?? {}).some((field) => !required.includes(field))) throw new NoFit();
  }
  if (limits.length > 0) fitted.description = [schema.description, `(${limits.join(", ")})`].filter(Boolean).join(" ");
  return fitted;
}

/** For whoever can't be held to a schema. */
export const promptWithSchema = (prompt: string, schema: object): string =>
  `${prompt}\n\nAnswer with one JSON object and nothing else. It has to fit this JSON Schema:\n${JSON.stringify(schema)}`;
