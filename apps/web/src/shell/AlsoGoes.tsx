/** What he can't see from the two versions: other words that the button takes away. They stay in the history. */
export function AlsoGoes({ button, words }: { button: string; words: readonly string[] }) {
  if (words.length === 0) return null;
  return <span className="also-goes">{`${button} also removes ${words.map((each) => `“${each}”`).join(" and ")}`}</span>;
}
