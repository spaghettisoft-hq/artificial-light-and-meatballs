import { Drawer } from "../cut/postfx/Drawer";
import { useSelect } from "../store";

/** What to fix in a take on this computer, as its critic said it. */
export type PostFxTarget = { takeId: string; assetId: string; note: string; /** The first frame of it, and the first one after it. */ frames?: readonly [number, number] | undefined };

type PostFxProps = { target: PostFxTarget; onClose: () => void; /** Asks for the price of another take. Not there in a private film. */ onAskPaid?: (() => void) | undefined };

/**
 * The effects for one take, the same ones as for a clip in Edit. Whoever opens it does nothing else. What comes out is another take
 * of the shot, and this one stays as it is.
 */
export function PostFx({ target: { takeId, assetId, note, frames }, onClose, onAskPaid }: PostFxProps) {
  const [projectId, shotId, number] = JSON.parse(
    useSelect((store) => {
      const take = store.get("take", takeId);
      return JSON.stringify([take?.projectId ?? null, take?.data.shotId ?? null, take?.data.number ?? null]);
    }),
  ) as [string | null, string | null, number | null];
  if (!projectId || !shotId) return null;
  return <Drawer target={{ projectId, assetId, name: `Take ${number}`, takeId, shotId, note, range: frames }} onClose={onClose} onAskPaid={onAskPaid} />;
}

/** "1.0 to 1.5 s" */
export const stretch = ([from, to]: readonly [number, number], fps: number): string => `${(from / fps).toFixed(1)} to ${(to / fps).toFixed(1)} s`;
