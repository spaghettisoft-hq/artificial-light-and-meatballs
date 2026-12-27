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

/** What a number for a shader is never called, because the server takes any of these for somebody outside or a price. */
export const RESERVED: readonly string[] = ["provider", "vendor", "engine", "settings", "recipe", "costCenticredits"];
/** The most code, in bytes, and the most numbers that a shader gets. */
export const MOST_BYTES = 64 * 1024;
export const MOST_NUMBERS = 32;

/** The most that one pixel costs: loops, pictures read and functions called, multiplied through. */
const MOST_STEPS = 4096;
/** The most numbers in all lists of a shader together. A `vec4f` in a list counts as four. */
const MOST_VALUES = 4096;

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

/** Everything that ends a line in WGSL, and with it a comment. Whoever knows only `\n` takes the code after another one for more of the comment. */
const LINE_ENDS = /\r\n|[\n\v\f\r\u0085\u2028\u2029]/g;

/** Comments go, and lines stay where they are. WGSL has comments in comments. */
function withoutComments(written: string): string {
  const source = written.replace(LINE_ENDS, "\n");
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

  for (const { text, line } of tokens) {
    const why = Object.hasOwn(NEVER, text) ? NEVER[text] : undefined;
    if (why) say(line, why);
    if (text.startsWith("texture_storage")) say(line, "A shader can only read its picture and its numbers.");
  }
  for (let index = 0; index < tokens.length; index++) {
    const { text, line } = tokens[index] ?? { text: "", line: 1 };
    if (at(index - 1) === "@" && (text === "size" || text === "align")) say(line, "A shader doesn't set `@size` or `@align` padding.");
  }

  // A name in another script is one word to the compiler, and here it would come apart. Then nobody would know what is called.
  for (const { text, line } of tokens) if (/[^\x20-\x7e]/.test(text)) say(line, "Outside of comments, a shader has only plain letters, digits and signs.");
  new Lists(tokens, say).check();
  for (const name of Object.keys(uniforms)) {
    if (Object.hasOwn(FX_FIELDS, name)) say(1, `Every shader has \`${name}\` already. Give your number another name.`);
    else if (RESERVED.includes(name)) say(1, `A number can't be called \`${name}\`. Give it another name.`);
  }
  if (new TextEncoder().encode(source).length > MOST_BYTES) say(1, "A shader is up to 64 KB.");
  if (Object.keys(uniforms).length > MOST_NUMBERS) say(1, `A shader gets up to ${MOST_NUMBERS} numbers.`);

  const entries = tokens.filter(({ text }, index) => text === "fragment" && at(index - 1) === "@").length;
  if (entries !== 1) say(1, "A shader needs one `@fragment` function that returns the color of a pixel.");
  checkBindings(tokens, uniforms, say);
  const steps = new Steps(tokens, say).most();
  if (!(steps <= MOST_STEPS)) say(1, `This does more than ${MOST_STEPS.toLocaleString("en-US")} steps for each pixel, and ${MOST_STEPS.toLocaleString("en-US")} is the most. Use fewer or shorter loops.`);
  return problems.sort((one, other) => one.line - other.line);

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
    const start = all.findIndex(({ text }, index) => text === "struct" && at(index + 1) === struct.name && at(index + 2) === "{");
    if (start === -1) return tell(struct.line, "`fx` is a `struct` of its own, such as `struct Fx { time: f32 }`.");
    const fields = new Set<string>();
    for (let index = start + 3; index < all.length && at(index) !== "}"; index++) {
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

type Whole = { value: number; /** It is a `u32`, and has no numbers below 0. */ isUnsigned: boolean };
const isUnsigned = (text: string): boolean => /^(?:0[xX][0-9a-fA-F]+|\d+)u$/.test(text);

/** `alias A = u32;`, resolved to the underlying scalar name. Cycles return undefined. */
function scalarAliasesIn(tokens: readonly Token[]): Map<string, string> {
  const direct = new Map<string, string>();
  for (const [index, { text }] of tokens.entries()) {
    if (text === "alias" && tokens[index + 2]?.text === "=" && tokens[index + 4]?.text === ";") {
      direct.set(tokens[index + 1]?.text ?? "", tokens[index + 3]?.text ?? "");
    }
  }
  const resolved = new Map<string, string>();
  for (const name of direct.keys()) {
    const seen = new Set<string>();
    let now: string | undefined = name;
    while (now !== undefined && direct.has(now) && !seen.has(now)) {
      seen.add(now);
      now = direct.get(now);
    }
    if (now !== undefined && !direct.has(now)) resolved.set(name, now);
  }
  return resolved;
}

/** `const COUNT = 8;`, in any form that says a whole number outright. Top-level only; shadowed or aliased non-i32/u32 names count as none. */
function constantsIn(tokens: readonly Token[]): Map<string, Whole> {
  const aliases = scalarAliasesIn(tokens);
  const found = new Map<string, Whole>();
  const twice = new Set<string>();
  const declaredAt = new Set<number>();
  let depth = 0;
  for (const [index, { text }] of tokens.entries()) {
    if (text === "{") { depth++; continue; }
    if (text === "}") { depth--; continue; }
    if (text !== "const") continue;
    const name = tokens[index + 1]?.text ?? "";
    if (depth !== 0) { twice.add(name); continue; }
    const hasType = tokens[index + 2]?.text === ":" && tokens[index + 4]?.text === "=";
    const equals = tokens[index + 2]?.text === "=" ? index + 2 : hasType ? index + 4 : -1;
    const value = equals !== -1 && tokens[equals + 2]?.text === ";" ? wholeNumber(tokens[equals + 1]?.text ?? "") : undefined;
    const rawType = hasType ? (tokens[index + 3]?.text ?? "") : undefined;
    const resolvedType = rawType === undefined ? undefined : (aliases.get(rawType) ?? rawType);
    const badType = resolvedType !== undefined && resolvedType !== "i32" && resolvedType !== "u32";
    if (value === undefined || badType || found.has(name)) twice.add(name);
    else {
      declaredAt.add(index + 1);
      found.set(name, { value, isUnsigned: isUnsigned(tokens[equals + 1]?.text ?? "") || resolvedType === "u32" });
    }
  }
  // Any other declaration (including `var<function> STEP = 0;` or parameter `STEP: i32`) or assignment invalidates the constant.
  for (const [index, { text }] of tokens.entries()) {
    if (!found.has(text) || declaredAt.has(index)) continue;
    const prev = tokens[index - 1]?.text ?? "";
    const next = tokens[index + 1]?.text ?? "";
    if (["let", "var", "const", "fn", ">"].includes(prev) || next === ":" || SETS.has(next)) twice.add(text);
  }
  for (const name of twice) found.delete(name);
  return found;
}

/** Counts what a shader does for one pixel at most. Every loop in it has to say outright how often it goes around. */
class Steps {
  private readonly tokens: readonly Token[];
  private readonly say: (line: number, message: string) => void;
  private readonly constants: Map<string, Whole>;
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
    if (inside.has(name)) return MOST_STEPS + 1;
    const steps = Math.min(MOST_STEPS + 1, this.count(body.from + 1, body.to, new Set([...inside, name])));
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
        const loopTurns = this.turns(index, head, end);
        const bodySteps = this.count(head + 1, end, inside);
        // Never multiply 0 * Infinity -> NaN, and cap intermediate totals so overflow can't hide budget breaches.
        const added = loopTurns === 0 ? 0 : Math.min(MOST_STEPS + 1, loopTurns * bodySteps);
        steps = Math.min(MOST_STEPS + 1, steps + added);
        index = end;
      } else if (this.at(index + 1) === "(") {
        const call = !this.bodies.has(text) && text.startsWith("texture") ? 1 : this.stepsOf(text, inside);
        steps = Math.min(MOST_STEPS + 1, steps + call);
      }
    }
    return steps;
  }

  /**
   * `for (var i = 0; i < 8; i++)`, and the same with another start, another step or a `const` as its end. Whole numbers go around in a
   * circle, so one that would step past the last there is starts again on the other side and never meets its end. Those are refused too.
   */
  private turns(start: number, head: number, end: number): number {
    const words = this.tokens.slice(start + 2, head).map(({ text }) => text).join(" ");
    const parts = /^var (\w+)(?: : ([iu]32))? = (- )?(\w+) ; (\w+) (<|<=|>|>=) (- )?(\w+) ; (\w+) (?:(\+\+|--)|(\+=|-=) (\w+))$/.exec(words);
    const { line = 1 } = this.tokens[start] ?? {};
    const refuse = (): number => {
      this.say(line, "A `for` has to say outright how often it goes around, such as `for (var i = 0; i < 8; i++)`.");
      return 1;
    };
    if (!parts) return refuse();
    const [, name = "", type, minus, first = "", tested, how = "", minusEnd, last = "", stepped, one, add, by = "1"] = parts;
    if (tested !== name || stepped !== name) return refuse();
    const read = (text: string): Whole | undefined => {
      const value = wholeNumber(text);
      return value === undefined ? this.constants.get(text) : { value, isUnsigned: isUnsigned(text) };
    };
    const [from, to, step] = [read(first), read(last), one ? 1 : read(by)?.value];
    if (!from || !to || !step || step > MOST_STEPS) return refuse();
    const [a, b] = [minus ? -from.value : from.value, minusEnd ? -to.value : to.value];
    const isCount = type === "u32" || (type === undefined && from.isUnsigned) || to.isUnsigned;
    const [least, most] = isCount ? [0, 2 ** 32 - 1] : [-(2 ** 31), 2 ** 31 - 1];
    const isUp = one === "++" || add === "+=";
    if (isUp !== how.startsWith("<") || Math.min(a, b) < least || Math.max(a, b) > most) return refuse();
    // The last one that still goes around takes one more step, and that has to be a number as well.
    const lastIn = how.endsWith("=") ? b : isUp ? b - 1 : b + 1;
    if (isUp ? lastIn + step > most : lastIn - step < least) return refuse();
    for (let index = head + 1; index < end; index++) {
      if (this.at(index) !== name || this.at(index - 1) === "." || !this.isChanged(index)) continue;
      this.say(this.tokens[index]?.line ?? line, `\`${name}\` counts the steps, so nothing inside may change it.`);
      return 1;
    }
    const far = isUp ? b - a : a - b;
    return Math.max(0, Math.ceil((far + (how.endsWith("=") ? 1 : 0)) / step));
  }

  /** Whether a name is set there, or handed on as a place to write to, however many brackets are around it. */
  private isChanged(index: number): boolean {
    let [left, right] = [index - 1, index + 1];
    while (this.at(left) === "(" && this.at(right) === ")") {
      left--;
      right++;
    }
    return SETS.has(this.at(right)) || (this.at(left) === "&" && !/^[\w)\]]/.test(this.at(left - 1)));
  }
}

/** Counts the numbers in every list, also in lists of lists and in a `struct` or an `alias` that has one. A graphics card keeps all of them for each pixel. */
class Lists {
  private readonly tokens: readonly Token[];
  private readonly say: (line: number, message: string) => void;
  private readonly constants: Map<string, Whole>;
  /** Where the type of each `alias` starts, and where the fields of each `struct` do. */
  private readonly named = new Map<string, { type: "alias" | "struct"; from: number }>();

  constructor(tokens: readonly Token[], say: (line: number, message: string) => void) {
    // The brackets of a type are one sign each here, also where two close at once or a `=` comes right after.
    this.tokens = tokens.flatMap((one) => (/^>[>=]/.test(one.text) ? [...one.text].map((text) => ({ ...one, text })) : [one]));
    this.say = say;
    this.constants = constantsIn(tokens);
    for (const [index, { text }] of this.tokens.entries()) {
      if (text === "alias") this.named.set(this.at(index + 1), { type: "alias", from: index + 3 });
      if (text === "struct") this.named.set(this.at(index + 1), { type: "struct", from: index + 3 });
    }
  }

  check(): void {
    let sum = 0;
    for (let index = 0; index < this.tokens.length; index++) {
      const { text, line } = this.tokens[index] ?? { text: "", line: 1 };
      const isList = text === "array";
      // Every mention of a list, struct, or alias may allocate another copy per pixel.
      if (!isList && !(this.named.has(text) && !["alias", "struct"].includes(this.at(index - 1)))) continue;
      const { size, end } = this.sizeOf(index, new Set());
      if (!Number.isFinite(size)) return this.say(line, "A list says outright how many values it has, such as `array<f32, 4>`.");
      sum += size;
      if (sum > MOST_VALUES) return this.say(line, `The lists of a shader have up to ${MOST_VALUES.toLocaleString("en-US")} numbers, all of them together.`);
      index = Math.max(index, end - 1);
    }
  }

  private at(index: number): string {
    return this.tokens[index]?.text ?? "";
  }

  /** How many numbers a type has, and the place after it. One that nobody can count is endless. */
  private sizeOf(index: number, inside: ReadonlySet<string>): { size: number; end: number } {
    const text = this.at(index);
    const endless = { size: Number.POSITIVE_INFINITY, end: index + 1 };
    if (text === "array") {
      if (this.at(index + 1) !== "<") return endless;
      const { size, end } = this.sizeOf(index + 2, inside);
      const count = this.at(end) === "," ? (wholeNumber(this.at(end + 1)) ?? this.constants.get(this.at(end + 1))?.value) : undefined;
      const after = this.at(end + 2) === "," ? end + 3 : end + 2;
      return count === undefined || this.at(after) !== ">" ? endless : { size: size * count, end: after + 1 };
    }
    const known = this.named.get(text);
    if (known) {
      if (inside.has(text)) return endless;
      const within = new Set([...inside, text]);
      if (known.type === "alias") return { size: this.sizeOf(known.from, within).size, end: index + 1 };
      let size = 0;
      for (let at = known.from; at < this.tokens.length && this.at(at) !== "}"; at++) {
        if (this.at(at) !== ":") continue;
        const field = this.sizeOf(at + 1, within);
        size += field.size;
        at = field.end - 1;
      }
      return { size, end: index + 1 };
    }
    const shape = /^(?:vec([234])|mat([234])x([234]))/.exec(text);
    const size = shape ? (shape[1] ? Number(shape[1]) : Number(shape[2]) * Number(shape[3])) : 1;
    if (this.at(index + 1) !== "<") return { size, end: index + 1 };
    for (let at = index + 1, depth = 0; at < this.tokens.length; at++) {
      if (this.at(at) === "<") depth++;
      if (this.at(at) === ">") depth--;
      if (depth <= 0) return { size, end: at + 1 };
    }
    return endless;
  }
}
