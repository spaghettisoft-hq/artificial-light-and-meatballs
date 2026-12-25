import { useRef } from "react";
import { useArrange } from "../motion";
import { useStore } from "../store";
import { Button } from "../ui";
import { BareButton } from "../ui/Button";
import { Copy } from "../ui/icons";
import { Artwork } from "./Artwork";
import { layOut } from "./lay-out";
import { SIZES, sizeOf } from "./sizes";
import { addSizes, type Made } from "./versions";

type SizeStripProps = { head: Made; sizes: readonly Made[]; currentId: string; onShow: (id: string) => void };

/** One version in every shape, to scale. One click makes the set. */
export function SizeStrip({ head, sizes, currentId, onShow }: SizeStripProps) {
  const store = useStore();
  const row = useRef<HTMLDivElement>(null);
  // Every size belongs to the first one. When that one is gone, no more can join.
  const missing = head.cut.data.versionOf ? [] : SIZES.filter(({ width, height }) => !sizes.some(({ version }) => version.width === width && version.height === height));
  useArrange(row, sizes.map(({ cut }) => cut.id).join());
  const make = async () => addSizes(store, head, await Promise.all(missing.map((size) => layOut(store, head.version, size))));
  return (
    <div className="sizes" ref={row}>
      {sizes.length > 1 &&
        sizes.map(({ cut, version }) => {
          const { name = `${version.width} × ${version.height}`, shape = "" } = sizeOf(version) ?? {};
          return (
            <BareButton key={cut.id} type="button" className="size" data-arrange={cut.id} aria-current={cut.id === currentId ? "true" : undefined} aria-label={`${name}, ${shape}`} onClick={() => onShow(cut.id)}>
              <span style={{ "--ratio": version.width / version.height }}>
                <Artwork version={version} />
              </span>
              <b>{name}</b>
            </BareButton>
          );
        })}
      {missing.length > 0 && (
        <Button icon={<Copy />} onClick={() => void make()}>
          {sizes.length > 1 ? "Make the rest" : "Make every size"}
        </Button>
      )}
    </div>
  );
}
