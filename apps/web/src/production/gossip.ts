/** What the studio talks about while film is threading. Dry, never about the wait, and never about him. */
export const GOSSIP: readonly string[] = [
  "The stunt meatball wants a second trailer.",
  "Craft services has run out of parmesan. Nobody is saying who.",
  "The boom operator has been in the shot since Tuesday.",
  "Wardrobe has let out the ladle again.",
  "The director of photography is lighting the breadsticks from below.",
  "Somebody told the linguine it was the lead.",
  "The foley team is hitting a lasagna with a smaller lasagna.",
  "Continuity has noticed the fork. Continuity is not happy.",
  "The gaffer says the sun is a union matter.",
  "The understudy is al dente and would like that noted.",
  "Two extras are in a relationship. Both are ravioli.",
  "The script supervisor has crossed out the word “just”.",
  "The dolly grip took the corner too fast. We lost a cannoli.",
  "The clapper has asked to be called a slate.",
  "Hair and makeup spent an hour on the angel hair.",
  "The best boy is, by most accounts, fine.",
  "The crane is up. Nobody remembers asking for a crane.",
  "Casting still thinks the orzo is too young for the part.",
  "The focus puller says it was meant to look like that.",
  "The caterer has notes on act two.",
  "The colorist has found a new red and won’t discuss it.",
  "The location manager has booked a kitchen that is also a boat.",
  "Props would like its colander back.",
  "The producer walked through, nodded, and took a meatball.",
  "The second unit went out for basil at noon.",
  "The sound mixer can hear the fridge. In the next building.",
  "The method actor has been simmering for six hours.",
  "The storyboard artist drew the sauce with too much confidence.",
  "The intern has labelled every cable “long one”.",
  "The projectionist says it will be ready when it is threaded.",
];

const EVERY_MS = 9_000;

/** A line for this take now. It moves on every few seconds, and two takes side by side say different things. */
export function gossipAt(id: string, now: number): string {
  let start = 0;
  for (const letter of id) start = (start * 31 + letter.charCodeAt(0)) % GOSSIP.length;
  // Stepping by 7 visits all thirty before one comes back.
  const step = Math.floor(now / EVERY_MS) * 7;
  return GOSSIP[(start + step) % GOSSIP.length] ?? "";
}
