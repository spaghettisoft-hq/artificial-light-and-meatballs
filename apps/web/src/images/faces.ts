import { useEffect, useState } from "react";
import { fontFile } from "../brands/fonts";
import { mediaUrl } from "../media";
import type { EntityOf } from "../protocol";
import type { Store } from "../store";
import type { Face } from "./version";

/** These ship with ALM, so the page and the renderer both have them. */
const SHIPPED = ["Hubot Sans", "Mona Sans", "Bebas Neue", "JetBrains Mono"];

/**
 * The typefaces of a kit that will look the same in the file as they do here. One that is only installed on
 * this Mac would not, so it has to be in the library first. A file that belongs to another project can't be used.
 */
export function facesOf(store: Store, projectId: string, kit: EntityOf<"brand"> | undefined): Face[] {
  return (kit?.data.fonts ?? []).flatMap((name): Face[] => {
    const shipped = SHIPPED.find((each) => each.toLowerCase() === name.trim().toLowerCase());
    if (shipped) return [{ family: shipped }];
    const file = fontFile(store, name, (each) => !each.projectId || each.projectId === projectId);
    // A name of its own, so a kit can never change the app's type.
    return file ? [{ family: `Kit ${file.data.sha256.slice(0, 12)}`, fileId: file.id }] : [];
  });
}

const loading = new Map<string, Promise<boolean>>();
const ready = new Set<string>();

function load(family: string, sha256: string): Promise<boolean> {
  const known = loading.get(family);
  if (known) return known;
  const asked = new FontFace(family, `url("${mediaUrl(sha256)}")`).load().then(
    (face) => {
      document.fonts.add(face);
      ready.add(family);
      return true;
    },
    () => {
      loading.delete(family);
      return false;
    },
  );
  loading.set(family, asked);
  return asked;
}

/** Fetches a face from its file. True once words can be set in it. */
export function useFace(face: Face | undefined, file: EntityOf<"asset"> | undefined): boolean {
  const [, arrived] = useState(0);
  const family = face?.fileId ? face.family : undefined;
  const sha256 = file?.data.sha256;
  useEffect(() => {
    if (!family || !sha256 || ready.has(family)) return undefined;
    let isHere = true;
    void load(family, sha256).then((isLoaded) => isLoaded && isHere && arrived((count) => count + 1));
    return () => {
      isHere = false;
    };
  }, [family, sha256]);
  return !family || ready.has(family);
}
