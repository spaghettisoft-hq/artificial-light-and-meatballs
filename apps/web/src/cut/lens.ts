export type Lens = "picture" | "sound" | "words" | "review";

export const LENSES: readonly { value: Lens; label: string }[] = [
  { value: "picture", label: "Picture" },
  { value: "sound", label: "Sound" },
  { value: "words", label: "Captions" },
  { value: "review", label: "Review" },
];

/** Cutting needs a wider strip than a thumb leaves, so on a phone he watches, switches scores and says what is wrong. */
export const lensesOn = (isPhone: boolean): typeof LENSES => (isPhone ? LENSES.filter(({ value }) => value === "sound" || value === "review") : LENSES);

/** The lens that the address asks for. Review has views of its own: comparing two cuts, and every note so far. */
export function lensIn(view: string | undefined, isPhone: boolean): Lens {
  if (view === "review" || view === "compare" || view === "log") return "review";
  if (isPhone || view === "sound") return "sound";
  return view === "words" ? "words" : "picture";
}
