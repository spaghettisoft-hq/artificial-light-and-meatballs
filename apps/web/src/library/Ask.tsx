import type { EntityOf } from "../protocol";
import { AskField, AskWord } from "../ui";
import { RIGHTS, type Rights } from "./rights";
import type { Filter, Media } from "./search";

const MEDIA_WORDS: Record<Media, string> = { video: "Video", image: "Stills", audio: "Sound", document: "Documents" };
const RIGHTS_WORDS: Record<Rights, string> = {
  cleared: "that is cleared",
  temp: "that is temporary",
  unknown: "with unknown rights",
  blocked: "that is blocked",
};

export type Counts = { media: Record<Media, number>; rights: Record<Rights, number>; from: ReadonlyMap<string | null, number> };

type AskProps = {
  filter: Filter;
  onChange: (update: Partial<Filter>) => void;
  projects: readonly EntityOf<"project">[];
  counts: Counts;
  field: React.RefObject<HTMLInputElement | null>;
  /** Return or the down arrow in the field goes to the first file. */
  onEnter: () => void;
};

/** What to show, as a search and a sentence. Each underlined word can be changed. */
export function Ask({ filter, onChange, projects, counts, field, onEnter }: AskProps) {
  const { query, media, from, rights } = filter;
  const number = (count: number) => count.toLocaleString("en");
  const mediaItems = (Object.keys(MEDIA_WORDS) as Media[]).map((each) => ({
    id: each,
    label: MEDIA_WORDS[each],
    detail: number(counts.media[each]),
    checked: media === each,
    onSelect: () => onChange({ media: each }),
  }));
  const projectItems = projects.map(({ id, data }) => ({
    id,
    label: data.title,
    detail: number(counts.from.get(id) ?? 0),
    checked: from === id,
    onSelect: () => onChange({ from: id }),
  }));
  const rightsItems = RIGHTS.map(({ value, label }) => ({
    id: value,
    label,
    detail: number(counts.rights[value]),
    checked: rights === value,
    onSelect: () => onChange({ rights: value }),
  }));
  const project = projects.find(({ id }) => id === from);
  return (
    <div className="ask">
      <AskField ref={field} label="Search the library" placeholder="Find anything you have made" value={query} onChange={(next) => onChange({ query: next })} onEnter={onEnter} />
      <div className="ask-words">
        <AskWord
          text={media ? MEDIA_WORDS[media] : "Everything"}
          set={media !== null}
          label="Kind of file"
          items={[{ id: "all", label: "Everything", checked: media === null, onSelect: () => onChange({ media: null }) }, ...mediaItems]}
        />{" "}
        <AskWord
          text={project ? `from ${project.data.title}` : "from every project"}
          set={from !== null}
          label="Project"
          items={[
            { id: "all", label: "Every project", checked: from === null, onSelect: () => onChange({ from: null }) },
            ...projectItems,
          ]}
        />{" "}
        <AskWord
          text={rights ? RIGHTS_WORDS[rights] : "with any rights"}
          set={rights !== null}
          label="Rights"
          items={[{ id: "all", label: "Any rights", checked: rights === null, onSelect: () => onChange({ rights: null }) }, ...rightsItems]}
        />
      </div>
    </div>
  );
}
