import { createContext, type ReactNode, use, useCallback, useMemo, useRef, useState } from "react";
import { Picker } from "../library/Picker";
import { ownCopy } from "../images/own-copy";
import type { Drop } from "../media";
import { type DataOf, type EntityOf, newId, type PatchOf } from "../protocol";
import { losesSound, type Store, useStore } from "../store";
import { decideFront } from "./front-choice";
import { useLookId } from "./in-look";
import { inLook, patchInLook } from "./looks";
import { fits, type Moved, putIn, type Target } from "./sheet";
import { suggest } from "./suggest";

type Placing = {
  /** The picture he has picked up. While there is one, every place that can take it shows itself. */
  held: { id: string; data: DataOf<"asset"> } | null;
  /** Where that one probably goes. */
  guess: Target | null;
  hold: (assetId: string | null) => void;
  put: (target: Target, assetIds: readonly string[]) => void;
  /** Whatever he let go of over a place: pictures from here, or files from outside. */
  drop: (target: Target | null, what: Drop) => void;
  /** Lets him choose a picture for a place, from everything there is. */
  find: (target: Target, beside: HTMLElement) => void;
};

const Context = createContext<Placing | null>(null);

export function usePlacing(): Placing {
  const placing = use(Context);
  if (!placing) throw new Error("Places are only on a character's sheet.");
  return placing;
}

/** Moves pictures to their places on the sheet: dragged, with two presses, or picked from the library. */
export function PlacingProvider({ character, children }: { character: EntityOf<"character">; children: ReactNode }) {
  const store = useStore();
  const { id, projectId } = character;
  const [heldId, hold] = useState<string | null>(null);
  const [target, setTarget] = useState<Target | null>(null);
  const anchor = useRef<HTMLElement>(null);

  const lookId = useLookId();

  const placing = useMemo<Placing>(() => {
    const kept = (patch: PatchOf<"character">) => patchInLook(store.get("character", id)?.data ?? character.data, lookId, patch);
    const isNew = character.data.stage === "mockup";
    const put: Placing["put"] = (where, assetIds) => {
      hold(null);
      const pictures = assetIds.filter((each) => {
        const asset = store.get("asset", each);
        return asset && fits(asset.data, where);
      });
      if (pictures.some((each) => store.get("asset", each)?.data.photoOfPerson)) store.say("That is a photo of a real person, so it stays a reference photo. It waits here to compare with.");
      if (pictures.length > 0) store.change(pictures.length > 1 ? "Place pictures" : "Place a picture", (tx) => tx.patch("character", id, kept({ ...placed(store, id, lookId, where, pictures), ...(isNew && where.place === "front" && { stage: "approved" }) })));
      // Also when he goes back to an older one, he has chosen.
      const now = store.get("character", id)?.data;
      if (now && where.place === "front" && pictures.some((each) => !store.get("asset", each)?.data.photoOfPerson)) decideFront(id, lookId, inLook(now, lookId));
    };
    const upload = (where: Target | null, files: readonly File[]) => {
      const project = store.get("project", projectId)?.data;
      for (const file of files) {
        const silentOnly = losesSound(file, project);
        // For somebody who isn't drawn yet it is what they are drawn from, and nothing else ever is. He can say it is no photo.
        const onStored = (assetId: string) => {
          if (where) put(where, [assetId]);
          else if (isNew && file.type.startsWith("image/")) store.change("Draw them from a photo", (tx) => tx.patch("asset", assetId, { photoOfPerson: true }));
        };
        void store.uploads.add([file], { projectId: character.projectId, silentOnly, goal: { to: "entity", kind: "character", id }, onStored });
      }
    };
    const bring = async (where: Target | null, assetIds: readonly string[]) => {
      const wanted = assetIds.flatMap((each) => store.get("asset", each) ?? []);
      // What is a film's own gets a copy that carries its rights and says where it came from.
      const isHere = wanted.every(({ projectId: home }) => home === null || home === projectId);
      const ids = isHere ? wanted.map(({ id: each }) => each) : (await Promise.all(wanted.map((each) => ownCopy(store, projectId, each.id)))).filter((each) => each !== null);
      const known = store.get("character", id)?.data.referenceAssetIds ?? [];
      if (where) put(where, ids);
      else if (ids.some((each) => !known.includes(each))) store.change("Add pictures", (tx) => tx.patch("character", id, kept({ referenceAssetIds: [...new Set([...known, ...ids])] })));
    };
    const held = store.get("asset", heldId ?? undefined) ?? null;
    return {
      held,
      guess: held && suggest(held.data),
      hold,
      put,
      drop: (where, { files, carried }) => {
        hold(null);
        if (carried?.kind === "asset") void bring(where, carried.ids);
        upload(where, files);
      },
      find: (where, beside) => {
        anchor.current = beside;
        setTarget(where);
      },
    };
  }, [store, character, id, projectId, heldId, lookId]);

  return (
    <Context value={placing}>
      {children}
      <Picker
        open={target !== null}
        onClose={useCallback(() => setTarget(null), [])}
        anchor={anchor}
        label="Choose a picture"
        kinds={["asset"]}
        media={target?.place === "clip" ? "video" : "image"}
        projectId={character.projectId}
        onPick={({ ids }) => {
          setTarget(null);
          placing.drop(target, { files: [], carried: { kind: "asset", ids } });
        }}
      />
    </Context>
  );
}

function placed(store: Store, id: string, lookId: string | undefined, where: Target, assetIds: readonly string[]) {
  const person = store.get("character", id)?.data;
  const data = person && inLook(person, lookId);
  // The first is the one he means. It goes in last, so the others wait behind it.
  return assetIds.toReversed().reduce<Partial<Moved>>(
    (patch, assetId) => (data ? putIn({ ...data, ...patch }, where, assetId, { newId, isPhoto: store.get("asset", assetId)?.data.photoOfPerson === true }) : patch),
    {},
  );
}
