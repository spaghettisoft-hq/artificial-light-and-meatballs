const KEY = "alm.idea.page";

/*
 * Whether he was writing on a page of idea when this one closed. A reload in the middle of it opens it again,
 * and going to another room puts it aside.
 */

export function wasPage(): boolean {
  try {
    return sessionStorage.getItem(KEY) !== null;
  } catch {
    return false;
  }
}

export function rememberPage(): void {
  try {
    sessionStorage.setItem(KEY, "");
  } catch {
    // Then it waits with its first lines.
  }
}

export function forgetPage(): void {
  try {
    sessionStorage.removeItem(KEY);
  } catch {
    // Nothing was kept either.
  }
}
