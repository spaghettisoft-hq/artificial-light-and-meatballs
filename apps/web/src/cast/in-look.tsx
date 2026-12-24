import { createContext, use } from "react";
import type { PatchOf } from "../protocol";
import { useStore } from "../store";
import { patchInLook } from "./looks";
import type { Making } from "./making";

/** The look on this page. Nothing for the first one. */
const LookContext = createContext<string | undefined>(undefined);
export const LookProvider = LookContext;
export const useLookId = (): string | undefined => use(LookContext);

const NOTHING: Making = { isWhole: false, isFront: false, again: [], versions: 0, says: "", failed: "" };
/** What is being made of this person at the moment. */
export const MakingContext = createContext<Making>(NOTHING);
export const useMakingHere = (): Making => use(MakingContext);

/** Puts a change to somebody where the look on the page keeps it. */
export function useInLook(characterId: string): (patch: PatchOf<"character">) => PatchOf<"character"> {
  const store = useStore();
  const lookId = useLookId();
  return (patch) => {
    const data = store.get("character", characterId)?.data;
    return data ? patchInLook(data, lookId, patch) : patch;
  };
}
