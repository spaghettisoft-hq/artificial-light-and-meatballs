/**
 * Looks through a shader that somebody brought along, before anything runs it: here in the page while it is written,
 * and once more on the worker's side, in `engines/postfx/wgsl.ts`. A shader can read its picture and its numbers and
 * nothing else, and it always comes to an end. What a compiler says about it comes after that.
 */

/** What a shader may ask for, by these names. Leaving one out is fine. */
export const SHADER_GETS = [
  { name: "source", declares: "@group(0) @binding(0) var source: texture_2d<f32>;" },
  { name: "samp", declares: "@group(0) @binding(1) var samp: sampler;" },
  { name: "fx", declares: "@group(0) @binding(2) var<uniform> fx: Fx;" },
] as const;
/** What is in `fx` for every shader, beside the numbers that the director sets. */
export const FX_FIELDS: Readonly<Record<string, string>> = { time: "f32", frame: "f32", progress: "f32", size: "vec2f" };

/** The most that one pixel costs: loops, pictures read and functions called, multiplied through. */
const MOST_STEPS = 4096;
/** The most values that a list in a shader has. */
const MOST_VALUES = 1024;

export type ShaderProblem = { line: number; message: string };
type Token = { text: string; line: number };

const TOKEN = /[A-Za-z_][A-Za-z0-9_]*|0[xX][0-9a-fA-F]+[iu]?|(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?[iufh]?|<<=|>>=|\+\+|--|->|&&|\|\||[-+*/%&|^<>=!]=|<<|>>|\S/g;
const SETS = new Set(["=", "+=", "-=", "*=", "/=", "%=", "&=", "|=", "^=", "<<=", ">>=", "++", "--"]);
/** What makes a shader slower than anybody can tell, or lets it out of its one picture. */
const NEVER: Readonly<Record<string, string>> = {
  enable: "A shader can't turn on extensions.",
  requires: "A shader can't ask for extensions.",
  diagnostic: "A shader can't turn off warnings.",
  override: "Give a shader its numbers in `fx`, and not with `override`.",
  import: "A shader can't import anything.",
  loop: "Use `for` with a fixed number of steps. ALM can't tell when a `loop` ends.",
  while: "Use `for` with a fixed number of steps. ALM can't tell when a `while` ends.",
  workgroup: "A shader has no memory of its own that it shares.",
  storage: "A shader can only read its picture and its numbers.",
  atomic: "A shader can only read its picture and its numbers.",
  texture_external: "A shader reads its picture as `texture_2d<f32>`.",
  compute: "A shader is one `@fragment` function. `@compute` isn't run.",
  vertex: "A shader is one `@fragment` function. `@vertex` isn't run.",
};

/** Comments go, and lines stay where they are. WGSL has comments in comments. */
function withoutComments(source: string): string {
  let out = "";
  for (let at = 0, depth = 0; at < source.length; ) {
    const two = source.slice(at, at + 2);
    if (two === "/*") {
      depth++;
      at += 2;
    } else if (depth > 0 && two === "*/") {
      depth--;
      at += 2;
      out += " ";
    } else if (depth > 0) out += source[at++] === "\n" ? "\n" : "";
    else if (two === "//") {
      const end = source.indexOf("\n", at);
      at = end === -1 ? source.length : end;
    } else out += source[at++];
  }
  return out;
}

const tokensOf = (source: string): Token[] => withoutComments(source).split("\n").flatMap((words, index) => (words.match(TOKEN) ?? []).map((text) => ({ text, line: index + 1 })));

/** Everything that is wrong with it, in the order of its lines. `uniforms` are the numbers it is given. */
export function checkWgsl(source: string, uniforms: Readonly<Record<string, number>> = {}): ShaderProblem[] {
  const tokens = tokensOf(source);
  const problems: ShaderProblem[] = [];
  const say = (line: number, message: string): void => {
    if (!problems.some((one) => one.line === line && one.message === message)) problems.push({ line, message });
  };
  const at = (index: number): string => tokens[index]?.text ?? "";
  const lineOf = (index: number): number => tokens[Math.min(index, tokens.length - 1)]?.line ?? 1;

  for (const [index, { text, line }] of tokens.entries()) {
    const why = Object.hasOwn(NEVER, text) ? NEVER[text] : undefined;
    if (why) say(line, why);
    if (text.startsWith("texture_storage")) say(line, "A shader can only read its picture and its numbers.");
    if (text === "array" && at(index + 1) === "<") {
      const size = sizeOfArray(tokens, index + 1);
      const count = size === undefined ? undefined : numberIn(size, tokens);
      if (count === undefined || count > MOST_VALUES) say(line, `A list has a fixed number of values, up to ${MOST_VALUES}.`);
    }
  }

  const entries = tokens.filter(({ text }, index) => text === "fragment" && at(index - 1) === "@").length;
  if (entries !== 1) say(1, "A shader needs one `@fragment` function that returns the color of a pixel.");
  checkBindings(tokens, uniforms, say);
  const steps = new Steps(tokens, say).most();
  if (steps > MOST_STEPS) say(1, `This does ${steps.toLocaleString("en-US")} steps for each pixel, and ${MOST_STEPS.toLocaleString("en-US")} is the most. Use fewer or shorter loops.`);
  return problems.sort((one, other) => one.line - other.line);

  function numberIn(text: string, all: readonly Token[]): number | undefined {
    return wholeNumber(text) ?? constantsIn(all).get(text);
  }

  function sizeOfArray(all: readonly Token[], open: number): string | undefined {
    let depth = 0;
    for (let index = open; index < all.length; index++) {
      const { text } = all[index] ?? { text: "" };
      if (text === "<") depth++;
      else if (text === ">") depth--;
      else if (text === ">>") depth -= 2;
      else if (text === "," && depth === 1) {
        const end = at(index + 2);
        return end === ">" || end === ">>" || (end === "," && at(index + 3) === ">") ? at(index + 1) : undefined;
      } else if (text === ";" || text === "{") return undefined;
      if (depth <= 0) return undefined;
    }
    return undefined;
  }

  function checkBindings(all: readonly Token[], given: Readonly<Record<string, number>>, tell: typeof say): void {
    const allowed: readonly string[] = SHADER_GETS.map(({ name }) => name);
    const seen = new Set<string>();
    let depth = 0;
    let struct: { name: string; line: number } | undefined;
    for (let index = 0; index < all.length; index++) {
      const text = at(index);
      if (text === "{") depth++;
      if (text === "}") depth--;
      if (depth > 0 || text !== "var") continue;
      const isUniform = at(index + 1) === "<" && at(index + 2) === "uniform";
      const isPrivate = at(index + 1) === "<" && at(index + 2) === "private";
      const name = at(at(index + 1) === "<" ? index + 4 : index + 1);
      const type = at(at(index + 1) === "<" ? index + 6 : index + 3);
      if (isPrivate) continue;
      const line = lineOf(index);
      const isKnown = name === "fx" ? isUniform : name === "source" ? type === "texture_2d" : name === "samp" && type === "sampler";
      if (!allowed.includes(name) || !isKnown || seen.has(name)) tell(line, `A shader gets only its picture and its numbers: ${SHADER_GETS.map(({ declares }) => `\`${declares}\``).join(", ")}`);
      seen.add(name);
      if (name === "fx") struct = { name: type, line };
    }
    const names = Object.keys(given);
    if (!struct) {
      if (names.length > 0) tell(1, `The shader doesn't read \`${names[0]}\`. Put it in \`fx\`, or take the number away.`);
      return;
    }
    const start = all.findIndex(({ text }, index) => text === "struct" && at(index + 1) === struct.name);
    const fields = new Set<string>();
    for (let index = start + 3; start !== -1 && index < all.length && at(index) !== "}"; index++) {
      if (at(index + 1) !== ":") continue;
      const [name, type] = [at(index), at(index + 2)];
      const wanted = Object.hasOwn(FX_FIELDS, name) ? FX_FIELDS[name] : Object.hasOwn(given, name) ? "f32" : undefined;
      const isRight = type === wanted || (wanted === "vec2f" && type === "vec2" && at(index + 4) === "f32");
      if (wanted === undefined) tell(lineOf(index), `\`${name}\` has no value. Add a number with that name.`);
      else if (!isRight) tell(lineOf(index), `\`${name}\` is ${wanted}.`);
      fields.add(name);
    }
    for (const name of names) if (!fields.has(name)) tell(struct.line, `The shader doesn't read \`${name}\`. Put it in \`fx\`, or take the number away.`);
  }
}

const wholeNumber = (text: string): number | undefined => (/^(?:0[xX][0-9a-fA-F]+|\d+)[iu]?$/.test(text) ? Number(text.replace(/[iu]$/, "")) : undefined);

/** `const COUNT = 8;`, in any form that says a whole number outright. One name in two places counts as none. */
function constantsIn(tokens: readonly Token[]): Map<string, number> {
  const found = new Map<string, number>();
  const twice = new Set<string>();
  for (const [index, { text }] of tokens.entries()) {
    if (text !== "const") continue;
    const name = tokens[index + 1]?.text ?? "";
    const equals = tokens[index + 2]?.text === "=" ? index + 2 : tokens[index + 2]?.text === ":" && tokens[index + 4]?.text === "=" ? index + 4 : -1;
    const value = equals !== -1 && tokens[equals + 2]?.text === ";" ? wholeNumber(tokens[equals + 1]?.text ?? "") : undefined;
    if (value === undefined || found.has(name)) twice.add(name);
    else found.set(name, value);
  }
  // Something else with that name, such as a `let` or a parameter, could be what a loop goes by.
  for (const [index, { text }] of tokens.entries()) if (found.has(text) && tokens[index - 1]?.text !== "const" && (["let", "var"].includes(tokens[index - 1]?.text ?? "") || tokens[index + 1]?.text === ":")) twice.add(text);
  for (const name of twice) found.delete(name);
  return found;
}

/** Counts what a shader does for one pixel at most. Every loop in it has to say outright how often it goes around. */
class Steps {
  private readonly tokens: readonly Token[];
  private readonly say: (line: number, message: string) => void;
  private readonly constants: Map<string, number>;
  private readonly bodies = new Map<string, { from: number; to: number }>();
  private readonly known = new Map<string, number>();

  constructor(tokens: readonly Token[], say: (line: number, message: string) => void) {
    this.tokens = tokens;
    this.say = say;
    this.constants = constantsIn(tokens);
    for (const [index, { text }] of tokens.entries()) {
      if (text !== "fn") continue;
      const from = tokens.findIndex((one, at) => at > index && one.text === "{");
      if (from !== -1) this.bodies.set(this.at(index + 1), { from, to: this.endOf(from, "{", "}") });
    }
  }

  most(): number {
    return Math.max(0, ...[...this.bodies.keys()].map((name) => this.stepsOf(name, new Set())));
  }

  private at(index: number): string {
    return this.tokens[index]?.text ?? "";
  }

  private endOf(from: number, open: string, close: string): number {
    for (let index = from, depth = 0; index < this.tokens.length; index++) {
      if (this.at(index) === open) depth++;
      else if (this.at(index) === close && --depth === 0) return index;
    }
    return this.tokens.length;
  }

  private stepsOf(name: string, inside: ReadonlySet<string>): number {
    const known = this.known.get(name);
    if (known !== undefined) return known;
    const body = this.bodies.get(name);
    if (!body) return 0;
    // The compiler refuses one that calls itself, and this must come to an end before that.
    if (inside.has(name)) return Number.POSITIVE_INFINITY;
    const steps = this.count(body.from + 1, body.to, new Set([...inside, name]));
    this.known.set(name, steps);
    return steps;
  }

  private count(from: number, to: number, inside: ReadonlySet<string>): number {
    let steps = 1;
    for (let index = from; index < to; index++) {
      const text = this.at(index);
      if (text === "for") {
        const head = this.endOf(index + 1, "(", ")");
        const end = this.endOf(head + 1, "{", "}");
        steps += this.turns(index, head, end) * this.count(head + 1, end, inside);
        index = end;
      } else if (this.at(index + 1) === "(") steps += text.startsWith("texture") ? 1 : this.stepsOf(text, inside);
    }
    return steps;
  }

  /** `for (var i = 0; i < 8; i++)`, and the same with another start, another step or a `const` as its end. */
  private turns(start: number, head: number, end: number): number {
    const words = this.tokens.slice(start + 2, head).map(({ text }) => text).join(" ");
    const parts = /^var (\w+)(?: : [iu]32)? = (- )?(\w+) ; (\w+) (<|<=|>|>=) (- )?(\w+) ; (\w+) (?:(\+\+|--)|(\+=|-=) (\w+))$/.exec(words);
    const { line = 1 } = this.tokens[start] ?? {};
    const refuse = (): number => {
      this.say(line, "A `for` has to say outright how often it goes around, such as `for (var i = 0; i < 8; i++)`.");
      return 1;
    };
    if (!parts) return refuse();
    const [, name = "", minus, first = "", tested, how = "", minusEnd, last = "", stepped, one, add, by = "1"] = parts;
    if (tested !== name || stepped !== name) return refuse();
    const value = (text: string, sign?: string): number | undefined => {
      const found = wholeNumber(text) ?? this.constants.get(text);
      return found === undefined ? undefined : sign ? -found : found;
    };
    const [a, b, step] = [value(first, minus), value(last, minusEnd), one ? 1 : value(by)];
    const isUp = one === "++" || add === "+=";
    if (a === undefined || b === undefined || !step || isUp !== how.startsWith("<")) return refuse();
    for (let index = head + 1; index < end; index++) {
      if (this.at(index) !== name || this.at(index - 1) === ".") continue;
      if (SETS.has(this.at(index + 1)) || (this.at(index - 1) === "&" && !/^[\w)\]]/.test(this.at(index - 2)))) {
        this.say(this.tokens[index]?.line ?? line, `\`${name}\` counts the steps, so nothing inside may change it.`);
        return 1;
      }
    }
    return Math.max(0, Math.ceil((Math.abs(b - a) + (how.endsWith("=") ? 1 : 0)) / step));
  }
}
