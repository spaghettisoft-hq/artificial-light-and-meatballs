import { Offline } from "../art";
import { useSelect } from "../store";
import { EmptyState } from "../ui";

/** True when this device has never reached the studio, so there is nothing here to work on yet. */
export const useUnplugged = (): boolean =>
  useSelect((store) => store.status === "offline" && store.cursor === null && store.list("project").length === 0);

export function Unplugged() {
  return <EmptyState art={<Offline size="100%" />} line="The studio is unplugged. ALM needs it once on this device, then works anywhere." />;
}
