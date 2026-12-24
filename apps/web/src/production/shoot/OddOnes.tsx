import "./shoot.css";
import { moveTo } from "../../shell/router";
import { useSelect } from "../../store";
import { BareButton } from "../../ui/Button";
import { shotName } from "../read";
import { type Odd, oddOnes, oddSentence } from "./outcome";

/** Only what needs him, with what is wrong. A press opens the shot, where he can take another or use it as it is. */
export function OddOnes({ projectId }: { projectId: string }) {
  const odd = JSON.parse(useSelect((store) => JSON.stringify(oddOnes(store, projectId).map(({ shot, why }) => ({ id: shot.id, why, name: shotName(store, shot) }))))) as (Pick<Odd, "why"> & { id: string; name: string })[];
  if (odd.length === 0) return null;
  return (
    <section className="shoot-odd" aria-label="Shots that need you">
      <h2>{oddSentence(odd.length)}</h2>
      <ul>
        {odd.map(({ id, why, name }) => (
          <li key={id}>
            <BareButton type="button" onClick={() => moveTo({ shot: id, open: undefined, beat: undefined })}>
              <span className="data">{name}</span> {why}
            </BareButton>
          </li>
        ))}
      </ul>
    </section>
  );
}
