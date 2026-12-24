import type { ReactNode } from "react";
import { posterOf, shapeOf, stillOf, Wave } from "../media";
import { useShared } from "../motion";
import type { EntityOf } from "../protocol";
import { pageHref } from "../shell/router";
import { useSelect } from "../store";
import { is } from "../ui/is";

type Subject = EntityOf<"character"> | EntityOf<"set">;

/** One person or place, large. A click grows the picture into their page. */
export function Portrait({ subject, detail }: { subject: Subject; detail?: ReactNode }) {
  const { id, kind, data } = subject;
  const lead = useSelect((store) => {
    const assets = data.referenceAssetIds.flatMap((ref) => store.get("asset", ref) ?? []);
    return assets.find((asset) => posterOf(asset.data)) ?? assets[0];
  });
  const share = useShared(`${kind}:${id}`, lead ? shapeOf(lead.data) : 16 / 9);
  const picture = lead && stillOf(lead.data);
  return (
    <a {...is(kind, id)} className="portrait" href={pageHref(kind === "character" ? "cast" : "sets", id)}>
      <span className="portrait-picture" ref={share}>
        {picture ? (
          <img src={picture} alt="" draggable={false} />
        ) : lead?.data.media === "audio" ? (
          <Wave id={lead.id} peaks={lead.data.derived.peaks} />
        ) : (
          <b aria-hidden="true">{(data.name || "?").slice(0, 1)}</b>
        )}
      </span>
      <span className="portrait-name">{data.name || "Unnamed"}</span>
      {detail}
    </a>
  );
}
