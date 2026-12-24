import type { EntityOf } from "../protocol";
import { isApproved } from "../products/products";
import { projectHref } from "../shell/router";
import { same, useSelect, useStore } from "../store";
import { Button } from "../ui";
import { pin, pinnedTo } from "./versions";

type FilmsProps = { family: readonly EntityOf<"brand">[] };

/** The films that are a version behind. Everything else is on the newest, and needs no words. */
export function Films({ family }: FilmsProps) {
  const store = useStore();
  const [newest, ...older] = family;
  const behind = useSelect((each) => older.flatMap(({ id }) => pinnedTo(each, id)));
  const approved = useSelect((each) => behind.filter(({ id }) => isApproved(each, id)).map(({ id }) => id), same);
  if (!newest || behind.length === 0) return null;
  const versionOf = (brandId: string | undefined) => family.find(({ id }) => id === brandId)?.data.version;
  return (
    <section className="kit-films" aria-label="Projects on an older version">
      {behind.map((film) => (
        <p key={film.id}>
          <a href={projectHref(film.id)}>{film.data.title}</a>
          <span>stays on version {versionOf(film.data.brandId)}</span>
          {/* Approved, it keeps the kit it was made with. */}
          {!approved.includes(film.id) && <Button onClick={() => pin(store, film.id, newest)}>Move up to {newest.data.version}</Button>}
        </p>
      ))}
    </section>
  );
}
