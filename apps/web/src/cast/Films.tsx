import { Cover } from "../projects/Cover";

/** The films someone or something is in. Nothing at all when there are none yet. */
export function Films({ ids }: { ids: readonly string[] }) {
  if (ids.length === 0) return null;
  return (
    <section className="films" aria-labelledby="films-title">
      <h2 id="films-title">Seen in</h2>
      <div>
        {ids.map((id) => (
          <Cover key={id} projectId={id} />
        ))}
      </div>
    </section>
  );
}
