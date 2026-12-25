import { useCallback, useEffect, useRef, useState } from "react";
import { useDropTarget } from "../media";
import { useStore } from "../store";
import { Button, Popover } from "../ui";
import { BareButton } from "../ui/Button";
import { addressIn, sendForIcon, setOwnIcon, takeIconAway, useSearch } from "./icon";
import { ProductMark } from "./Mark";
import type { Product } from "./products";

export const isPicture = (file: File | undefined): file is File => file?.type.startsWith("image/") ?? false;

/** Pasting a picture anywhere on the page. In a field, only words are words. */
export function usePastedPicture(onPicture: (file: File) => void, isOn = true): void {
  const latest = useRef(onPicture);
  useEffect(() => {
    latest.current = onPicture;
  });
  useEffect(() => {
    if (!isOn) return undefined;
    const paste = (event: ClipboardEvent) => {
      const file = [...(event.clipboardData?.files ?? [])].find(isPicture);
      if (!file) return;
      event.preventDefault();
      latest.current(file);
    };
    document.addEventListener("paste", paste);
    return () => document.removeEventListener("paste", paste);
  }, [isOn]);
}

/** A button that asks this device for a picture. */
export function ChoosePicture({ label, onPicture }: { label: string; onPicture: (file: File) => void }) {
  const files = useRef<HTMLInputElement>(null);
  return (
    <>
      <Button look="quiet" onClick={() => files.current?.click()}>
        {label}
      </Button>
      <input
        ref={files}
        type="file"
        accept="image/*"
        hidden
        aria-label={label}
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = "";
          if (isPicture(file)) onPicture(file);
        }}
      />
    </>
  );
}

/** A product's logo on its own page. A press changes it, and a picture can be dropped on it. */
export function IconCard({ product }: { product: Product }) {
  const store = useStore();
  const { id } = product.kit;
  const [isOpen, setOpen] = useState(false);
  const [address, setAddress] = useState("");
  const button = useRef<HTMLButtonElement>(null);
  const close = useCallback(() => setOpen(false), []);
  const { isLooking, problem } = useSearch(product);
  const url = addressIn(address);
  const use = (file: File) => {
    setOwnIcon(store, id, file);
    setOpen(false);
  };
  const { over, target } = useDropTarget(({ files }) => {
    const file = files.find(isPicture);
    if (file) use(file);
  }, "files");
  usePastedPicture(use, isOpen);
  return (
    <>
      <BareButton
        ref={button}
        type="button"
        className="icon-card"
        aria-label={`Change the logo of ${product.name}`}
        aria-haspopup="dialog"
        aria-expanded={isOpen}
        data-tip="Change the logo"
        data-looking={isLooking ? "" : undefined}
        data-over={over ? "" : undefined}
        onClick={() => setOpen((was) => !was)}
        {...target}
      >
        <ProductMark product={product} />
      </BareButton>
      <Popover open={isOpen} onClose={close} anchor={button} label="The logo" className="icon-popover">
        <form
          onSubmit={(event) => {
            event.preventDefault();
            if (!url) return;
            void sendForIcon(store, id, url);
            setAddress("");
            setOpen(false);
          }}
        >
          <input type="text" inputMode="url" autoComplete="off" spellCheck={false} aria-label="Its web address" placeholder="Its web address" value={address} onChange={(event) => setAddress(event.target.value)} />
          <Button type="submit" look="primary" disabled={!url}>
            Get its logo
          </Button>
        </form>
        <p>{problem ?? "Or paste a picture, or drop one on the logo."}</p>
        <div>
          <ChoosePicture label="Choose a picture" onPicture={use} />
          {product.kit.data.iconAssetId && (
            <Button
              look="quiet"
              onClick={() => {
                takeIconAway(store, product.kit);
                setOpen(false);
              }}
            >
              Take it away
            </Button>
          )}
        </div>
      </Popover>
    </>
  );
}
