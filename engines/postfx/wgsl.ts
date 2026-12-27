import { prepareShader } from "@vgpu/wgsl/prepare";
import { checkWgsl, SHADER_GETS } from "../../apps/web/src/cut/postfx/check-wgsl.ts";
import type { FxNodeOf } from "../../apps/web/src/protocol/index.ts";

/** A shader that doesn't run. `message` is for the director, with the line it is about. */
export class ShaderTrouble extends Error {
  override name = "ShaderTrouble";
}

export type Prepared = ReturnType<typeof prepareShader>;

/**
 * Reads a shader that somebody brought along, and never runs it. First come ALM's own rules, which know what makes one
 * dangerous. Then `prepareShader` says what it takes and gives, and that is held against what it may, because two that read it apart
 * from each other don't miss the same thing.
 */
export function prepareOwn({ source, uniforms = {} }: Pick<FxNodeOf<"wgsl">, "source" | "uniforms">): Prepared {
  const [problem] = checkWgsl(source, uniforms);
  if (problem) throw new ShaderTrouble(`Line ${problem.line} of the shader: ${problem.message}`);
  let prepared: Prepared;
  try {
    prepared = prepareShader(source, "shader");
  } catch (error) {
    throw new ShaderTrouble(`ALM can't read the shader: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
  }
  const { bindings, entryPoints } = prepared.reflection;
  const [entry, ...others] = entryPoints;
  if (!entry || others.length > 0 || entry.stage !== "fragment") throw new ShaderTrouble("A shader is one `@fragment` function and nothing else that runs.");
  const isKnown = ({ group, name, kind }: { group: number; name: string; kind: string }): boolean =>
    group === 0 && SHADER_GETS.some((one) => one.name === name) && kind === (name === "fx" ? "buffer" : name === "samp" ? "sampler" : "texture");
  const other = bindings.find((one) => !isKnown(one) || (one.name === "fx" && one.addressSpace !== "uniform"));
  if (other || bindings.length > SHADER_GETS.length) throw new ShaderTrouble(`A shader gets only its picture and its numbers, and not \`${other?.name}\`.`);
  return prepared;
}
