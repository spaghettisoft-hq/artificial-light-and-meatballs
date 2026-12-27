import { describe, expect, it } from "vitest";
import { checkWgsl } from "./check-wgsl";

const HEAD = `struct Fx { time: f32, size: vec2f, glow: f32 }
@group(0) @binding(0) var source: texture_2d<f32>;
@group(0) @binding(1) var samp: sampler;
@group(0) @binding(2) var<uniform> fx: Fx;
`;
const shader = (body: string, more = ""): string => `${HEAD}${more}
@fragment fn main(@location(0) uv: vec2f) -> @location(0) vec4f {
  var sum = vec4f(0.0);
  ${body}
  return sum * fx.glow;
}`;
const problems = (source: string, given: Record<string, number> = { glow: 1 }): string[] => checkWgsl(source, given).map(({ message }) => message);

describe("a shader that somebody brought along", () => {
  it.each([
    ["reads its picture and its numbers", "sum = textureSample(source, samp, uv);", ""],
    ["loops a fixed number of times", "for (var i = -2; i <= 2; i++) { for (var j: i32 = 0; j < TAPS; j += 2) { sum += textureSampleLevel(source, samp, uv + vec2f(f32(i), f32(j)) / fx.size, 0.0); } }", "const TAPS: i32 = 9;"],
    ["counts down", "for (var i = 8u; i > 0u; i--) { sum += vec4f(f32(i)); }", ""],
    ["goes to the very last number there is", "for (var i: i32 = 2147483640; i < 2147483647; i++) { } for (var j = 6u; j > 1u; j -= 2) { }", ""],
    ["has a list of lists", "sum = vec4f(GRID[1][2]);", "alias Row = array<f32, 8>;\nconst GRID = array<Row, 4>();\nstruct Rows { all: array<array<vec2f, 4>, 4>, }"],
    ["puts brackets around its counter", "for (var i = 0; i < 4; i++) { if ((i) == 2) { sum += vec4f(f32((i))) * f32(3 & (i)); } }", ""],
    ["has a short list", "sum = vec4f(LIST[1]);", "const LIST = array<f32, 4>(1.0, 2.0, 3.0, 4.0);"],
    ["talks about loops in a comment", "// while (true) { }\n /* loop { /* inside */ } */ sum = vec4f(1.0);", ""],
    ["compares with its counter", "for (var i = 0; i < 4; i++) { if (i == 2) { sum += vec4f(1.0); } }", ""],
  ])("may be one that %s", (_what, body, more) => {
    expect(problems(shader(body, more))).toEqual([]);
  });

  it.each<[string, string, RegExp, string?]>([
    ["never ends", "while (true) { }", /can't tell when a `while` ends/],
    ["never ends another way", "loop { }", /can't tell when a `loop` ends/],
    ["loops as often as a number says", "for (var i = 0; i < i32(fx.glow); i++) { }", /how often it goes around/],
    ["loops without an end", "for (;;) { }", /how often it goes around/],
    ["runs away from its end", "for (var i = 1; i > 0; i++) { }", /how often it goes around/],
    ["tests something else", "for (var i = 0; j < 4; i++) { }", /how often it goes around/],
    ["hides its end behind another name", "let END = i32(fx.glow); for (var i = 0; i < END; i++) { }", /how often it goes around/, "const END = 4;"],
    ["sets its counter back", "for (var i = 0; i < 4; i++) { i = 0; }", /nothing inside may change it/],
    ["hands its counter to somebody", "for (var i = 0; i < 4; i++) { reset(&i); }", /nothing inside may change it/],
    ["counts below nothing", "for (var i: u32 = 0u; i >= 0u; i--) { }", /how often it goes around/],
    ["counts below nothing without saying what it counts in", "for (var i = 8u; i >= 0; i--) { }", /how often it goes around/],
    ["steps over nothing", "for (var i = 9u; i > 0u; i -= 2u) { }", /how often it goes around/],
    ["steps over nothing by a constant", "for (var i = TOP; i > 0; i -= 2) { }", /how often it goes around/, "const TOP = 9u;"],
    ["goes around past the last number", "for (var i: i32 = 2147483640; i <= 2147483647; i++) { }", /how often it goes around/],
    ["goes around past the first number", "for (var i: i32 = -2147483640; i >= -2147483648; i--) { }", /how often it goes around/],
    ["goes around past the last count", "for (var i: u32 = 4294967290u; i < 4294967295u; i += 7u) { }", /how often it goes around/],
    ["takes huge steps", "for (var i = 0; i < 2147483647; i += 2000000000) { }", /how often it goes around/],
    ["ends at no number that there is", "for (var i: u32 = 0u; i < 4294967296; i++) { }", /how often it goes around/],
    ["sets its counter back in brackets", "for (var i = 0; i < 4; i++) { (i) = 0; }", /nothing inside may change it/],
    ["steps its counter back in more brackets", "for (var i = 0; i < 4; i++) { ((i))--; }", /nothing inside may change it/],
    ["hands its counter on in brackets", "for (var i = 0; i < 4; i++) { let p = &(i); *p = 0; }", /nothing inside may change it/],
    ["hides what it does behind a name of the card's own", "sum = textureHeavy(uv);", /steps for each pixel/, "fn textureHeavy(uv: vec2f) -> vec4f { var s = vec4f(0.0); for (var i = 0; i < 4000; i++) { for (var j = 0; j < 4000; j++) { s += vec4f(f32(j)); } } return s; }"],
    ["has a list of long lists", "var all = array<array<vec4f, 1024>, 1024>();", /up to 4,096 numbers/],
    ["has a list of long lists by another name", "var all: array<Row, 1024>;", /up to 4,096 numbers/, "alias Row = array<f32, 1024>;"],
    ["has a list of things that have lists", "var all: array<Row, 64>;", /up to 4,096 numbers/, "struct Row { one: f32, all: array<vec4f, 64> }"],
    ["has many lists", "var a: array<vec4f, 512>; var b: array<vec4f, 512>; var c: array<f32, 8>;", /up to 4,096 numbers/],
    ["has a list as long as a number says", "var all: array<f32, i32(fx.glow)>;", /says outright how many/],
    ["does too much", "for (var i = 0; i < 1000; i++) { for (var j = 0; j < 1000; j++) { sum += textureSampleLevel(source, samp, uv, 0.0); } }", /steps for each pixel/],
    ["has a list without an end", "var all = array<f32, 1000000>();", /up to 4,096 numbers/],
  ])("is never one that %s", (_what, body, why, more = "") => {
    expect(problems(shader(body, more)).join("\n")).toMatch(why);
  });

  it("is never one whose functions do too much together", () => {
    const more = "fn a(uv: vec2f) -> vec4f { var s = vec4f(0.0); for (var i = 0; i < 100; i++) { s += textureSampleLevel(source, samp, uv, 0.0); } return s; }\nfn b(uv: vec2f) -> vec4f { var s = vec4f(0.0); for (var i = 0; i < 100; i++) { s += a(uv); } return s; }";
    expect(problems(shader("sum = b(uv);", more)).join()).toMatch(/steps for each pixel/);
  });

  it.each([
    ["an extension", "enable f16;", /extensions/],
    ["memory to write to", "@group(0) @binding(3) var<storage, read_write> all: array<f32, 4>;", /only read/],
    ["a picture to write to", "@group(0) @binding(3) var out: texture_storage_2d<rgba8unorm, write>;", /only/],
    ["one more picture", "@group(0) @binding(3) var other: texture_2d<f32>;", /only its picture/],
    ["a function for the processor of numbers", "@compute @workgroup_size(1) fn more() {}", /@compute/],
    ["a second one for pixels", "@fragment fn more() -> @location(0) vec4f { return vec4f(1.0); }", /one `@fragment`/],
  ])("never has %s", (_what, more, why) => {
    expect(problems(shader("sum = vec4f(1.0);", more)).join("\n")).toMatch(why);
  });

  it("gets every number it reads, and reads every number it gets", () => {
    const source = shader("sum = vec4f(1.0);");
    expect(problems(source, {})).toEqual(["`glow` has no value. Add a number with that name."]);
    expect(problems(source, { glow: 1, speed: 2 }).join()).toMatch(/doesn't read `speed`/);
    expect(problems(source.replace("glow: f32", "glow: vec4f"))).toEqual(["`glow` is f32."]);
    expect(problems("@fragment fn main() -> @location(0) vec4f { return vec4f(1.0); }", { speed: 1 }).join()).toMatch(/doesn't read `speed`/);
  });

  it.each(["\r", "\v", "\f", "\u0085", "\u2028", "\u2029", "\r\n"])("hides nothing behind a comment that ends with %j", (end) => {
    expect(checkWgsl(shader(`// all is well${end}while (true) { }`), { glow: 1 }).map(({ message }) => message).join()).toMatch(/can't tell when a `while` ends/);
  });

  it("hides nothing behind a name in another script", () => {
    const more = "fn heavy\u00e9(uv: vec2f) -> vec4f { return vec4f(1.0); }";
    expect(problems(shader("sum = heavy\u00e9(uv);", more)).join()).toMatch(/only plain letters/);
    expect(problems(shader("sum = vec4f(1.0); // caf\u00e9"))).toEqual([]);
  });

  it.each(["time", "frame", "progress", "size"])("never takes a number for its own %s", (name) => {
    expect(problems(shader("sum = vec4f(1.0);"), { glow: 1, [name]: 1 }).join()).toMatch(new RegExp(`has \`${name}\` already`));
  });

  it.each(["provider", "vendor", "engine", "costCenticredits"])("never has a number called %s, which the server would refuse", (name) => {
    const source = shader("sum = vec4f(1.0);").replace("glow: f32", `glow: f32, ${name}: f32`);
    expect(problems(source, { glow: 1, [name]: 1 }).join()).toMatch(/can't be called/);
  });

  it.each(["vec4f", "f32", "array<vec4f, 4>", "Other"])("never has its numbers in a %s", (type) => {
    expect(problems(shader("sum = vec4f(1.0);").replace("fx: Fx;", `fx: ${type};`), {}).join()).toMatch(/`fx` is a `struct` of its own/);
  });

  it("is never longer than fits, and never gets more numbers", () => {
    expect(problems(shader(`sum = vec4f(1.0); // ${"é".repeat(33_000)}`)).join()).toMatch(/up to 64 KB/);
    const many = Object.fromEntries(Array.from({ length: 33 }, (_, at) => [`n${at}`, at]));
    expect(problems(shader("sum = vec4f(1.0);"), many).join()).toMatch(/up to 32 numbers/);
  });

  it("says in which line it is", () => {
    expect(checkWgsl("// one\n/* two\nthree */\nfn a() { while (true) {} }\n@fragment fn main() -> @location(0) vec4f { return vec4f(1.0); }")).toEqual([{ line: 4, message: expect.stringMatching(/while/) }]);
  });

  it("blocks shadowed var<function> constants, aliased u32 countdowns, 0 * Infinity NaN step bypasses, exponential structs, and @size", () => {
    // var<function> shadowing a top-level const
    const shadowed = `
      struct Fx { glow: f32 }
      @group(0) @binding(0) var source: texture_2d<f32>;
      @group(0) @binding(1) var samp: sampler;
      @group(0) @binding(2) var<uniform> fx: Fx;
      const STEP = 1;
      @fragment fn main(@location(0) uv: vec2f) -> @location(0) vec4f {
        var<function> STEP = 0;
        var sum = vec4f(0.0);
        for (var i = 0; i < 4; i += STEP) { sum += textureSampleLevel(source, samp, uv, 0.0); }
        return sum * fx.glow;
      }
    `;
    expect(problems(shadowed, { glow: 1 }).length).toBeGreaterThan(0);

    // Aliased u32 constant countdown wrapping at 0
    const aliased = `
      alias U = u32;
      const ZERO: U = 0;
      @fragment fn main(@location(0) uv: vec2f) -> @location(0) vec4f {
        for (var i = ZERO; i >= 0; i--) {}
        return vec4f(uv, 0.0, 1.0);
      }
    `;
    expect(problems(aliased).length).toBeGreaterThan(0);

    // 0 * Infinity -> NaN step budget bypass
    const helpers = Array.from({ length: 36 }, (_, k) =>
      k === 0
        ? "fn h0() -> f32 { var s = 0.0; for (var i = 0; i < 100000; i++) { s += 1.0; } return s; }"
        : `fn h${k}() -> f32 { var s = 0.0; for (var i = 0; i < 100000; i++) { s += h${k - 1}(); } return s; }`,
    ).join("\n");
    const nanBypass = `
      ${helpers}
      @fragment fn main(@location(0) uv: vec2f) -> @location(0) vec4f {
        var s = 0.0;
        for (var z = 1; z < 0; z++) { s += h35(); }
        return vec4f(s, uv.x, uv.y, 1.0);
      }
    `;
    expect(problems(nanBypass).join()).toMatch(/steps for each pixel/);

    // Exponential nested structs without `array`
    const bigStructs = `
      struct S0 { a: mat4x4f, b: mat4x4f, c: mat4x4f, d: mat4x4f }
      struct S1 { a: S0, b: S0, c: S0, d: S0 }
      struct S2 { a: S1, b: S1, c: S1, d: S1 }
      struct S3 { a: S2, b: S2, c: S2, d: S2 }
      struct S4 { a: S3, b: S3, c: S3, d: S3 }
      @fragment fn main(@location(0) uv: vec2f) -> @location(0) vec4f {
        var x: S4;
        return vec4f(uv, 0.0, 1.0);
      }
    `;
    expect(problems(bigStructs).join()).toMatch(/4,096 numbers/);

    // @size padding attribute
    const padded = `
      struct Big { @size(1048576) x: f32 }
      @fragment fn main(@location(0) uv: vec2f) -> @location(0) vec4f {
        var b: Big;
        return vec4f(b.x, uv.x, uv.y, 1.0);
      }
    `;
    expect(problems(padded).join()).toMatch(/@size/);
  });
});
