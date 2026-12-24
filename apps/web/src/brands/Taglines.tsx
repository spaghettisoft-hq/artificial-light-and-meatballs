import type { EntityOf } from "../protocol";
import { DraftText } from "../shell/DraftText";
import { inkOn } from "./ink";
import { useKitFace } from "./use-kit-face";

type TaglinesProps = {
  name: string;
  /** Whose type and colors they are set in. */
  kit: EntityOf<"brand">;
  lines: readonly string[];
  readOnly: boolean;
  onChange: (label: string, lines: string[]) => void;
};

/** Each of its lines as a poster, in its own type and on its own colors. */
export function Taglines({ name, kit, lines, readOnly, onChange }: TaglinesProps) {
  const { colors, fonts } = kit.data;
  const face = useKitFace(fonts[0]);
  const save = (next: readonly string[]) => onChange("Edit the taglines", [...new Set(next.map((line) => line.trim()).filter(Boolean))]);
  return (
    <ul className="kit-posters">
      {lines.map((line, index) => {
        const hex = colors[index % Math.max(1, colors.length)]?.hex;
        return (
          <li key={line} style={{ ...face, ...(hex && { backgroundColor: hex, color: inkOn(hex) }) }}>
            <DraftText name={`${name}.tagline.${index}`} label="Tagline" value={line} readOnly={readOnly} onFinish={(text) => save(lines.with(index, text))} />
          </li>
        );
      })}
      {!readOnly && (
        <li className="kit-poster-new">
          <DraftText adds name={`${name}.tagline.new`} label="Add a tagline" placeholder={lines.length > 0 ? "Another one" : "The line it is known by"} value="" onFinish={(text) => save([...lines, text])} />
        </li>
      )}
    </ul>
  );
}
