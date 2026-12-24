import { LiveCard } from "../artboard/LiveCard";
import { fullOf } from "../media";
import type { CardFiles } from "../player";
import type { TextSlot } from "../player/cards/design";
import { type Store, useSelect, useStore } from "../store";
import { useFace } from "./faces";
import { cardOf, type Version } from "./version";

type ArtworkProps = {
  version: Version;
  /** A picture that the studio doesn't have yet. */
  pictureUrl?: string | undefined;
  /** The lines he may type on, and what each says while it is empty. */
  hints?: Partial<Record<TextSlot, string>>;
  /** Changes when he asked for other words himself, such as with undo. */
  asked?: string;
  onWords?: (slot: string, words: string, base: string) => void;
  onLeave?: () => void;
};

/** The address of a stored picture. One added in this session is already here, so it shows from memory. */
export function pictureUrlOf(store: Store, id: string | undefined): string | undefined {
  const asset = store.get("asset", id);
  return asset && (store.uploads.localPicture(asset.id) ?? fullOf(asset.data) ?? undefined);
}

/** One version, drawn by the same card that makes the file. */
export function Artwork({ version, pictureUrl, hints, asked, onWords, onLeave }: ArtworkProps) {
  const store = useStore();
  const { picture, mark, face } = version;
  const stored = useSelect((each) => pictureUrlOf(each, picture?.id));
  const logo = useSelect((each) => pictureUrlOf(each, mark?.id));
  const isReady = useFace(face, useSelect((each) => each.get("asset", face?.fileId)));
  const background = stored ?? pictureUrl;
  const files: CardFiles = { ...(background && { background }), ...(logo && { logo }) };
  const { template, text } = cardOf(version);
  // Until its typeface is here, it is set in ALM's own. Then it is set again.
  const { face: _waiting, ...plain } = text;
  return (
    <LiveCard
      // Another shape is another layout, even when nothing on the card changed.
      key={version.width / version.height}
      card={{ template, text: isReady ? text : plain }}
      files={files}
      {...(hints && { hints })}
      {...(asked !== undefined && { asked })}
      {...(onWords && { onWords })}
      {...(onLeave && { onLeave })}
      onTyping={() => store.endBurst()}
    />
  );
}
