import { Button, IconButton } from "../ui";
import { X } from "../ui/icons";
import { type Kept, type Pitch, writerName } from "./rounds";

type KeptLinesProps = { kept: readonly Kept[]; best: Pitch | undefined; onLetGo: (pitchId: string, lineId: string) => void; onWrite: (pitchId: string) => void };

/** What he has kept so far, and the pitch he seems to like best. It says nothing until there is something. */
export function KeptLines({ kept, best, onLetGo, onWrite }: KeptLinesProps) {
  if (kept.length === 0) return null;
  return (
    <aside className="kept" aria-label="Lines you kept">
      <ul>
        {kept.map(({ pitch, line }) => (
          <li key={line.id} data-tip={writerName(pitch)}>
            <span>{line.text}</span>
            <IconButton label={`Let go of “${line.text}”`} icon={<X />} onClick={() => onLetGo(pitch.id, line.id)} />
          </li>
        ))}
      </ul>
      {best && (
        <Button look="primary" keys="w" onClick={() => onWrite(best.id)}>
          Write “{best.data.title}” {kept.length === 1 ? "with this line" : `with these ${kept.length} lines`}
        </Button>
      )}
    </aside>
  );
}
