import { useEffect, useState } from "react";
import { mediaUrl } from "../media";
import type { EntityOf } from "../protocol";
import type { Store } from "../store";
import { useSelect } from "../store";

const plain = (name: string) => name.toLowerCase().replace(/[^a-z0-9]/g, "");

/** The font's file, if someone has put it in the library. "Anton-Regular.ttf" answers to "Anton". */
export const fontFile = (store: Store, family: string, isUsable: (file: EntityOf<"asset">) => boolean = () => true): EntityOf<"asset"> | undefined =>
  store
    .list("asset")
    .filter((file) => isUsable(file))
    .filter(({ data }) => (/^font\//.test(data.mime) || /\.(ttf|otf|woff2?)$/i.test(data.name)) && plain(data.name).startsWith(plain(family)))
    .sort((a, b) => a.data.name.length - b.data.name.length)[0];

const loading = new Map<string, Promise<string | null>>();

/** Loads a face under a name of its own, so a kit can never change the app's type. */
async function load(name: string, source: string): Promise<string | null> {
  try {
    const face = await new FontFace(name, source).load();
    document.fonts.add(face);
    return name;
  } catch {
    return null;
  }
}

function find(family: string, sha256: string | undefined): Promise<string | null> {
  const key = sha256 ?? `local ${family}`;
  const known = loading.get(key);
  if (known) return known;
  if (typeof FontFace === "undefined") return Promise.resolve(null);
  const shipped = [...document.fonts].find((face) => plain(face.family) === plain(family) || plain(face.family) === `${plain(family)}variable`);
  const asked = sha256
    ? load(`kit-${sha256.slice(0, 12)}`, `url("${mediaUrl(sha256)}")`)
    : shipped
      ? Promise.resolve(shipped.family.replaceAll('"', ""))
      : load(`kit-${plain(family)}`, `local("${family.replaceAll('"', "")}")`);
  loading.set(key, asked);
  return asked;
}

/** The CSS family to draw a kit's font with. Undefined while looking, null when it is not here. */
export function useKitFont(family: string): string | null | undefined {
  const sha256 = useSelect((store) => fontFile(store, family)?.data.sha256);
  const [found, setFound] = useState<string | null | undefined>(undefined);
  useEffect(() => {
    let wanted = true;
    void find(family, sha256).then((name) => wanted && setFound(name));
    return () => {
      wanted = false;
    };
  }, [family, sha256]);
  return found;
}
