import { useSelect } from "../store";
import { Button } from "../ui";

/** What to fix in a take on this computer, as its critic said it. */
export type PostFxTarget = { takeId: string; assetId: string; note: string; /** The first frame of it, and the first one after it. */ frames?: readonly [number, number] | undefined };

/**
 * Where the drawer of the ALM Post-FX Engine opens for one take. Everything it needs is in `target`, and whoever opens
 * it does nothing else. Until the drawer is here, this says so, and changes and spends nothing.
 */
export function PostFx({ target: { takeId, assetId, note, frames }, onClose }: { target: PostFxTarget; onClose: () => void }) {
  const number = useSelect((store) => store.get("take", takeId)?.data.number);
  const fps = useSelect((store) => store.get("asset", assetId)?.data.fps ?? 24);
  return (
    <section className="post-fx" aria-label={`Fix take ${number} here`}>
      <p>
        {note} {frames && <span className="data">{stretch(frames, fps)}</span>}
      </p>
      <p>The effects drawer isn’t in this version of ALM yet. The take stays as it is, and nothing was spent.</p>
      <Button look="quiet" onClick={onClose}>Close</Button>
    </section>
  );
}

/** "1.0 to 1.5 s" */
export const stretch = ([from, to]: readonly [number, number], fps: number): string => `${(from / fps).toFixed(1)} to ${(to / fps).toFixed(1)} s`;
