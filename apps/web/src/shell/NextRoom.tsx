import { useEntity } from "../store";
import { ArrowRight } from "../ui/icons";
import { roomIn, roomsFor } from "./rooms";
import { hrefOf, usePlace } from "./router";

type Look = "primary" | "plain" | "quiet";

/** The way to another room, at the frame he is on. `open` is what the room does at once. A room that doesn't exist yet has no way to it. */
export function RoomLink({ room, look = "quiet", open, children }: { room: string; look?: Look; open?: string; children: string }) {
  const place = usePlace();
  const type = useEntity("project", place.kind === "project" ? place.id : null)?.data.type;
  if (place.kind !== "project" || !type || !roomsFor(type).some(({ id }) => id === room)) return null;
  const { view: _, open: __, card: ___, ...at } = place.at;
  return (
    <a className={`button button-${look}`} href={hrefOf({ ...place, room, at: { ...at, ...(open && { open }) } })}>
      {children}
      <ArrowRight />
    </a>
  );
}

/** In the address, it makes a cut when there is none, as he asked with "Cut it". */
export const CUT_IT = "cut-it";

const WAYS: Readonly<Record<string, string>> = { board: "See it on the wall", production: "Shoot it", cut: "Cut it", rehearse: "Rehearse it", review: "Watch it through" };

/** What comes after the room he is in, for a room that has nothing left to ask him. */
export function NextRoom({ look }: { look?: Look }) {
  const place = usePlace();
  const type = useEntity("project", place.kind === "project" ? place.id : null)?.data.type;
  if (place.kind !== "project" || !type) return null;
  const rooms = roomsFor(type);
  const next = rooms[rooms.findIndex(({ id }) => id === roomIn(type, place.room)?.id) + 1];
  const words = next && WAYS[next.id];
  if (!words) return null;
  return (
    <RoomLink room={next.id} {...(look && { look })} {...(next.id === "cut" && { open: CUT_IT })}>
      {words}
    </RoomLink>
  );
}
