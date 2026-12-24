import { type ReactNode, useEffect, useState } from "react";
import { grounds, inkOn, luminance, readHex } from "../brands/ink";
import { posterOf } from "../media";
import { useSelect } from "../store";
import { hueOf, lettersOf } from "./letters";
import { type Product, productAt } from "./products";

/**
 * What a logo needs behind it. "full" brings its own background, and "none" is no use at this size, such as a
 * long wordmark. `fit` moves and enlarges it, because many files have an empty margin, as icons for the Mac do.
 */
type Shape = { kind: "full" | "dark" | "light"; fit: string } | { kind: "none" };

const known = new Map<string, Promise<Shape>>();
const SIZE = 64;
/** How much of the tile a bare shape takes. */
const BARE = 0.74;
/** A shadow is not part of the shape. */
const SOLID = 150;

/** Looks at the picture itself, because a file says nothing about whether it brings a background. */
async function look(source: string): Promise<Shape> {
  const image = new Image();
  image.src = source;
  await image.decode();
  const canvas = document.createElement("canvas");
  canvas.width = SIZE;
  canvas.height = SIZE;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) return { kind: "none" };
  // Laid out as the tile does it, whole and in the middle.
  const by = SIZE / Math.max(image.naturalWidth, image.naturalHeight, 1);
  const [width, height] = [image.naturalWidth * by, image.naturalHeight * by];
  context.drawImage(image, (SIZE - width) / 2, (SIZE - height) / 2, width, height);
  return shapeIn(context.getImageData(0, 0, SIZE, SIZE).data, SIZE);
}

/** Reads a square of pixels, four numbers each. */
export function shapeIn(data: ArrayLike<number>, size: number): Shape {
  const alpha = (x: number, y: number) => data[(y * size + x) * 4 + 3] ?? 0;
  let [left, top, right, bottom] = [size, size, -1, -1];
  let light = 0;
  let filled = 0;
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      if (alpha(x, y) < SOLID) continue;
      [left, top, right, bottom] = [Math.min(left, x), Math.min(top, y), Math.max(right, x), Math.max(bottom, y)];
      const at = (y * size + x) * 4;
      light += luminance([data[at], data[at + 1], data[at + 2]].map((channel = 0) => channel.toString(16).padStart(2, "0")).join(""));
      filled += 1;
    }
  }
  const [width, height] = [right - left + 1, bottom - top + 1];
  if (filled === 0 || width / height > 1.6 || width / height < 0.62) return { kind: "none" };
  const [middleX, middleY] = [Math.round((left + right) / 2), Math.round((top + bottom) / 2)];
  // An app icon may have round corners, but it is solid along its sides and almost everywhere. A circle or a letter is not.
  const inset = Math.round(size * 0.02);
  const quarters = [0.3, 0.5, 0.7];
  const sides = quarters.flatMap((part) => [
    alpha(Math.round(left + width * part), top + inset), alpha(Math.round(left + width * part), bottom - inset),
    alpha(left + inset, Math.round(top + height * part)), alpha(right - inset, Math.round(top + height * part)),
  ]);
  const isFull = sides.every((each) => each >= SOLID) && filled / (width * height) > 0.85;
  const scale = isFull ? size / Math.min(width, height) : (size / Math.max(width, height)) * BARE;
  const offset = (middle: number) => `${((0.5 - (middle + 0.5) / size) * 100).toFixed(1)}%`;
  return { kind: isFull ? "full" : light / filled > 0.3 ? "light" : "dark", fit: `scale(${scale.toFixed(3)}) translate(${offset(middleX)}, ${offset(middleY)})` };
}

function useShape(source: string | null): Shape | undefined {
  const [found, setFound] = useState<{ source: string; shape: Shape }>();
  useEffect(() => {
    if (!source) return undefined;
    let isHere = true;
    const looking = known.get(source) ?? look(source).catch((): Shape => ({ kind: "none" }));
    known.set(source, looking);
    void looking.then((shape) => isHere && setFound({ source, shape }));
    return () => {
      isHere = false;
    };
  }, [source]);
  return found?.source === source ? found?.shape : undefined;
}

/** A color of the kit that the logo can be seen on, or plain black or white. */
function groundFor(isLight: boolean, colors: Product["kit"]["data"]["colors"]): string {
  const [lightest, darkest] = grounds(colors);
  const own = isLight ? darkest : lightest;
  const level = luminance(readHex(own) ?? "");
  const isSeen = readHex(own) !== null && (isLight ? level < 0.12 : level > 0.5);
  return isSeen ? own : isLight ? "var(--alm-stage)" : "var(--alm-stage-ink)";
}

const Letters = ({ id, name }: { id: string; name: string }) => (
  <span className="product-mark" data-tile="" style={{ "--hue": hueOf(id) }} aria-hidden="true">
    {lettersOf(name)}
  </span>
);

type TileProps = { source: string; colors: Product["kit"]["data"]["colors"]; /** What stands in for a picture that is no use at this size. */ letters: ReactNode };

function Tile({ source, colors, letters }: TileProps) {
  const shape = useShape(source);
  if (shape?.kind === "none") return letters ?? <span className="product-mark" />;
  const ground = groundFor(shape?.kind === "light", colors);
  const isBare = shape !== undefined && shape.kind !== "full";
  // Until the picture has been looked at, its place is there and empty.
  return (
    <span className="product-mark" data-shape={shape?.kind === "full" ? "full" : "bare"} style={isBare ? { backgroundColor: ground, color: ground.startsWith("#") ? inkOn(ground) : undefined } : undefined} aria-hidden="true">
      {shape && <img src={source} alt="" draggable={false} style={{ transform: shape.fit }} />}
    </span>
  );
}

/** A product at a glance: its logo on a tile, or its letters in a color that is always the same. The name is always beside it. */
export function ProductMark({ product: { id, name, kit } }: { product: Product }) {
  const { iconAssetId, logoAssetIds, colors } = kit.data;
  const source = useSelect((store) => [iconAssetId, ...logoAssetIds].map((each) => store.get("asset", each)).flatMap((asset) => (asset && posterOf(asset.data)) ?? [])[0] ?? null);
  const letters = <Letters id={id} name={name} />;
  return source ? <Tile source={source} colors={colors} letters={letters} /> : letters;
}

/** What a product that is not there yet will look like. */
export function NewMark({ id, name, picture }: { id: string; name: string; picture: File | undefined }) {
  const [source, setSource] = useState<string | null>(null);
  useEffect(() => {
    if (!picture) return undefined;
    const made = URL.createObjectURL(picture);
    setSource(made);
    return () => {
      setSource(null);
      URL.revokeObjectURL(made);
    };
  }, [picture]);
  return source ? <Tile source={source} colors={[]} letters={null} /> : <Letters id={id} name={name} />;
}

/** The same, for a place that only knows the id. */
export function MarkOf({ id }: { id: string }) {
  const product = useSelect((store) => productAt(store, id));
  return product ? <ProductMark product={product} /> : null;
}
