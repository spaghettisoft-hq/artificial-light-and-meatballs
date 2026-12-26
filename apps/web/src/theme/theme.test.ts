// @vitest-environment node
import { readdirSync, readFileSync } from "node:fs";
import { extname, join, sep } from "node:path";
import { describe, expect, it } from "vitest";

const web = process.cwd();

describe("theme", () => {
  it("keeps color literals in src/theme and src/art", () => {
    const color = /#[0-9a-f]{3,8}\b|\b(?:rgba?|hsla?|oklch)\(/i;
    const allowed = ["theme", "art", "test", "film", "player"];
    const offenders = readdirSync(join(web, "src"), { recursive: true, encoding: "utf8" })
      .filter((path) => [".css", ".ts", ".tsx"].includes(extname(path)) && !path.includes(".test."))
      .filter((path) => !allowed.includes(path.split(sep)[0] ?? ""))
      .filter((path) => color.test(readFileSync(join(web, "src", path), "utf8")));
    expect(offenders).toEqual([]);
  });

  it.each(["tokens.css", "alm.css"])("gives every theme the same tokens in %s", (file) => {
    const css = readFileSync(join(web, "src/theme", file), "utf8");
    const names = ["studio-dark", "studio-parchment", "obsidian-silver"].map((theme) => {
      const block = css.split(`[data-theme="${theme}"] {`)[1]?.split("}")[0] ?? "";
      return [...block.matchAll(/--[\w-]+(?=:)/g)].map(([name]) => name);
    });
    expect(names[0]?.length).toBeGreaterThan(0);
    expect(names[1]).toEqual(names[0]);
    expect(names[2]).toEqual(names[0]);
  });
});
