import "./export.css";
import { EmptyReview } from "../art";
import { clicksOf } from "../film";
import { usePlayerState, useProjectFilm } from "../player";
import { RoomLink } from "../shell/NextRoom";
import { useSelect } from "../store";
import { scenesOf } from "../story/read";
import { EmptyState } from "../ui";
import { ExportTalk } from "./ExportTalk";

/** The slides as a file, for whoever gives the talk elsewhere or only reads it. */
export default function ExportRoom({ projectId }: { projectId: string }) {
  const { player } = useProjectFilm(projectId);
  const { film } = usePlayerState(player);
  const hasSlides = useSelect((store) => scenesOf(store, projectId).length > 0);
  if (!hasSlides) {
    return (
      <EmptyState
        art={<EmptyReview size="100%" />}
        line="No slides yet. Write a line, and it is your first one."
        action={
          <RoomLink room="script" look="primary">
            Write the first line
          </RoomLink>
        }
      />
    );
  }
  const slides = film ? clicksOf(film).length : 0;
  return (
    <section className="talk-out" aria-label="Export">
      <h2>{slides === 1 ? "1 slide" : `${slides} slides`}</h2>
      <ExportTalk projectId={projectId} />
    </section>
  );
}
