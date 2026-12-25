import type { DataOf } from "../protocol";
import { DraftText } from "../shell/DraftText";
import { AskWord } from "../ui";
import { BareButton } from "../ui/Button";

export type ToneOf = NonNullable<DataOf<"brand">["tone"]>;
type Rating = NonNullable<ToneOf["rating"]>;
type Swearing = NonNullable<ToneOf["swearing"]>;

export const RATINGS: Record<Rating, string> = { G: "Everybody can watch", PG: "A grandma can watch, and may raise an eyebrow", "PG-13": "Not with small children in the room", R: "For grown-ups" };
export const SWEARING: Record<Swearing, { words: string; label: string }> = {
  none: { words: "Nobody swears", label: "Nobody swears" },
  bleeped: { words: "Swearing is bleeped", label: "It is bleeped" },
  free: { words: "Everybody swears as they like", label: "As they like" },
};

type ToneProps = {
  /** Names its fields on this device. */
  name: string;
  /** What is said here. */
  tone: ToneOf;
  /** What counts where nothing is said here, and who says so. */
  above?: { name: string; tone: ToneOf };
  readOnly: boolean;
  onChange: (label: string, tone: ToneOf) => void;
};

/** How far it may go: its certificate, and a sentence about the rest. */
export function Tone({ name, tone, above, readOnly, onChange }: ToneProps) {
  const usual = above?.tone ?? {};
  const rating = tone.rating ?? usual.rating;
  const swearing = tone.swearing ?? usual.swearing;
  const never = tone.never ?? usual.never ?? [];
  /** Says where a value is from, when it isn't from here. */
  const from = (field: keyof ToneOf) => above && tone[field] === undefined && usual[field] !== undefined && <small className="kit-from">From {above.name}</small>;
  const set = (label: string, update: { [K in keyof ToneOf]: ToneOf[K] | undefined }) => {
    // What says nothing isn't there, or it would hide the layer above.
    const next = Object.entries({ ...tone, ...update }).filter(([, value]) => value !== undefined && (!Array.isArray(value) || value.length > 0));
    onChange(label, Object.fromEntries(next));
  };
  const setNever = (next: readonly string[]) => set("Edit what is never shown", { never: [...new Set(next.filter(Boolean))] });
  return (
    <div className="kit-tone-in">
      <div className="kit-rating" role="group" aria-label="Rating">
        {(Object.keys(RATINGS) as Rating[])
          .filter((each) => !readOnly || each === rating)
          .map((each) => (
            <BareButton key={each} type="button" aria-pressed={rating === each} data-above={rating === each && !tone.rating ? "" : undefined} disabled={readOnly} data-tip={RATINGS[each]} onClick={() => set("Change the rating", { rating: tone.rating === each ? undefined : each })}>
              {each}
            </BareButton>
          ))}
      </div>
      <div className="kit-tone-words">
        {rating ? `${RATINGS[rating]}. ` : ""}
        {readOnly ? (
          swearing && SWEARING[swearing].words
        ) : (
          <AskWord
            text={swearing ? SWEARING[swearing].words : "Say whether anybody swears"}
            set={tone.swearing !== undefined}
            label="Swearing"
            items={[
              ...(Object.keys(SWEARING) as Swearing[]).map((each) => ({ id: each, label: SWEARING[each].label, checked: swearing === each, onSelect: () => set("Change the swearing", { swearing: each }) })),
              ...(above && tone.swearing ? [{ id: "above", label: `As in ${above.name}`, divide: true, onSelect: () => set("Change the swearing", { swearing: undefined }) }] : []),
            ]}
          />
        )}
        {(swearing || !readOnly) && "."} {from("rating") || from("swearing")}
      </div>
      {(never.length > 0 || !readOnly) && (
        <div className="kit-never">
          <h3>Never shown or said {from("never")}</h3>
          <ul>
            {never.map((each, index) => (
              <li key={each}>
                <DraftText name={`${name}.never.${index}`} label="Never shown or said" value={each} readOnly={readOnly} onFinish={(text) => setNever(never.with(index, text))} />
              </li>
            ))}
            {!readOnly && (
              <li className="kit-new">
                <DraftText adds name={`${name}.never.new`} label="Add something that is never shown" placeholder={never.length > 0 ? "Add another" : "Smoking, guns, a child crying"} value="" onFinish={(text) => setNever([...never, ...text.split(",").map((one) => one.trim())])} />
              </li>
            )}
          </ul>
        </div>
      )}
    </div>
  );
}
