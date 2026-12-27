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
    ["does too much", "for (var i = 0; i < 1000; i++) { for (var j = 0; j < 1000; j++) { sum += textureSampleLevel(source, samp, uv, 0.0); } }", /steps for each pixel/],
    ["has a list without an end", "var all = array<f32, 1000000>();", /up to 1024/],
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

  it("says in which line it is", () => {
    expect(checkWgsl("// one\n/* two\nthree */\nfn a() { while (true) {} }\n@fragment fn main() -> @location(0) vec4f { return vec4f(1.0); }")).toEqual([{ line: 4, message: expect.stringMatching(/while/) }]);
  });
});
