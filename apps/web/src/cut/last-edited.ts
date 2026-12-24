/**
 * The cut he edited last in a project, on this device. The studio's copy only says who wrote to a cut last,
 * and that is often the worker with a finished render.
 */
const keyOf = (projectId: string) => `alm.cut.last.${projectId}`;

export function rememberEdited(projectId: string, cutId: string): void {
  try {
    localStorage.setItem(keyOf(projectId), cutId);
  } catch {
    // Then the room opens as if he had not been there.
  }
}

export function lastEdited(projectId: string): string | null {
  try {
    return localStorage.getItem(keyOf(projectId));
  } catch {
    return null;
  }
}
