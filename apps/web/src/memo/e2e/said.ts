/** What the scratch voice says, one phrase at a time. */
export const SAID = [
  "I have an idea for the whistle stop.",
  "A man is talking to his fridge.",
  "And the fridge says, over and out.",
] as const;

/** The same with pauses in the middle of a thought, and one inside of a word, for macOS's own `say`. */
export const PAUSED = [
  "This doesn't look like Elon at all. [[slnc 700]] Make sure we ree [[slnc 750]] do this after we create his new [[slnc 750]] puppet style.",
  "It looks more scared [[slnc 1300]] than surprised.",
  "He is in the kitchen. [[slnc 1000]] This lamp has to be [[slnc 900]] much brighter.",
] as const;

/** What ALM itself says in a film, in another voice. */
export const ALM_SAYS =
  "The printer took the day off, and nobody noticed until Thursday. By then the coffee machine had asked for a raise, and the lamp in the corner was writing its memoirs. Everybody was very busy, and nothing at all was printed. Then the telephone rang, and it was the printer, who wanted to come back.";
