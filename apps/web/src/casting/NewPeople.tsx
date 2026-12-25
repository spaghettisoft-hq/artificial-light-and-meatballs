import { inWords } from "../cards/stack";
import { useCards } from "../cards/use-cards";
import { moveTo } from "../shell/router";
import { useStore } from "../store";
import { Button } from "../ui";
import { BareButton } from "../ui/Button";
import { foundWords, TakenOne } from "./CastingStack";
import { faceOf } from "./CastPicker";
import { castingFor } from "./casting";
import { takenFromCast, troubleFor, undecided } from "./people";
import { does } from "../ui/is";

/** Over the wall: who is new in the script, what they might look like, and whom ALM took from the cast. */
export function NewPeople({ projectId }: { projectId: string }) {
  const store = useStore();
  const casting = castingFor(store, projectId);
  const people = useCards(() => undecided(store, projectId).map((person) => ({ id: person.id, name: person.data.name, face: faceOf(store, person, casting.upOf(person)?.assetId) })));
  const taken = useCards(() => takenFromCast(store, projectId).map(({ role, person }) => ({ role, id: person.id, name: person.data.name })));
  const trouble = useCards(() => undecided(store, projectId).map((person) => (casting.upOf(person) ? undefined : troubleFor(store, projectId, person))).find(Boolean));
  const isWaiting = useCards(() => casting.stack.some(({ state }) => state === "waiting"));
  const lit = useCards(() => casting.lit.length);
  const again = useCards(() => casting.stack.filter(({ state, isAgain, trouble: why }) => state === "waiting" && (isAgain || why)).flatMap(({ id, trouble: why }) => { const person = store.get("character", id); return person ? [{ id, name: person.data.name, why, face: faceOf(store, person, casting.upOf(person)?.assetId) }] : []; }));
  if (people.length === 0) return again.length > 0 ? <Again all={again} /> : null;
  const here = people.filter(({ face }) => face).length;
  return (
    <div className="new-people" role="status">
      <span className="new-faces">
        {people.slice(0, 5).map(({ id, name, face }) => (
          <BareButton key={id} type="button" aria-label={`Meet ${name}`} disabled={!face} onClick={() => moveTo({ view: "casting", card: id })}>{face ? <img src={face} alt="" draggable={false} /> : <b>{name.slice(0, 1)}</b>}</BareButton>
        ))}
      </span>
      <div>
        {foundWords(people.length, here)}
        {trouble && <small>{trouble}</small>}
        {taken.length > 0 && <small>{taken.map((each) => <TakenOne key={each.id} projectId={projectId} {...each} />)}</small>}
      </div>
      {lit > 0 && <Button look="quiet" onClick={() => casting.goWithAll()} {...does(`Says yes to ${lit === 1 ? "the new person" : `${lit} new people`} with the pictures shown here. Their sheets and their scenes are drawn from those`)}>{lit === 1 ? "Go" : lit === people.length ? "Go with all" : `Go with these ${inWords(lit)}`}</Button>}
      {isWaiting && <Button look="primary" onClick={() => moveTo({ view: "casting", card: undefined })}>Meet them</Button>}
    </div>
  );
}

/** New pictures of somebody he has, since he wanted them made again. They stay as they are until he says Go. */
function Again({ all }: { all: readonly { id: string; name: string; why: string | undefined; face: string | null | undefined }[] }) {
  const [first] = all;
  return (
    <div className="new-people" role="status">
      <span className="new-faces">
        {all.slice(0, 5).map(({ id, name, face }) => <BareButton key={id} type="button" aria-label={`Look at ${name}`} onClick={() => moveTo({ view: "casting", card: id })}>{face ? <img src={face} alt="" draggable={false} /> : <b>{name.slice(0, 1)}</b>}</BareButton>)}
      </span>
      <div>
        {first?.why ? `${first.name} is as before.` : <>Here is how {all.length === 1 ? first?.name : `${inWords(all.length)} of them`} could look instead.</>}
        {first?.why && <small>{first.why}</small>}
      </div>
      <Button look="primary" onClick={() => moveTo({ view: "casting", card: first?.id })}>Look at {all.length === 1 ? "it" : "them"}</Button>
    </div>
  );
}
