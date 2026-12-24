import { useMemo } from "react";
import type { EntityOf } from "../protocol";
import { ICON_NOTE, useProjects, useSelect, useStore } from "../store";
import type { Counts } from "./Ask";
import { type Filter, findAssets, type Places } from "./search";
import { usesIn } from "./uses";

type Files = { found: EntityOf<"asset">[]; total: number; counts: Counts; projects: EntityOf<"project">[] };

/** The library through a filter. Files are newest first, because their IDs start with the time they were made. */
export function useFiles(filter: Filter, keep?: string): Files {
  const store = useStore();
  // A film makes hundreds of scratch voices. They are here for whoever asks for them by that name.
  const wantsScratch = /\bscratch\b/i.test(filter.query);
  // A file that is an icon and nothing else is a label. Its rights are not a question he has to answer.
  const wantsIcons = /\bicons?\b/i.test(filter.query);
  const all = useSelect((each) => {
    const icons = new Set(each.list("brand").map(({ data }) => data.iconAssetId));
    const isLabel = ({ id, data }: EntityOf<"asset">) => icons.has(id) && data.rights === "unknown" && data.rightsNote === ICON_NOTE;
    return each.list("asset").filter((asset) => asset.id === keep || ((wantsScratch || asset.data.origin !== "scratch") && (wantsIcons || !isLabel(asset))));
  });
  const uses = useSelect(usesIn);
  const projects = useProjects();
  const newest = useMemo(() => all.toSorted((a, b) => (a.id < b.id ? 1 : -1)), [all]);
  const found = useMemo(() => {
    const places: Places = {
      titleOf: (id) => store.get("project", id)?.data.title ?? "",
      usedIn: uses.inProject,
    };
    return findAssets(newest, filter, places, keep);
    // A project's new title changes what a search finds.
  }, [newest, filter, uses, keep, store, projects]);
  const counts = useMemo(() => countAll(all, projects, uses.inProject), [all, projects, uses]);
  return { found, total: all.length, counts, projects };
}

function countAll(all: readonly EntityOf<"asset">[], projects: readonly EntityOf<"project">[], usedIn: Places["usedIn"]): Counts {
  const media = { video: 0, image: 0, audio: 0, document: 0 };
  const rights = { cleared: 0, temp: 0, unknown: 0, blocked: 0 };
  const inside = new Map<string, Set<string>>(projects.map(({ id }) => [id, new Set(usedIn(id))]));
  for (const { id, projectId, data } of all) {
    if (projectId) inside.get(projectId)?.add(id);
    media[data.media] += 1;
    rights[data.rights] += 1;
  }
  return { media, rights, from: new Map([...inside].map(([id, files]) => [id, files.size])) };
}
