import { HEADING, nameIn, slotsOf, templateLayout } from "../../memes/meme";
import type { DataOf, Section } from "../../protocol";
import { same } from "../same";
import { mergeCut } from "./cut";
import { type Later, pick, type Tie } from "./three-way";
import type { Timeline } from "./timeline";

export type Meme = Timeline & Pick<DataOf<"cut">, "format">;

const layoutIn = ({ signs }: Meme) => templateLayout(signs?.[0]?.template);
export const isMeme = (cut: { signs?: unknown }): boolean => layoutIn(cut as Meme) !== undefined;

/**
 * Puts together what two people made of the same meme. A layout is more than its sign: it also decides
 * the picture, a card before it and the shape. So when somebody changed the layout and both changed
 * something, all of that is as I have it. Within one layout two memes merge like any other cut. Its name
 * is what it says.
 */
export function mergeMeme(was: Meme, mine: Meme, theirs: Meme, later: Later = "theirs"): { cut: Meme & { name?: string }; ties: Tie[] } {
  const has = [was, mine, theirs].map(layoutIn);
  const isApart = has.some((layout) => layout !== has[0]);
  const { cut, ties } = isApart && !same(mine, was) && !same(theirs, was) && !same(mine, theirs) ? { cut: mine, ties: wordsUnder(was, mine, theirs) } : mergeCut(was, mine, theirs, later);
  const shaped = isApart ? { ...cut, format: cut === mine ? mine.format : pick(was.format, mine.format, theirs.format) } : inOneShape(cut, was, mine, theirs);
  const whole = { ...shaped, ...fitted(shaped) };
  const name = nameIn(whole.signs);
  return { cut: { ...whole, ...(name !== undefined && { name }) }, ties };
}

const shapeIn = ({ signs }: Meme) => signs?.[0]?.text.shape;

/** The shape decides the format and where the picture lies in it, so all of that comes from whoever chose the shape. */
function inOneShape(cut: Timeline, was: Meme, mine: Meme, theirs: Meme): Meme {
  const isMine = shapeIn(mine) !== shapeIn(was);
  const [has, other] = isMine ? [mine, theirs] : [theirs, mine];
  const [sign, ...more] = cut.signs ?? [];
  const [picture, chosen, others] = [cut, has, other].map(({ sections }) => sections.at(-1));
  if (!sign || !picture || shapeIn(has) === shapeIn(was)) return { ...cut, format: pick(was.format, mine.format, theirs.format) };
  const { from, to } = has.signs?.[0]?.text ?? {};
  // A crop is the same choice in every shape, but a whole picture has none: there its place is the bar's.
  const isPlaced = [chosen, others].some((section) => fitOf(section) === "contain");
  const signs = [{ ...sign, text: { ...sign.text, ...(from !== undefined && to !== undefined && { from, to }) } }, ...more];
  return { ...cut, signs, format: has.format, sections: isPlaced && chosen ? [...cut.sections.slice(0, -1), placedAs(picture, chosen)] : cut.sections };
}

const fitOf = (section: Section | undefined) => (section?.type === "card" ? section.text.fit : section?.type === "clip" ? section.fit : undefined);

function placedAs(picture: Section, as: Section): Section {
  if (picture.type === "clip" && as.type === "clip") return { ...picture, fit: as.fit, ...(as.focus && { focus: as.focus }) };
  if (picture.type === "card" && as.type === "card") return { ...picture, text: { ...picture.text, ...as.text } };
  return picture;
}

/** The sign lasts as long as what it is on, whoever cut that. */
function fitted({ sections, signs }: Timeline): Pick<Timeline, "signs"> {
  const [sign, ...more] = signs ?? [];
  if (!sign || !templateLayout(sign.template)) return {};
  const frames = sign.template === "meme-open" ? (sections[0]?.frames ?? 0) : sections.reduce((sum, section) => sum + section.frames, 0);
  return { signs: [{ ...sign, at: 0, frames }, ...more] };
}

const wordsOn = (cut: Meme): string[] => {
  const layout = layoutIn(cut);
  return layout ? slotsOf(layout).flatMap((slot) => cut.signs?.[0]?.text[slot]?.trim() || []) : [];
};

/** The words of theirs that are gone with their layout, or that it was another version. */
function wordsUnder(was: Meme, mine: Meme, theirs: Meme): Tie[] {
  // A new layout may put two lines in one place, or add a heading. Nobody wrote those just now.
  const seen = new Set([HEADING, ...[was, mine].flatMap(wordsOn).flatMap((words) => words.split("\n"))]);
  const lost = wordsOn(theirs).filter((words) => words.split("\n").some((line) => !seen.has(line)));
  return lost.length > 0 ? lost.map((words) => ({ mine: wordsOn(mine).join(" / "), theirs: words })) : [{ shot: true }];
}
