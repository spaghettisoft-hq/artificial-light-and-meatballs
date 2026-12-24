import { Suspense } from "react";
import { lazily } from "../shell/rooms";
import { useStore } from "../store";
import { useSpliceyOn } from "./switch";

const load = () => import("./Splicey");

/** One assistant over the whole app. Where the director turned him off in Settings he is nowhere, and costs nothing. */
export function Splicey() {
  const isOn = useSpliceyOn();
  const store = useStore();
  if (!isOn) return null;
  const OnCall = lazily(load);
  return <Suspense><OnCall store={store} /></Suspense>;
}
