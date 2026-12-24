import "./sheet.css";
import { useEffect, useMemo, useRef, useState } from "react";
import { speaker, useDropTarget } from "../media";
import type { EntityOf } from "../protocol";
import { pageHref } from "../shell/router";
import { useEntity, useSelect, useStore } from "../store";
import { filmsWithCharacter } from "./appearances";
import { Back } from "./Back";
import { BothVoices } from "./BothVoices";
import { isFresh } from "./casting";
import { Colors } from "./Colors";
import { Films } from "./Films";
import { LookProvider, MakingContext } from "./in-look";
import { inLook } from "./looks";
import { Looks } from "./LookSwitch";
import { MakingBar, useNews } from "./MakingBar";
import { useMaking } from "./making";
import { Outfits } from "./Outfits";
import { Body, Faces } from "./Pictures";
import { Pile } from "./Pile";
import { PlacingProvider, usePlacing } from "./placing";
import { characterWords } from "./prompt";
import { PromptWords } from "./PromptWords";
import { Recipes } from "./Recipes";
import { Talk } from "./Talk";
import { Things } from "./Things";
import { Turnaround } from "./Turnaround";
import { Versions } from "./Versions";
import { Who } from "./Who";
import { Story } from "./Words";

/** A character's sheet: everything it takes to make them again, taken in at a glance and corrected in place. */
export function Character({ id }: { id: string }) {
  const person = useEntity("character", id);
  const [lookId, setLookId] = useState<string>();
  useEffect(() => () => speaker.stop(), []);
  // The parts of the page know nothing of looks. They get somebody as they are in this one.
  const character = useMemo(() => person && { ...person, data: inLook(person.data, lookId) }, [person, lookId]);
  if (!person || !character) return <Gone page="cast" />;
  // A look he took back is not there any more, and the page shows the first.
  const known = person.data.looks?.some((look) => look.id === lookId) ? lookId : undefined;
  return (
    <LookProvider value={known}>
      <PlacingProvider character={character}>
        <Sheet character={character} lookId={known} onLook={setLookId} />
      </PlacingProvider>
    </LookProvider>
  );
}

type SheetProps = { character: EntityOf<"character">; lookId: string | undefined; onLook: (lookId: string | undefined) => void };

function Sheet({ character, lookId, onLook }: SheetProps) {
  const store = useStore();
  const { id, data } = character;
  const { drop, held } = usePlacing();
  const films = useSelect((each) => filmsWithCharacter(each, character));
  const words = useMemo(() => characterWords(data), [data]);
  const making = useMaking(character, lookId);
  const page = useRef<HTMLElement>(null);
  const isNew = data.stage === "mockup";
  const { hasNews, stuck, leave } = useNews(character, making);
  // What he lets go of beside a place joins the pile.
  const { target } = useDropTarget((what) => drop(null, what));
  useEffect(() => {
    // Somebody he just cast has a name already, and what comes next is a note about them.
    if (isFresh(id)) page.current?.querySelector<HTMLElement>(store.get("character", id)?.data.name ? ".notes-new textarea" : "h1 textarea")?.focus();
  }, [store, id]);
  return (
    <MakingContext value={making}>
      <article className="page sheet" data-new={isNew ? "" : undefined} ref={page} {...target}>
        <Back page="cast" />
        <Who character={character} onLook={onLook} />
        {isNew ? (
          <Versions character={character} />
        ) : (
          <>
            <div className="sheet-top">
              <Looks character={character} lookId={lookId} onChange={onLook} />
              <Turnaround character={character} />
              <Faces character={character} />
            </div>
            <Body character={character} />
            <Outfits character={character} />
            <Things character={character} />
            <Colors character={character} />
            <Story character={character} />
            <Talk character={character} />
            <BothVoices character={character} />
            <Recipes character={character} />
            {words.length > 1 && <PromptWords words={words} who={data.name || "them"} />}
          </>
        )}
        <Films ids={films} />
        <div className="sheet-tray">
          {/* One at a time. What ALM made comes first, and the pile is back once that is settled. */}
          {hasNews && !isNew && !held ? <MakingBar character={character} stuck={stuck} onLeave={leave} /> : <Pile character={character} />}
        </div>
      </article>
    </MakingContext>
  );
}

/** A link to something that is no longer here. */
export function Gone({ page }: { page: "cast" | "sets" }) {
  const live = useSelect((store) => store.status === "live");
  if (!live) return null;
  return (
    <div className="page dossier-gone">
      <p>This was deleted, or it never existed.</p>
      <a className="link" href={pageHref(page)}>
        {page === "cast" ? "See the cast" : "See the sets"}
      </a>
    </div>
  );
}
