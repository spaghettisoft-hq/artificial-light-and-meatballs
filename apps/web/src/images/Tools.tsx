import type { ReactNode } from "react";
import { type Design, DESIGNS, type Piece, TEXTS, type TextSlot } from "../player/cards/design";
import { NEAREST } from "../player/cards/tones";
import { useSelect } from "../store";
import { BLACK, PLAIN, WHITE } from "../theme/paints";
import { Button, Slider } from "../ui";
import { BareButton } from "../ui/Button";
import { Plus, Trash2, Undo2 } from "../ui/icons";
import { Artwork } from "./Artwork";
import type { Selected } from "./Canvas";
import { type Colors, LARGE_TEXT, readableOn, SMALL_TEXT } from "./colors";
import { KitMenu } from "./KitMenu";
import { useLooks } from "./look";
import { MadePictures } from "./NewPicture";
import { cropFor, markFor, schemesOf } from "./options";
import { PictureSource } from "./PictureSource";
import { pictureUrlOf } from "./Artwork";
import { useKit } from "./use-kit";
import type { SwapPicture } from "./use-swap-picture";
import type { Version } from "./version";
import type { Edit } from "./versions";

/** Another layout starts fresh. Every piece goes where that layout wants it. */
const laidOut =
  (design: Design): Edit =>
  (now) => ({ ...now, design, places: {}, crop: cropFor(now.picture, design, now) });

type ToolsProps = {
  projectId: string;
  version: Version;
  selected: Selected;
  onEdit: (edit: Edit, label: string) => void;
  /** Shows an edit for as long as he holds a control, without saving it. */
  onHold: (edit: Edit | null) => void;
  onRemove: (piece: Piece) => void;
  onAdd: (slot: TextSlot) => void;
  swap: SwapPicture;
  /** The size he is on, when it can go by itself. */
  size?: { name: string; onRemove: () => void };
};

const ADD: Record<Exclude<TextSlot, "title">, string> = { line: "Second line", fine: "Small print" };
const DESIGN_NAMES: Record<Design, string> = { full: "Full picture", half: "Half and half", big: "Big words", framed: "Framed", duo: "Two colors" };

/** Only what fits what he has hold of. With nothing in hand, it is about the whole picture. */
export function Tools(props: ToolsProps) {
  const { selected } = props;
  const slot = TEXTS.find((each) => each === selected);
  const key = slot ? "text" : (selected ?? "all");
  return (
    <div className="tools" key={key}>
      {slot ? <TextTools {...props} slot={slot} /> : selected === "picture" ? <PictureTools {...props} /> : selected === "logo" ? <LogoTools {...props} /> : <AllTools {...props} />}
    </div>
  );
}

function Group({ title, end, children }: { title: string; end?: ReactNode; children: ReactNode }) {
  return (
    <section className="tool-group" aria-label={title}>
      <header>
        <h3>{title}</h3>
        {end}
      </header>
      {children}
    </section>
  );
}

/** The colors there are to paint with: the kit's, or the ones in the picture. */
function usePaints({ projectId, version }: ToolsProps) {
  const kit = useKit(projectId);
  const url = useSelect((store) => pictureUrlOf(store, version.picture?.id));
  const found = useLooks(url ? [url] : [])(url)?.colors;
  const hexes = kit.kit && kit.kit.data.colors.length > 1 ? kit.kit.data.colors.map(({ hex }) => hex) : (found ?? PLAIN);
  const schemes = schemesOf({ found, kit: kit.kit && { colors: kit.kit.data.colors.map(({ hex }) => hex), claims: [] } });
  return { kit, hexes, schemes };
}

function AllTools(props: ToolsProps) {
  const { projectId, version, onEdit, onAdd, swap, size } = props;
  const { kit, schemes } = usePaints(props);
  const isMoved = Object.keys(version.places).length > 0;
  const paint = (colors: Colors) =>
    onEdit((now) => {
      const mark = now.mark && (markFor(kit.marks, colors.ground) ?? now.mark);
      return { ...now, colors, inks: {}, ...(mark && { mark }) };
    }, "Change the colors");
  const mark = markFor(kit.marks, version.colors.ground) ?? kit.marks[0];
  return (
    <>
      <MadePictures projectId={projectId} currentId={version.picture?.id} onUse={swap.asset} />
      <Group title="Layout">
        <div className="layouts">
          {DESIGNS.map((design) => (
            <BareButton
              key={design}
              type="button"
              aria-label={DESIGN_NAMES[design]}
              aria-pressed={design === version.design}
              data-tip={DESIGN_NAMES[design]}
              style={{ "--ratio": version.width / version.height }}
              onClick={() => onEdit(laidOut(design), `Lay it out as “${DESIGN_NAMES[design]}”`)}
            >
              <Artwork version={laidOut(design)(version)} />
            </BareButton>
          ))}
        </div>
        {isMoved && (
          <Button look="quiet" icon={<Undo2 />} onClick={() => onEdit((now) => ({ ...now, places: {} }), "Put everything back in place")}>
            Put everything back in place
          </Button>
        )}
      </Group>
      <Group title="Colors" end={<KitMenu choice={kit} />}>
        <div className="swatches">
          {schemes.map((colors) => (
            <BareButton
              key={colors.ground}
              type="button"
              className="swatch swatch-scheme"
              aria-label={`Colors on ${colors.ground}`}
              aria-pressed={colors.ground.toLowerCase() === version.colors.ground.toLowerCase()}
              style={{ "--ground": colors.ground, "--mark": colors.accent, "--ink": colors.ink }}
              onClick={() => paint(colors)}
            />
          ))}
        </div>
      </Group>
      <div className="tool-adds">
        {(["line", "fine"] as const)
          .filter((slot) => !version.words[slot])
          .map((slot) => (
            <Button key={slot} look="quiet" icon={<Plus />} onClick={() => onAdd(slot)}>
              {ADD[slot]}
            </Button>
          ))}
        {!version.mark && mark && (
          <Button look="quiet" icon={<Plus />} onClick={() => onEdit((now) => ({ ...now, mark }), "Add the logo")}>
            Logo
          </Button>
        )}
        {!version.picture && <PictureSource projectId={projectId} size={version} label="Picture" icon={<Plus />} onAsset={swap.asset} onFrame={swap.frame} />}
        {size && (
          <Button look="quiet" icon={<Trash2 />} onClick={size.onRemove}>
            Remove {size.name}
          </Button>
        )}
      </div>
    </>
  );
}

function TextTools(props: ToolsProps & { slot: TextSlot }) {
  const { version, slot, onEdit, onRemove } = props;
  const { kit, hexes } = usePaints(props);
  const { colors, inks, picture } = version;
  // Over a picture, enough of the ground comes up under any color. On a flat one, only these read.
  const least = slot === "title" ? LARGE_TEXT : SMALL_TEXT;
  const isOverPicture = picture !== undefined && (version.design === "full" || version.design === "duo");
  const choices = [...new Set([...(isOverPicture ? hexes : readableOn(colors.ground, [...hexes, WHITE, BLACK], least))].map((hex) => hex.toLowerCase()))];
  const claims = slot === "fine" ? [] : (kit.kit?.data.claims ?? []).filter((claim) => claim !== version.words[slot]).slice(0, 4);
  const ink = (hex: string | undefined) =>
    onEdit((now) => {
      const { [slot]: _old, ...others } = now.inks;
      return { ...now, inks: hex ? { ...others, [slot]: hex } : others };
    }, "Change the color");
  return (
    <>
      <Group title="Color">
        <div className="swatches">
          <BareButton
            type="button"
            className="swatch swatch-auto"
            aria-label="Whatever reads best"
            aria-pressed={inks[slot] === undefined}
            data-tip="Whatever reads best"
            style={{ "--ground": colors.ink, "--ink": colors.ground }}
            onClick={() => ink(undefined)}
          />
          {choices.map((hex) => (
            <BareButton
              key={hex}
              type="button"
              className="swatch"
              aria-label={hex}
              aria-pressed={inks[slot]?.toLowerCase() === hex}
              style={{ "--ground": hex }}
              onClick={() => ink(hex)}
            />
          ))}
        </div>
      </Group>
      {claims.length > 0 && kit.kit && (
        <Group title={`Approved by ${kit.kit.data.name}`}>
          <ul className="claims">
            {claims.map((claim) => (
              <li key={claim}>
                <BareButton type="button" onClick={() => onEdit((now) => ({ ...now, words: { ...now.words, [slot]: claim } }), "Use an approved line")}>
                  {claim}
                </BareButton>
              </li>
            ))}
          </ul>
        </Group>
      )}
      {slot !== "title" && (
        <div className="tool-adds">
          <Button look="quiet" icon={<Trash2 />} onClick={() => onRemove(slot)}>
            Take it off
          </Button>
        </div>
      )}
    </>
  );
}

function PictureTools({ projectId, version, onEdit, onHold, swap }: ToolsProps) {
  const { crop } = version;
  const zoomTo = (zoom: number): Edit => (now) => ({ ...now, crop: { ...now.crop, zoom } });
  /** One step for Cmd+Z, however long he plays with it. */
  const done = () => {
    onHold(null);
    onEdit(zoomTo(crop.zoom), "Zoom the picture");
  };
  return (
    <>
      <MadePictures projectId={projectId} currentId={version.picture?.id} onUse={swap.asset} />
      <Group title="Zoom">
        <div onPointerUp={done} onKeyUp={done}>
          <Slider label="Zoom" min={1} max={NEAREST / 2} step={0.01} value={crop.zoom} format={(value) => `${Math.round(value * 100)}%`} onChange={(zoom) => onHold(zoomTo(zoom))} />
        </div>
      </Group>
      <div className="tool-adds">
        <PictureSource projectId={projectId} size={version} label="Another picture" onAsset={swap.asset} onFrame={swap.frame} />
        <Button
          look="quiet"
          icon={<Trash2 />}
          onClick={swap.clear}
        >
          Take it off
        </Button>
      </div>
    </>
  );
}

function LogoTools({ projectId, version, onEdit, onRemove }: ToolsProps) {
  const { marks } = useKit(projectId);
  return (
    <>
      {marks.length > 1 && (
        <Group title="Logo">
          <div className="marks">
            {marks.map((mark) => (
              <BareButton key={mark.id} type="button" aria-label="This logo" aria-pressed={mark.id === version.mark?.id} style={{ "--ground": version.colors.ground }} onClick={() => onEdit((now) => ({ ...now, mark }), "Change the logo")}>
                <Mark id={mark.id} />
              </BareButton>
            ))}
          </div>
        </Group>
      )}
      <div className="tool-adds">
        <Button look="quiet" icon={<Trash2 />} onClick={() => onRemove("logo")}>
          Take it off
        </Button>
      </div>
    </>
  );
}

function Mark({ id }: { id: string }) {
  const url = useSelect((store) => pictureUrlOf(store, id));
  return url ? <img src={url} alt="" draggable={false} /> : null;
}
