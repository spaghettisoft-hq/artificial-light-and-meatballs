/**
 * Reads JSON that is still arriving, by closing whatever is open. It gives back what is there so
 * far, with a half-written string as far as it goes, or undefined when nothing can be read yet.
 */
export function parsePartial(text: string): unknown {
  const start = text.search(/[{[]/);
  if (start < 0) return undefined;
  const body = text.slice(start);
  const open: string[] = [];
  let inString = false;
  let escaped = false;
  /** The last place where everything before it stands on its own, and what was open there. */
  let safe = { at: 0, open: "" };
  for (let at = 0; at < body.length; at++) {
    const letter = body[at] ?? "";
    if (inString) {
      if (escaped) escaped = false;
      else if (letter === "\\") escaped = true;
      else if (letter === '"') inString = false;
      continue;
    }
    if (letter === '"') inString = true;
    else if (letter === "{" || letter === "[") {
      open.push(letter === "{" ? "}" : "]");
      safe = { at: at + 1, open: closing(open) };
    } else if (letter === "}" || letter === "]") {
      open.pop();
      safe = { at: at + 1, open: closing(open) };
      if (open.length === 0) return tryParse(body.slice(0, at + 1));
    } else if (letter === ",") safe = { at, open: closing(open) };
  }
  // A string that is still being written ends here for now. An escape cut in half waits.
  const unescaped = inString ? body.replace(/\\(u[\da-f]{0,3})?$/i, "") : body;
  return tryParse(unescaped + (inString ? '"' : "") + closing(open)) ?? tryParse(body.slice(0, safe.at) + safe.open);
}

/** The JSON in an answer, whatever the model wrote around it. */
export function findJson(text: string): unknown {
  return tryParse(text) ?? tryParse(text.slice(text.search(/[{[]/), Math.max(text.lastIndexOf("}"), text.lastIndexOf("]")) + 1));
}

const closing = (open: readonly string[]): string => open.toReversed().join("");

function tryParse(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}
