import { useState } from "react";
import { productsOf } from "../products/products";
import type { EntityOf } from "../protocol";
import { same, useEntity, useSelect, useStore } from "../store";
import { pictureUrlOf } from "./Artwork";
import { facesOf } from "./faces";
import { useLooks } from "./look";
import type { Face, Mark } from "./version";
import { versionsIn } from "./versions";

type Kit = EntityOf<"brand">;

export type KitChoice = {
  kit: Kit | undefined;
  kits: readonly Kit[];
  marks: readonly Mark[];
  faces: readonly Face[];
  choose: (kit: Kit | null) => void;
};

const keyOf = (projectId: string): string => `alm.nobrand.${projectId}`;

function saidNone(projectId: string): boolean {
  try {
    return localStorage.getItem(keyOf(projectId)) !== null;
  } catch {
    return false;
  }
}

function sayNone(projectId: string, isNone: boolean): void {
  try {
    if (isNone) localStorage.setItem(keyOf(projectId), "1");
    else localStorage.removeItem(keyOf(projectId));
  } catch {
    // It holds for as long as this page is open.
  }
}

/**
 * The project's brand. A new project gets the studio's only one, until he says otherwise. That is kept on
 * this device until he picks a design. From then on the project itself says which brand it is on, or none.
 */
export function useKit(projectId: string): KitChoice {
  const store = useStore();
  const [isPlain, setPlain] = useState(() => saidNone(projectId));
  const isNew = useSelect((each) => versionsIn(each, projectId).length === 0);
  const project = useEntity("project", projectId);
  const kits = useSelect((each) => productsOf(each).flatMap(({ kit }) => (!kit.projectId || kit.projectId === projectId ? kit : [])), same);
  const pinned = useEntity("brand", project?.data.brandId);
  const kit = pinned ?? (isNew && !isPlain && kits.length === 1 ? kits[0] : undefined);
  const logoIds = kit?.data.logoAssetIds ?? [];
  const urls = useSelect((each) => logoIds.map((id) => pictureUrlOf(each, id) ?? ""));
  const lookOf = useLooks(urls);
  const marks = logoIds.flatMap((id, index): Mark[] => {
    const ink = lookOf(urls[index])?.ink;
    return urls[index] ? [{ id, ...(ink && { ink }) }] : [];
  });
  const faces = useSelect((each) => facesOf(each, projectId, kit).map((face) => JSON.stringify(face))).map((face) => JSON.parse(face) as Face);
  const choose = (next: Kit | null) => {
    setPlain(next === null);
    sayNone(projectId, next === null);
    if (next?.id === project?.data.brandId) return;
    store.change(next ? `Use ${next.data.name}` : "Use no brand", (tx) => tx.patch("project", projectId, { brandId: next?.id ?? null }));
  };
  return { kit, kits, marks, faces, choose };
}
