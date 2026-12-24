import { DraftText } from "../shell/DraftText";
import { IconButton } from "../ui";
import { X } from "../ui/icons";
import { useKitFont } from "./fonts";
import type { KitProps } from "./Kit";

/** Each typeface saying something, in itself. */
export function Type({ kit, readOnly, write }: KitProps) {
  const { fonts, claims, endCards, name } = kit.data;
  // Its own words where it has them. A specimen that says "quick brown fox" tells nobody anything.
  const lines = [...endCards.flatMap((card) => ("text" in card ? card.text : [])), ...claims, name || "Artificial Light and Meatballs"];
  return (
    <section className="kit-type" aria-labelledby="kit-type">
      <h2 id="kit-type">Type</h2>
      <ul>
        {fonts.map((font, index) => (
          <li key={font}>
            <Specimen font={font} line={lines[index % lines.length] ?? font} />
            {!readOnly && <IconButton label={`Take out ${font}`} icon={<X />} onClick={() => write("Take out a font", { fonts: fonts.filter((each) => each !== font) })} />}
          </li>
        ))}
        {!readOnly && (
          <li className="kit-new">
            <DraftText adds name={`kit.${kit.id}.font`} label="Add a font" placeholder="Add a font by name" value="" onFinish={(font) => write("Add a font", { fonts: [...new Set([...fonts, font])] })} />
          </li>
        )}
      </ul>
    </section>
  );
}

function Specimen({ font, line }: { font: string; line: string }) {
  const family = useKitFont(font);
  return (
    <div className="specimen" data-missing={family === null ? "" : undefined}>
      {family !== null && (
        <p className="specimen-line" style={family ? { fontFamily: `"${family}"` } : undefined}>
          {line}
        </p>
      )}
      <p className="specimen-name">
        <b>{font}</b>
        {family === null ? (
          <span>Not here yet. Drop its file in the library and it will be set in itself.</span>
        ) : (
          <span style={family ? { fontFamily: `"${family}"` } : undefined}>ABCDEFGHIJKLMNOPQRSTUVWXYZ abcdefghijklmnopqrstuvwxyz 0123456789</span>
        )}
      </p>
    </div>
  );
}
