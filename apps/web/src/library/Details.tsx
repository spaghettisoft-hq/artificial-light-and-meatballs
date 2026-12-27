import { downloadUrl, lengthText, sizeText, typeText } from "../media";
import { type EntityOf, fxHashIn, priceAt } from "../protocol";
import { EditableText } from "../shell/EditableText";
import { useSelect, useStore } from "../store";
import { MenuButton } from "../ui";
import { Ellipsis } from "../ui/icons";
import { type Rights, setRights } from "./rights";
import { RightsChoice } from "./RightsChoice";
import { takeOf, usesIn } from "./uses";

type DetailsProps = { asset: EntityOf<"asset">; onRights: (rights: Rights) => void; onDelete: () => void };

/** Everything worth knowing about one file, in the order the director asks: what, may I, from where, where used. */
export function Details({ asset, onRights, onDelete }: DetailsProps) {
  const { id, data } = asset;
  const uses = useSelect((store) => usesIn(store).of(id));
  const take = useSelect((store) => (data.origin === "generated" ? takeOf(store, id) : undefined));
  const download = downloadUrl(data);
  const facts = [
    lengthText(data),
    data.width && data.height ? `${data.width} × ${data.height}` : "",
    data.media === "document" ? typeText(data) : "",
    sizeText(data.bytes),
    data.silentOnly ? "Silent" : "",
  ].filter(Boolean);
  return (
    <div className="details">
      <header>
        <h2>
          <EditableText kind="asset" id={id} field="name" label="File name" />
        </h2>
        <MenuButton
          label="More for this file"
          icon={<Ellipsis />}
          align="end"
          items={[
            ...(download ? [{ id: "download", label: "Download", onSelect: () => window.location.assign(download) }] : []),
            { id: "delete", label: "Delete", danger: true, onSelect: onDelete },
          ]}
        />
      </header>
      <p className="data">{facts.join("  ·  ")}</p>
      <section aria-label="Rights">
        <RightsChoice value={data.rights} onChoose={onRights} />
        <div className="details-note">
          <EditableText kind="asset" id={id} field="rightsNote" label="Rights note" placeholder="Who says so, or what is missing" multiline />
        </div>
      </section>
      <section aria-label="Where it came from">
        <h3>From</h3>
        <p>
          {originText(asset, take)}
          {data.sourceUrl && (
            <>
              {" "}
              <a className="link" href={data.sourceUrl} target="_blank" rel="noreferrer">
                {hostOf(data.sourceUrl)}
              </a>
            </>
          )}
        </p>
        {data.origin === "generated" && (
          <p className="data">{take?.data.recipe.costCenticredits === undefined ? "Cost not recorded" : priceAt(take.data.recipe.provider, take.data.recipe.costCenticredits)}</p>
        )}
      </section>
      <section aria-label="Where it is used">
        <h3>Used in</h3>
        {uses.length === 0 ? (
          <p>Nothing yet</p>
        ) : (
          <ul className="details-uses">
            {uses.map(({ key, where, what, href }) => (
              <li key={key}>
                <a href={href}>
                  <b>{where}</b> <span>{what}</span>
                </a>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

const ORIGINS: Record<EntityOf<"asset">["data"]["origin"], string> = {
  upload: "Added",
  generated: "Generated",
  import: "Imported",
  render: "Rendered in ALM",
  scratch: "A scratch voice, made in ALM",
};

function originText({ id, data }: EntityOf<"asset">, take: EntityOf<"take"> | undefined): string {
  // It was generated once, and what ALM put on it since is what makes this file another one.
  const made = fxHashIn(data.tags) ? "Fixed with effects in ALM" : take ? `Generated with ${take.data.recipe.model}` : ORIGINS[data.origin];
  const at = madeAt(id);
  return at ? `${made}, ${at.toLocaleDateString("en", { day: "numeric", month: "long", year: "numeric" })}` : made;
}

/** A UUIDv7 starts with the moment it was made. */
export function madeAt(id: string): Date | null {
  const hex = id.replaceAll("-", "");
  return /^[0-9a-f]{12}7/i.test(hex) ? new Date(Number.parseInt(hex.slice(0, 12), 16)) : null;
}

const hostOf = (link: string) => (URL.canParse(link) ? new URL(link).hostname.replace(/^www\./, "") : link);

/** The small version of the same answer, beside a tile. */
export function RightsCard({ id }: { id: string }) {
  const store = useStore();
  const rights = useSelect((each) => each.get("asset", id)?.data.rights);
  return (
    <div className="rights-card">
      <RightsChoice value={rights} explain onChoose={(next) => setRights(store, [id], next)} />
      <div className="details-note">
        <EditableText kind="asset" id={id} field="rightsNote" label="Rights note" placeholder="Add a note" multiline />
      </div>
    </div>
  );
}
