import type { ReactNode } from "react";
import { posterOf, stillOf } from "../media";
import type { EntityOf } from "../protocol";
import { useSelect } from "../store";
import { WholeWords } from "../ui";
import { inkOn } from "./ink";
import { useKitFace } from "./use-kit-face";

type FrontProps = {
  kit: EntityOf<"brand">;
  /** Its name, for him to change. */
  name: ReactNode;
  /** What stands above the name, such as its icon. */
  top?: ReactNode;
  line?: ReactNode;
  /** Another of its colors, for a campaign. Without it, its first. */
  ground?: string | undefined;
  small?: boolean;
};

/** The front of its book: the name in its own type, on its own color, with somebody of its cast. */
export function Front({ kit, name, top, line, ground, small = false }: FrontProps) {
  const { colors, fonts } = kit.data;
  const hex = ground ?? colors[0]?.hex;
  const face = useKitFace(fonts[0]);
  const picture = useSelect((store) => {
    // Somebody of its cast says more than a close-up of a nose.
    const faces = (kit.data.castIds ?? []).flatMap((id) => store.get("character", id)?.data.referenceAssetIds ?? []);
    const seen = [...faces, ...(kit.data.lookAssetIds ?? [])].flatMap((id) => store.get("asset", id) ?? []).find(({ data }) => posterOf(data));
    return seen && stillOf(seen.data);
  });
  return (
    <header className="kit-front" data-bare={hex ? undefined : ""} data-small={small ? "" : undefined} style={hex ? { backgroundColor: hex, color: inkOn(hex) } : undefined}>
      <div className="kit-front-words">
        {top}
        <h1 style={face}>
          <WholeWords>{name}</WholeWords>
        </h1>
        {line && <div className="kit-front-line">{line}</div>}
      </div>
      {hex && picture && !small && <img src={picture} alt="" draggable={false} />}
      {colors.length > 1 && (
        <ul aria-hidden="true">
          {colors.map(({ hex }, index) => (
            <li key={index} style={{ backgroundColor: hex }} />
          ))}
        </ul>
      )}
    </header>
  );
}
