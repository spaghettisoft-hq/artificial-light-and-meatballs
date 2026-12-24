import { useSelect } from "../store";
import type { EntityOf } from "../protocol";
import { FilmVoice } from "./FilmVoice";
import { Part } from "./Part";
import { Recordings, soundsOf } from "./Recordings";
import { RoughVoice } from "./RoughVoice";
import { sampleLine } from "./samples";

/** The voice for rough cuts and the voice for the film, saying the same line. */
export function BothVoices({ character }: { character: EntityOf<"character"> }) {
  const { voice, productionVoice } = character.data;
  const line = useSelect((store) => sampleLine(store, character));
  const hasSounds = useSelect((store) => soundsOf((id) => store.get("asset", id), character).length > 0);
  const hasVoice = voice !== undefined || productionVoice !== undefined;
  return (
    <Part title="Voices" isEmpty={!hasVoice && !hasSounds} {...(hasVoice && { aside: <p className="sheet-line">Both say “{line}”</p> })}>
      <div className="sheet-voices">
        <RoughVoice character={character} line={line} />
        <FilmVoice character={character} line={line} />
        <Recordings character={character} />
      </div>
    </Part>
  );
}
