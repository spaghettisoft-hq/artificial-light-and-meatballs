import { DraftText } from "../shell/DraftText";
import type { KitProps } from "./Kit";

type WordListProps = KitProps & { field: "claims" | "bannedWords"; title: string; adding: string; empty: string };

/** Things this brand may say, or never says. Clearing one takes it out. */
export function WordList({ kit, readOnly, write, field, title, adding, empty }: WordListProps) {
  const words = kit.data[field];
  const save = (next: readonly string[]) => write(field === "claims" ? "Edit approved claims" : "Edit banned words", { [field]: [...new Set(next.filter(Boolean))] });
  return (
    <section data-field={field} aria-labelledby={`kit-${field}`}>
      <h2 id={`kit-${field}`}>{title}</h2>
      <ul>
        {words.map((word, index) => (
          <li key={word}>
            <DraftText name={`kit.${kit.id}.${field}.${index}`} label={title} value={word} readOnly={readOnly} onFinish={(text) => save(words.with(index, text))} />
          </li>
        ))}
        {readOnly ? (
          words.length === 0 && <li className="kit-none">{empty}</li>
        ) : (
          <li className="kit-new">
            <DraftText adds name={`kit.${kit.id}.${field}.new`} label={adding} placeholder={adding} value="" onFinish={(text) => save([...words, text])} />
          </li>
        )}
      </ul>
    </section>
  );
}
