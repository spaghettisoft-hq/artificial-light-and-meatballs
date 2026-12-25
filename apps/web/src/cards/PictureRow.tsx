import "./picture-row.css";
import { stillOf } from "../media";
import { type Store, useIncoming, useStore } from "../store";
import { BareButton } from "../ui/Button";
import { X } from "../ui/icons";

/** The pictures he put with what he says. They are here before the studio has them. */
export function PictureRow({ all, onTakeOff }: { all: readonly { id?: string; assetId?: string | undefined }[]; onTakeOff: ((id: string) => void) | undefined }) {
  const store = useStore();
  const coming = useIncoming();
  if (all.length === 0) return null;
  return (
    <ul className="card-pictures" aria-label="Your pictures">
      {all.map(({ id, assetId }, index) => {
        const src = coming.find(({ goal }) => goal.to === "note" && goal.id === id)?.picture ?? pictureOf(store, assetId);
        const image = src ? <img src={src} alt={`Picture ${index + 1}`} draggable={false} /> : <span />;
        return <li key={id ?? assetId}>{id && onTakeOff ? <BareButton type="button" aria-label={`Take off picture ${index + 1}`} onClick={() => onTakeOff(id)}>{image}<X /></BareButton> : image}</li>;
      })}
    </ul>
  );
}

function pictureOf(store: Store, assetId: string | undefined): string | undefined {
  const asset = store.get("asset", assetId)?.data;
  return (assetId && store.uploads.localPicture(assetId)) || (asset && stillOf(asset)) || undefined;
}
