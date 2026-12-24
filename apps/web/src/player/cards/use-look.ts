import { useEffect, useMemo, useState } from "react";
import { FACES, type Film, type FilmLook, lookOf } from "../../film";
import { kitOf } from "../../kit/kit-of";
import { mediaUrl } from "../../media";
import { same, useSelect } from "../../store";
import { measureLogo } from "./logo";
import { type CardLook, cardLookOf, loadFonts } from "./look";

/** How words are set in a cut, or in a project's live film. Again once its typefaces have come. */
export function useCardLook(of: { projectId: string } | { look: FilmLook | undefined }): CardLook | undefined {
  const found = useSelect((store) => {
    const project = "projectId" in of ? store.get("project", of.projectId) : undefined;
    const look = "projectId" in of ? project && lookOf(kitOf(store, project.data), store.list("asset"), project) : of.look;
    const media: Record<string, { sha256: string }> = {};
    for (const face of FACES) {
      const id = look?.[face]?.assetId;
      const sha256 = store.get("asset", id)?.data.sha256;
      if (id && sha256) media[id] = { sha256 };
    }
    return look && { look, media };
  }, same);
  const film = found as Pick<Film, "look" | "media"> | undefined;
  const [here, setHere] = useState<typeof film>();
  useEffect(() => {
    if (!film) return undefined;
    let isWanted = true;
    void loadFonts(film, (id) => film.media[id] && mediaUrl(film.media[id].sha256)).then((all) => isWanted && all && setHere(film));
    return () => {
      isWanted = false;
    };
  }, [film]);
  // A new object when the faces are in, so a card that was measured without them is drawn again.
  return useMemo(() => film && cardLookOf(film), [film, here]);
}

/** The mark whose empty edge is known by now, so a card that was drawn before is drawn again. */
export function useMeasured(logo: string | undefined): string | undefined {
  const [known, setKnown] = useState<string>();
  useEffect(() => {
    let isWanted = true;
    if (logo) void measureLogo(logo).then(() => isWanted && setKnown(logo));
    return () => {
      isWanted = false;
    };
  }, [logo]);
  return known;
}
