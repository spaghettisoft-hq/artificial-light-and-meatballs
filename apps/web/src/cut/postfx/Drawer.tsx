import "./postfx.css";
import { useEffect, useRef, useState } from "react";
import { isGoing } from "../../crew/jobs";
import { downloadUrl, fullOf } from "../../media";
import type { FxPreview, FxRegion } from "../../protocol";
import { inCorner } from "../../splicey/ground";
import { same, useEntity, useSelect, useStore } from "../../store";
import { Button, IconButton, Slider, Timecode } from "../../ui";
import { X } from "../../ui/icons";
import { does } from "../../ui/is";
import { Effects, START_PIN } from "./Effects";
import { cornersAt, type Draft, draftKey, type EffectType, firstFor, keepDraft, orderOf, type Range, readDraft, settingOf, toggled, turned, whyNot, withPin } from "./fix";
import { fix, type Fix, refOf, useFixes } from "./fixes";
import { Handles } from "./Handles";
import { Preview } from "./Preview";

export type FixTarget = {
  projectId: string;
  assetId: string;
  /** Such as "Take 2". */
  name: string;
  takeId?: string | undefined;
  shotId?: string | undefined;
  cutId?: string | undefined;
  sectionId?: string | undefined;
  /** What there is to fix, in the critic's words. */
  note?: string | undefined;
  /** Where that is, or which part of the clip the cut shows. */
  range?: Range | undefined;
  /** The frame he was looking at. */
  frame?: number | undefined;
};

type DrawerProps = {
  target: FixTarget;
  onClose: () => void;
  /** Asks for the price of a new take, and buys nothing. Not there where nobody outside may be asked. */
  onAskPaid?: (() => void) | undefined;
};

const CORNERS = ["Top left corner", "Top right corner", "Bottom right corner", "Bottom left corner"];
const ENDS = ["Top left of where it is", "Bottom right of where it is"];
const SMALLEST = 0.04;

/**
 * Effects for one clip, beside whatever he is doing. It works out one frame while he turns something, and the worker does all of
 * them once he says so. Nothing here changes the take or the cut in place, and nothing here can spend anything.
 */
export function Drawer({ target, onClose, onAskPaid }: DrawerProps) {
  const store = useStore();
  const { projectId, assetId, note = "", name } = target;
  const key = draftKey(target);
  const asset = useEntity("asset", assetId)?.data;
  const fps = asset?.fps ?? 24;
  const frames = asset?.media === "video" ? (asset.frames ?? 1) : 1;
  const [draft, setDraft] = useState<Draft>(() => readDraft(key) ?? startOf(note, target.range));
  const [frame, setFrame] = useState(() => Math.max(0, target.frame ?? target.range?.[0] ?? 0));
  const [open, setOpen] = useState<EffectType | undefined>(() => draft.settings.at(-1)?.type);
  const box = useRef<HTMLElement>(null);
  const fixes = useFixes(projectId, assetId);
  const takes = useSelect((each) => each.list("take", projectId).filter(({ data }) => target.shotId !== undefined && data.shotId === target.shotId && data.assetId && data.assetId !== assetId && each.get("asset", data.assetId)?.data.media === "video"), same);
  const [other, art] = [useEntity("asset", settingOf(draft, "blend")?.over || undefined)?.data, useEntity("asset", settingOf(draft, "logoRepair")?.assetId || undefined)?.data];
  useEffect(() => box.current?.focus({ preventScroll: true }), []);
  if (!asset) return null;

  const change = (next: Draft): void => {
    setDraft(next);
    keepDraft(key, next);
  };
  const why = whyNot(draft, frames);
  const isBusy = isGoing(fixes.at(-1)?.work);
  const send = (preview?: Exclude<FxPreview, "normal">): void => void fix(store, projectId, orderOf(draft, target, refOf(fixes), preview));
  const [from, to] = draft.range ?? [0, frames];
  const setRange = (next: Range): void => {
    change({ ...draft, range: next[0] === 0 && next[1] === frames ? undefined : next });
    setFrame((now) => Math.min(next[1] - 1, Math.max(next[0], now)));
  };
  const isClip = frames > 1;
  return (
    <aside className="fx-drawer" ref={box} tabIndex={-1} aria-label={`Fix ${name.toLowerCase()} here`} onKeyDown={(event) => { if (event.key === "Escape") { event.stopPropagation(); onClose(); } }}>
      <header>
        <h2>Fix {name.toLowerCase()} with effects</h2>
        <IconButton label="Close the effects" keys="escape" icon={<X />} onClick={onClose} />
      </header>
      {note && <p>{note}</p>}
      <Preview asset={asset} other={other} art={art} draft={draft} frame={Math.min(frame, frames - 1)} fps={fps}>
        <OnPicture draft={draft} open={open} frame={frame} onChange={change} />
      </Preview>
      {isClip && (
        <div className="fx-frames">
          <Row label="Frame" value={Math.min(frame, frames - 1)} max={frames - 1} fps={fps} onChange={setFrame} />
          <Row label="Effects from" value={from} max={to - 1} fps={fps} onChange={(value) => setRange([value, to])} />
          <Row label="Effects until" value={to - 1} min={from} max={frames - 1} fps={fps} onChange={(value) => setRange([from, value + 1])} />
          {draft.range && <Button look="quiet" onClick={() => setRange([0, frames])}>All of it</Button>}
        </div>
      )}
      <Effects draft={draft} projectId={projectId} frame={frame} takes={takes} open={open} onOpen={setOpen} onFrame={setFrame} onChange={change} />
      <News fixes={fixes} fps={fps} isInCut={target.sectionId !== undefined} onFrame={(at) => { setOpen("logoRepair"); setFrame(at); }} />
      {onAskPaid && (
        <div className="fx-paid">
          <p className="fx-hint">{takes.length > 0 ? "“Part of another take” puts only the part you mark over this clip, and leaves the rest as it is." : "Not something that effects can fix? Have it made again, and then put only the part you mark over this clip."}</p>
          <Button look="quiet" aria-haspopup="dialog" onClick={onAskPaid} {...does("Asks what one new take costs and shows it, with what would be sent. Nothing is bought until the director approves that", { cost: "unknown" })}>
            Ask Paid AI with Matte
          </Button>
        </div>
      )}
      <footer ref={inCorner}>
        {why && draft.settings.length > 0 && <p className="fx-hint">{why}</p>}
        <Button look="primary" disabled={why !== undefined || isBusy} onClick={() => send()} {...does("Puts these effects on a copy on this computer, for nothing. This one stays as it is, and one undo takes the new one out of the cut again")}>
          Apply as New Version ($0)
        </Button>
        {isClip && (
          <div className="fx-exports">
            <Button look="quiet" disabled={why !== undefined || isBusy} onClick={() => send("splitWipe")} {...does("Makes a clip to look at, with before and after on the two sides of a line that moves. It costs nothing, and the film doesn’t get it")}>
              Export split-wipe
            </Button>
            <Button look="quiet" disabled={why !== undefined || isBusy} onClick={() => send("slowMo")} {...does("Makes a clip to look at, with only these frames at half their speed. It costs nothing, and the film doesn’t get it")}>
              Export 0.5× slow-mo review
            </Button>
          </div>
        )}
      </footer>
    </aside>
  );
}

const startOf = (note: string, range: Range | undefined): Draft => (note ? toggled({ settings: [], range }, firstFor(note)) : { settings: [], range });

function Row({ label, value, min = 0, max, fps, onChange }: { label: string; value: number; min?: number; max: number; fps: number; onChange: (value: number) => void }) {
  return (
    <div className="fx-row">
      <span aria-hidden="true">{label}</span>
      <Slider label={label} value={value} min={min} max={max} format={(frame) => `Frame ${frame + 1}`} onChange={onChange} />
      <Timecode frame={value} fps={fps} />
    </div>
  );
}

/** What he can take hold of on the picture: the corners of a logo, or the place of an effect. */
function OnPicture({ draft, open, frame, onChange }: { draft: Draft; open: EffectType | undefined; frame: number; onChange: (draft: Draft) => void }) {
  const setting = open && settingOf(draft, open);
  if (setting?.type === "logoRepair") {
    const corners = cornersAt(setting.pins, frame) ?? START_PIN;
    const move = (index: number, spot: [number, number]): void => onChange(turned(draft, "logoRepair", { pins: withPin(setting.pins, { frame, corners: corners.map((one, at) => (at === index ? spot : one)) as typeof corners }) }));
    return <Handles spots={corners} names={CORNERS} outline={corners} isGuess={!setting.pins.some((pin) => pin.frame === frame)} onMove={move} />;
  }
  const region = setting && "region" in setting ? setting.region : undefined;
  if (!region || !open) return null;
  const { x, y, w, h } = region;
  const [right, bottom] = [x + w, y + h];
  const move = (index: number, [nx, ny]: [number, number]): void => onChange(turned(draft, open, { region: index === 0 ? between(Math.min(nx, right - SMALLEST), Math.min(ny, bottom - SMALLEST), right, bottom) : between(x, y, Math.max(nx, x + SMALLEST), Math.max(ny, y + SMALLEST)) }));
  return <Handles spots={[[x, y], [right, bottom]]} names={ENDS} outline={[[x, y], [right, y], [right, bottom], [x, bottom]]} onMove={move} />;
}

/** A part of the picture that never reaches past its edge, however the sums are rounded. */
export function between(left: number, top: number, right: number, bottom: number): FxRegion {
  const round = (value: number): number => Math.min(1, Math.max(0, Math.round(value * 1000) / 1000));
  const [x, y] = [round(left), round(top)];
  const [w, h] = [Math.floor((round(right) - x) * 1000 + 0.001) / 1000, Math.floor((round(bottom) - y) * 1000 + 0.001) / 1000];
  return { x, y, w: x + w > 1 ? 1 - x : w, h: y + h > 1 ? 1 - y : h };
}

/** Frames next to each other as one stretch. */
export function stretches(frames: readonly number[]): [first: number, last: number][] {
  const found: [number, number][] = [];
  for (const frame of frames) {
    const last = found.at(-1);
    if (last && frame === last[1] + 1) last[1] = frame;
    else found.push([frame, frame]);
  }
  return found;
}

/** What became of the last ones. */
function News({ fixes, fps, isInCut, onFrame }: { fixes: readonly Fix[]; fps: number; isInCut: boolean; onFrame: (frame: number) => void }) {
  const last = fixes.at(-1);
  const review = fixes.findLast(({ result }) => result?.previewAssetId)?.result?.previewAssetId;
  return (
    <>
      {last && <Last fix={last} fps={fps} isInCut={isInCut} onFrame={onFrame} />}
      {review && <Review assetId={review} />}
    </>
  );
}

function Last({ fix: { work, result }, fps, isInCut, onFrame }: { fix: Fix; fps: number; isInCut: boolean; onFrame: (frame: number) => void }) {
  const number = useSelect((store) => store.get("take", result?.newTakeId)?.data.number);
  if (isGoing(work)) {
    return (
      <p className="fx-news" role="status">
        {work.progress?.message ?? "Next in line"} <span className="data">{Math.round((work.progress?.fraction ?? 0) * 100)}%</span>
      </p>
    );
  }
  if (work.status === "failed") return <p className="fx-news" role="status">{work.error ?? "That didn’t work. Try it again."}</p>;
  if (result?.lowConfidenceFrames) {
    const lost = stretches(result.lowConfidenceFrames);
    return (
      <div className="fx-news" role="alert">
        <p>ALM lost the logo in {result.lowConfidenceFrames.length === 1 ? "a frame" : `${result.lowConfidenceFrames.length} frames`}, so nothing was made. Go there and pin it, or leave those frames out.</p>
        <ul className="fx-lost" aria-label="Where the logo was lost">
          {lost.slice(0, 12).map(([first, end]) => (
            <li key={first}>
              <Button look="quiet" onClick={() => onFrame(Math.floor((first + end) / 2))}>
                {first === end ? `Frame ${first + 1}` : `Frames ${first + 1} to ${end + 1}`} <Timecode frame={first} fps={fps} />
              </Button>
            </li>
          ))}
        </ul>
        {lost.length > 12 && <p className="fx-hint">And {lost.length - 12} more.</p>}
      </div>
    );
  }
  if (!result?.assetId || result.previewAssetId) return null;
  return (
    <p className="fx-news" role="status">
      {number ? `Take ${number} is here, beside this one.` : isInCut ? "It is on its way into the cut." : "The new version is in the library."}
      {result.usedCpuFallback && " It was made without the graphics card. It looks the same and takes longer."}
    </p>
  );
}

/** A clip that is only there to look at. */
function Review({ assetId }: { assetId: string }) {
  const asset = useEntity("asset", assetId)?.data;
  const [url, file] = [asset && fullOf(asset), asset && downloadUrl(asset)];
  if (!asset || !url) return null;
  return (
    <figure className="fx-review">
      <video src={url} controls muted loop playsInline aria-label="The clip to look at" />
      {file && <a className="link" href={file} download={asset.name}>Save it</a>}
    </figure>
  );
}
