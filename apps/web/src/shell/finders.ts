import { onTheList } from "../cast/on-the-list";
import { productAt, productsOf } from "../products/products";
import { pictureOf, scenePicture } from "../projects/film-facts";
import type { Store } from "../store";
import { type Hit, registerFinder } from "./commands";
import { score } from "./match";
import { pageHref, projectHref } from "./router";

const best = (hits: Hit[], limit: number) =>
  hits
    .filter((hit) => hit.rank > 0)
    .sort((a, b) => b.rank - a.rank)
    .slice(0, limit);

/** Everything of one kind in films that are still here. What is in a deleted film opens nothing. */
const inFilms = <K extends "scene" | "beat" | "note">(store: Store, kind: K) => store.list(kind).filter(({ projectId }) => store.get("project", projectId));

const titleOf = (store: Store, projectId: string | null) => store.get("project", projectId)?.data.title ?? "";

export function registerFinders(): () => void {
  const removers = [
    registerFinder({
      id: "projects",
      label: "Projects",
      find: (query, store) => {
        const projects = store.list("project").sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
        const hits = projects.map(({ id, data }): Hit => ({
          id,
          title: data.title,
          detail: productAt(store, data.productId ?? data.brandId)?.name ?? "",
          product: productAt(store, data.productId ?? data.brandId)?.id ?? "",
          picture: pictureOf(store, data.coverAssetId) ?? "",
          href: projectHref(id),
          rank: query ? Math.max(score(query, data.title) * 1.2, score(query, data.idea ?? "") * 0.6) : 1,
        }));
        return best(hits, 4);
      },
    }),
    registerFinder({
      id: "scenes",
      label: "Scenes",
      find: (query, store) => {
        if (!query) return [];
        const hits = inFilms(store, "scene").map(({ id, projectId, data }): Hit => ({
          id,
          title: data.title,
          detail: titleOf(store, projectId),
          picture: scenePicture(store, id) ?? "",
          href: projectHref(projectId ?? "", { scene: id }),
          rank: Math.max(score(query, data.title), score(query, data.action) * 0.5),
        }));
        return best(hits, 5);
      },
    }),
    registerFinder({
      id: "lines",
      label: "Lines",
      find: (query, store) => {
        if (query.length < 2) return [];
        const hits = inFilms(store, "beat").map(({ id, projectId, data }): Hit => ({
          id,
          title: excerpt(data.line, query),
          detail: titleOf(store, projectId),
          picture: pictureOf(store, data.frameAssetId) ?? scenePicture(store, data.sceneId) ?? "",
          href: projectHref(projectId ?? "", { scene: data.sceneId, beat: id }),
          rank: score(query, data.line) * 0.9,
        }));
        return best(hits, 5);
      },
    }),
    registerFinder({
      id: "notes",
      label: "Notes",
      find: (query, store) => {
        if (query.length < 2) return [];
        const hits = inFilms(store, "note").map(({ id, projectId, data }): Hit => {
          const isOver = data.state === "seen" || data.state === "superseded";
          const { cutId } = data.target;
          return {
            id,
            title: excerpt(data.body, query),
            detail: titleOf(store, projectId),
            picture: scenePicture(store, data.target.sceneId) ?? "",
            href: projectHref(projectId ?? "", { note: id, ...(cutId && { cut: cutId }), ...(isOver && { view: "log" }) }, "review"),
            rank: score(query, `${data.body} ${data.reply ?? ""}`) * 0.8,
          };
        });
        return best(hits, 5);
      },
    }),
    registerFinder({
      id: "cast",
      label: "Cast and sets",
      find: (query, store) => {
        if (!query) return [];
        const hits = [...onTheList(store), ...store.list("set")].map(({ id, kind, data }): Hit => ({
          id,
          title: data.name,
          picture: data.referenceAssetIds.map((ref) => pictureOf(store, ref)).find(Boolean) ?? "",
          href: pageHref(kind === "character" ? "cast" : "sets", id),
          rank: score(query, data.name) * 1.1,
        }));
        return best(hits, 4);
      },
    }),
    registerFinder({
      id: "files",
      label: "Files",
      find: (query, store) => {
        if (query.length < 2) return [];
        const files = store.list("asset").filter(({ data }) => data.origin !== "scratch");
        const hits = files.map(({ id, projectId, data }): Hit => ({
          id,
          title: data.name,
          detail: titleOf(store, projectId),
          picture: pictureOf(store, id) ?? "",
          href: pageHref("library", id),
          rank: score(query, data.name) * 0.8,
        }));
        return best(hits, 5);
      },
    }),
    registerFinder({
      id: "products",
      label: "Workspaces",
      find: (query, store) => {
        if (!query) return [];
        const hits = productsOf(store).map(({ id, name }): Hit => ({
          id,
          title: name,
          product: id,
          href: pageHref("products", id),
          rank: score(query, name) * 1.3,
        }));
        const campaigns = store.list("campaign").flatMap(({ id, data }): Hit[] => {
          const its = productAt(store, data.productId);
          return its && !data.archived ? [{ id, title: data.name, detail: its.name, product: its.id, href: pageHref("products", id), rank: score(query, data.name) * 1.2 }] : [];
        });
        return best([...hits, ...campaigns], 4);
      },
    }),
  ];
  return () => {
    for (const remove of removers) remove();
  };
}

/** The part of a long line that was found, so the match is always visible. */
export function excerpt(line: string, query: string, before = 24): string {
  const [word = ""] = query.toLowerCase().split(/\s+/);
  const at = line.toLowerCase().indexOf(word);
  if (at <= before) return line;
  const start = line.lastIndexOf(" ", at - before / 2);
  return `…${line.slice(start + 1)}`;
}
