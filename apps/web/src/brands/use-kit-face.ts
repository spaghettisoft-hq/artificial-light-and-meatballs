import type { CSSProperties } from "react";
import { useKitFont } from "./fonts";

/** Sets words in a kit's own font. Without it, and until it is here, they are in ALM's. */
export function useKitFace(font: string | undefined): CSSProperties {
  const family = useKitFont(font ?? "");
  return font && family ? { fontFamily: `"${family}", var(--alm-font-display)` } : {};
}
