import { type Command, useCommands } from "../shell/commands";
import type { Talk } from "./talk";

export const GROUP = "Rehearse";

/** A clicker that is held down, or a key that bounces, must not run through the talk. */
function once(run: () => void): Command["run"] {
  return (event) => {
    if (!event?.repeat) run();
  };
}

/** What a clicker sends. Both windows answer to it, because either may have the keyboard. */
export function talkCommands(talk: Talk): Command[] {
  const command = (id: string, title: string, keys: string[], run: () => void): Command => ({
    id: `talk-${id}`, title, group: GROUP, keys, wins: true, run: once(run),
  });
  return [
    command("next", "Next slide", ["pagedown", "arrowright", "space"], () => talk.next()),
    command("back", "Slide before", ["pageup", "arrowleft"], () => talk.back()),
    command("first", "First slide", ["home"], () => talk.go(0)),
    command("last", "Last slide", ["end"], () => talk.go(talk.getState().clicks.length - 1)),
    command("black", "Black out", ["b", "."], () => talk.toggleBlack()),
  ];
}

export function useTalkKeys(commands: readonly Command[]): void {
  useCommands(commands.map((each) => ({ ...each, wins: true })));
}
