import { useRef, useState } from "react";
import { type Drop, useDropTarget } from "../media";
import { leaveFrom, visualRect } from "../motion";
import { EditableText } from "../shell/EditableText";
import { useCommands } from "../shell/commands";
import { go, hrefTo } from "../shell/router";
import { useEntity, useSelect, useStore } from "../store";
import { IconButton } from "../ui";
import { BareButton } from "../ui/Button";
import { ArrowLeft, X } from "../ui/icons";
import { Artwork } from "./Artwork";
import { KitMenu } from "./KitMenu";
import { MadePictures } from "./NewPicture";
import { optionsFrom } from "./options";
import { PictureSource } from "./PictureSource";
import { shapeFor, SIZES, type SizeId, sizeNamed } from "./sizes";
import { useKit } from "./use-kit";
import { useAddPicture, useStartPicture } from "./use-picture";
import type { Version } from "./version";
import { addVersion, versionsIn } from "./versions";
import { wordsFrom } from "./words";

const DESIGN_NAMES: Record<Version["design"], string> = { full: "Full picture", half: "Half and half", big: "Big words", framed: "Framed", duo: "Two colors" };

/** His words, his picture and his brand, already laid out in five ways. Picking one is the only step. */
export function Start({ projectId }: { projectId: string }) {
  const store = useStore();
  const project = useEntity("project", projectId);
  const idea = project?.data.idea ?? "";
  const picture = useStartPicture(projectId);
  const add = useAddPicture(projectId);
  const kit = useKit(projectId);
  const latest = useSelect((each) => versionsIn(each, projectId).at(-1)?.cut);
  const [shape, setShape] = useState<SizeId>(() => shapeFor(idea));
  const wall = useRef<HTMLUListElement>(null);
  const { over, target } = useDropTarget((drop: Drop) => add.drop(drop));
  if (!project) return null;

  const said = wordsFrom(idea);
  const words = said.title ? said : { ...said, title: project.data.title };
  const options = optionsFrom({
    words,
    ...(picture?.id && { picture: { id: picture.id, ...(picture.look && { tones: picture.look.tones }) } }),
    ...(picture && !picture.id && { picture: { id: "", ...(picture.look && { tones: picture.look.tones }) } }),
    found: picture?.look?.colors,
    kit: kit.kit && { colors: kit.kit.data.colors.map(({ hex }) => hex), claims: kit.kit.data.claims },
    marks: kit.marks,
    faces: kit.faces,
    size: sizeNamed(shape),
  });

  const pick = (version: Version, index: number) => {
    if (picture && !picture.id) {
      store.say("Your picture is still on its way to the studio. One moment.");
      return;
    }
    store.endBurst();
    const tile = wall.current?.children[index]?.querySelector(".tile-art");
    const id = addVersion(store, projectId, version, kit.kit?.id);
    // The one he picked grows into the big one.
    if (tile) leaveFrom(`art:${id}`, visualRect(tile));
    go(hrefTo({ cut: id, view: undefined }));
  };
  useStartKeys(options, pick);

  const ratio = sizeNamed(shape).width / sizeNamed(shape).height;
  return (
    <div className="start" style={{ "--ratio": ratio }} data-tall={ratio < 0.9 ? "" : undefined} data-over={over ? "" : undefined} {...target} onPaste={(event) => {
      if (event.clipboardData.files.length === 0) return;
      // It is taken, so nobody else on the page has to.
      event.preventDefault();
      add.files([...event.clipboardData.files]);
    }}>
      {latest && <IconButton className="start-back" label="Back to your versions" keys="escape" icon={<ArrowLeft />} onClick={() => go(hrefTo({ view: undefined }))} />}
      <div className="start-words" data-long={idea.length > 90 ? "" : undefined}>
        <EditableText kind="project" id={projectId} field="idea" label="The words on it" placeholder="What should it say?" multiline />
      </div>
      <div className="start-from">
        {picture ? (
          <span className="start-picture" data-coming={picture.id ? undefined : ""}>
            <img src={picture.url} alt="The picture on it" />
            <IconButton label="Take the picture out" icon={<X />} onClick={add.clear} />
          </span>
        ) : null}
        <PictureSource
          projectId={projectId}
          label={picture ? "Another picture" : "Add a picture"}
          size={sizeNamed(shape)}
          onAsset={add.asset}
          onFrame={add.frame}
        />
        <KitMenu choice={kit} />
        <div className="shapes" role="radiogroup" aria-label="Shape">
          {SIZES.map(({ id, name, shape: ratioText, width, height }) => (
            <BareButton key={id} type="button" role="radio" aria-checked={id === shape} aria-label={`${name}, ${ratioText}`} data-tip={`${name} ${ratioText}`} onClick={() => setShape(id)}>
              <i style={{ aspectRatio: `${width} / ${height}` }} />
            </BareButton>
          ))}
        </div>
      </div>
      <MadePictures projectId={projectId} currentId={picture?.id} onUse={add.asset} />
      <ul className="start-wall" ref={wall}>
        {options.map((version, index) => (
          <li key={version.design} style={{ "--order": index }}>
            <BareButton type="button" aria-label={DESIGN_NAMES[version.design]} onClick={() => pick(version, index)}>
              <span className="tile-art">
                <Artwork version={version} pictureUrl={picture?.url} />
              </span>
            </BareButton>
          </li>
        ))}
      </ul>
    </div>
  );
}

function useStartKeys(options: readonly Version[], pick: (version: Version, index: number) => void): void {
  useCommands([
    ...options.map((version, index) => ({ id: `option-${index + 1}`, title: `Start with “${DESIGN_NAMES[version.design]}”`, group: "Picture", keys: String(index + 1), run: () => pick(version, index) })),
    { id: "start-back", title: "Back to your versions", group: "Picture", keys: "escape", run: () => go(hrefTo({ view: undefined })) },
  ]);
}
