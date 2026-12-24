import type { SeatId } from "../art";
import type { DataOf } from "../protocol";

/** Who sits on the panel, in the order they sit. The ids are in docs/protocol.md. */
export const SEATS: Record<SeatId, { title: string; asks: string }> = {
  coldViewer: { title: "Cold viewer", asks: "What did I just watch?" },
  continuity: { title: "Continuity", asks: "Wasn’t that in the other hand?" },
  brandAndClaims: { title: "Brand and claims", asks: "Would the client say that?" },
  rightsAndLikeness: { title: "Rights and likeness", asks: "Is that song ours?" },
  soundOff: { title: "Sound off", asks: "Does it work on mute?" },
  pace: { title: "Pace", asks: "Are we there yet?" },
};

export const SEAT_IDS = Object.keys(SEATS) as SeatId[];

export function seatOf({ source, seat }: DataOf<"note">): SeatId | undefined {
  return source === "panel" ? SEAT_IDS.find((id) => id === seat) : undefined;
}
