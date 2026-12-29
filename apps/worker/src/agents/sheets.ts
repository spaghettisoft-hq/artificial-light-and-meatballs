import { copyFile } from "node:fs/promises";
import { extname, join } from "node:path";
import { AgentError } from "./types.ts";

const TYPES: Readonly<Record<string, string>> = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp" };

/** Shares `count` pictures out over at most `most` files, in their order. The first files get one more, so the last ones stay large. */
export function shares(count: number, most: number): number[][] {
  const files = Math.min(count, most);
  let next = 0;
  return Array.from({ length: files }, (_, file) => Array.from({ length: Math.floor(count / files) + (file < count % files ? 1 : 0) }, () => ++next));
}

/**
 * Pictures for somebody who takes only a few files. When there are more, several go on one sheet, each with its number.
 * The words of a drawing speak of "Picture 4", so `words` says where that is.
 */
export async function onSheets(pictures: readonly string[], most: number, { folder, signal }: { folder: string; signal: AbortSignal }): Promise<{ files: string[]; words: string }> {
  const files = await Promise.all(shares(pictures.length, most).map(async (numbers, index) => {
    const panels = numbers.map((number) => {
      const path = pictures[number - 1] ?? "";
      const mime = TYPES[extname(path).toLowerCase()];
      if (!mime) throw new AgentError("broken", "One of the pictures that go along has a type that can’t be sent.");
      return { path, mime, number };
    });
    const [first] = panels;
    // Under one roof with the run, so that it needs no way to any other folder.
    const target = join(folder, `file-${index + 1}${first && panels.length === 1 ? extname(first.path) : ".png"}`);
    if (first && panels.length === 1) {
      await copyFile(first.path, target);
    } else {
      // It brings a browser along, which most drawings never need.
      const { putOnSheet } = await import("../../../../engines/media/sheet.ts");
      await putOnSheet(panels, target, { signal });
    }
    return { target, numbers };
  }));
  if (pictures.length <= most) return { files: files.map(({ target }) => target), words: "" };
  const where = files.map(({ numbers }, index) => (numbers.length === 1 ? `File ${index + 1} is picture ${numbers[0]}.` : `File ${index + 1} is a sheet with pictures ${numbers.slice(0, -1).join(", ")} and ${numbers.at(-1)}, each below its number.`));
  return {
    files: files.map(({ target }) => target),
    words: `${pictures.length} pictures come with this, in ${files.length} files. ${where.join(" ")} Wherever these words name a picture by its number, it is that one. A sheet only shows what is what. Never draw a sheet, a number or several pictures side by side. Draw one single picture.`,
  };
}
