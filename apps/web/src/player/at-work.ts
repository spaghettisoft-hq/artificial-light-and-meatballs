/* Players that run, or that wait for him to go on, as in a talk. Whoever only asks doesn't load a player. */
const working = new Set<object>();

export function setAtWork(player: object, isAtWork: boolean): void {
  if (isAtWork) working.add(player);
  else working.delete(player);
}

export const isPlayerAtWork = (): boolean => working.size > 0;
