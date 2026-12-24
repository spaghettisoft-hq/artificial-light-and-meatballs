import type { Mark } from "../cards/note";
import { wordsFor } from "../cards/stroke";

/** Where his marks lie on the screen, for when the page itself couldn't be read. */
export const markWords = (marks: readonly Mark[]): string =>
  `They drew over their screen:\n${marks.map((mark, index) => `Mark ${index + 1}: ${wordsFor(mark).replace(/ of the picture$/, " of the screen")}`).join("\n")}`;
