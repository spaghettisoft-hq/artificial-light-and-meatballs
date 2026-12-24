import { useState } from "react";
import { filmBefore, hrefOf, pageHref } from "../shell/router";
import { useEntity } from "../store";
import { ArrowLeft } from "../ui/icons";

/** The way back: to the frame of the film he came from, or else to everyone. */
export function Back({ page }: { page: "cast" | "sets" }) {
  const [film] = useState(filmBefore);
  const title = useEntity("project", film?.id)?.data.title;
  return (
    <a className="dossier-back" href={film && title ? hrefOf(film) : pageHref(page)}>
      <ArrowLeft />
      {(film && title) || (page === "cast" ? "Cast" : "Sets")}
    </a>
  );
}
