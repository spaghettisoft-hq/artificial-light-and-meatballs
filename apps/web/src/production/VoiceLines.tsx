import { does } from "../ui/is";
import { useRef, useState } from "react";
import { fullOf, speaker, usePlaying } from "../media";
import type { EntityOf } from "../protocol";
import { score } from "../shell/match";
import { useSelect, useStore } from "../store";
import { beatsOf, cardWords, scenesOf, type Shot } from "../story/read";
import { Button, IconButton, Popover } from "../ui";
import { BareButton } from "../ui/Button";
import { Mic, Pause, Play, Search } from "../ui/icons";
import type { Booking } from "./booking";
import { coveredBeats } from "./read";
import { UnknownTake } from "./Trouble";
import { isSpoken, PAID_VOICES, type PaidVoice, recordingOf, type Recording, speakerOf, voiceNamed } from "./voices";

/** The lines said in this shot. Each can be recorded in a real voice, which then plays in place of the scratch one. */
export function VoiceLines({ shot, booking }: { shot: Shot; booking: Booking }) {
  const beats = useSelect((store) => coveredBeats(store, shot).filter(isSpoken));
  return beats.length > 0 && <Lines label="Lines" beats={beats} booking={booking} />;
}

/** What is said over the cards. Nobody shoots those, and the voices are as real as the others. */
export function CardVoices({ projectId, booking }: { projectId: string; booking: Booking }) {
  const beats = useSelect((store) => scenesOf(store, projectId).filter((scene) => cardWords(store, scene) !== undefined).flatMap((scene) => beatsOf(store, scene).filter(isSpoken)));
  if (beats.length === 0) return null;
  return (
    <section className="card-voices">
      <h3>Over the {beats.length === 1 ? "card" : "cards"}</h3>
      <Lines label="Lines over the cards" beats={beats} booking={booking} />
    </section>
  );
}

function Lines({ label, beats, booking }: { label: string; beats: readonly EntityOf<"beat">[]; booking: Booking }) {
  return (
    <ul className="voice-lines" aria-label={label}>
      {beats.map((beat) => (
        <VoiceLine key={beat.id} beat={beat} booking={booking} />
      ))}
    </ul>
  );
}

function VoiceLine({ beat, booking }: { beat: EntityOf<"beat">; booking: Booking }) {
  const store = useStore();
  const button = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const who = useSelect((each) => speakerOf(each, beat));
  const recording = JSON.parse(useSelect((each) => JSON.stringify(recordingOf(each, beat)))) as Recording;
  const voice = who?.data.voice?.engine === "elevenlabs" ? voiceNamed(who.data.voice.voiceId) : undefined;
  const record = ({ id }: PaidVoice) => void booking.shoot([], new Map([[beat.id, id]]));
  const pick = (picked: PaidVoice) => {
    setOpen(false);
    // Everybody in the cast has one voice, so the next line needs no choice.
    if (who && voice?.id !== picked.id) {
      store.change(`Give ${who.data.name} the voice ${picked.name}`, (tx) => tx.patch("character", who.id, { voice: { engine: "elevenlabs", voiceId: picked.id, speed: 1 } }));
    }
    record(picked);
  };
  const isReal = recording.type === "real";
  return (
    <li>
      <div className="voice-line">
        {isReal && <Hear assetId={beat.data.voiceAssetId} />}
        <p>
          <b>{beat.data.speaker || "Narrator"}</b> {beat.data.line}
        </p>
        {recording.type === "running" ? (
          <span className="voice-news">{recording.message}</span>
        ) : (
          recording.type !== "unknown" && (
            <Button ref={button} look="quiet" icon={<Mic />} {...(voice && !isReal && does("Has this line recorded in a real voice. It costs credits", { cost: "unknown" }))} onClick={() => (voice && !isReal ? record(voice) : setOpen(true))}>
              {isReal ? "Again" : voice ? `Record as ${voice.name}` : "Record"}
            </Button>
          )
        )}
      </div>
      {recording.type === "failed" && <p className="voice-news">{recording.why}</p>}
      {recording.type === "unknown" && <UnknownTake key={recording.job.id} job={recording.job} />}
      <Popover open={open} onClose={() => setOpen(false)} anchor={button} label="Choose a voice" align="end" className="models">
        <Voices chosen={voice?.id} onPick={pick} />
      </Popover>
    </li>
  );
}

function Hear({ assetId }: { assetId: string | undefined }) {
  const asset = useSelect((store) => store.get("asset", assetId));
  const playing = usePlaying(assetId ?? "");
  const source = asset && fullOf(asset.data);
  if (!asset || !source) return null;
  const isOn = playing !== null && !playing.paused;
  return <IconButton label={isOn ? "Pause" : "Hear it"} icon={isOn ? <Pause /> : <Play />} onClick={() => speaker.toggle(asset.id, source)} />;
}

function Voices({ chosen, onPick }: { chosen: string | undefined; onPick: (voice: PaidVoice) => void }) {
  const [query, setQuery] = useState("");
  const found = query.trim() ? PAID_VOICES.filter(({ name }) => score(query, name) > 0) : PAID_VOICES;
  return (
    <>
      <label className="models-search">
        <Search />
        <input type="search" placeholder="Find a voice by name" aria-label="Find a voice" value={query} onChange={(event) => setQuery(event.target.value)} />
      </label>
      <div className="models-list voices-list" role="radiogroup" aria-label="Voices">
        {found.map((voice) => (
          <BareButton key={voice.id} type="button" role="radio" aria-checked={voice.id === chosen} {...does(`Has the line recorded by ${voice.name}. It costs credits`, { cost: "unknown" })} onClick={() => onPick(voice)}>
            <strong>{voice.name}</strong>
          </BareButton>
        ))}
        {found.length === 0 && <p>No voice has that name.</p>}
      </div>
    </>
  );
}
