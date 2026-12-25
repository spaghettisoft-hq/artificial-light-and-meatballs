import { Button } from "../ui";
import { BareButton } from "../ui/Button";
import { type Pitch, roundOf, writerName } from "./rounds";

type EarlierRoundsProps = { pitches: readonly Pitch[]; before: number; onKeep: (pitchId: string, lineId: string) => void; onWrite: (pitchId: string) => void };

/** Nothing he passed on is thrown away. Each one opens where it is, and its lines can still be kept. */
export function EarlierRounds({ pitches, before, onKeep, onWrite }: EarlierRoundsProps) {
  const rounds = Array.from({ length: Math.max(0, before - 1) }, (_, index) => before - 1 - index);
  const shown = rounds.map((round) => ({ round, pitches: roundOf(pitches, round).filter(({ data }) => data.title) })).filter((one) => one.pitches.length > 0);
  if (shown.length === 0) return null;
  return (
    <section className="earlier" aria-label="Earlier rounds">
      {shown.map((one) => (
        <div key={one.round}>
          <h3>Round {one.round}</h3>
          {one.pitches.map((pitch) => (
            <details key={pitch.id}>
              <summary>
                <strong>{pitch.data.title}</strong>
                <span>{pitch.data.premise}</span>
                <span className="pitch-writer">{writerName(pitch)}</span>
              </summary>
              <ol className="pitch-lines">
                {pitch.data.lines.map((line) => (
                  <li key={line.id}>
                    {line.text ? (
                      <BareButton type="button" className="pitch-line" aria-pressed={line.kept} onClick={() => onKeep(pitch.id, line.id)}>
                        {line.speaker && <span className="pitch-speaker">{line.speaker}</span>}
                        <span className="pitch-text">{line.text}</span>
                        {line.action && <span className="pitch-action">{line.action}</span>}
                      </BareButton>
                    ) : (
                      <span className="pitch-silent">{line.action}</span>
                    )}
                  </li>
                ))}
              </ol>
              <Button onClick={() => onWrite(pitch.id)}>Write it</Button>
            </details>
          ))}
        </div>
      ))}
    </section>
  );
}
