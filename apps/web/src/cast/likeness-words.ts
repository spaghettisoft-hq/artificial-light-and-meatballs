import type { DataOf } from "../protocol";

export type Likeness = DataOf<"character">["likeness"];

/** What each status means, as the director would say it. Nothing where there is nobody to ask. */
export const LIKENESS: Record<Likeness, { label: string; means: string; tone: "quiet" | "attention" | "done" | "danger" }> = {
  fictional: { label: "Fictional", means: "", tone: "quiet" },
  consented: { label: "They agreed", means: "A real person who said yes to being shown.", tone: "done" },
  parodyPending: { label: "Needs your sign-off", means: "Parody of a real person. Fine to export; sign off when you want it marked.", tone: "attention" },
  parodySigned: { label: "Signed off", means: "You approved this likeness for public films.", tone: "done" },
  blocked: { label: "Do not use", means: "ALM refuses to generate or publish this person.", tone: "danger" },
};

export const LIKENESSES = Object.keys(LIKENESS) as Likeness[];
