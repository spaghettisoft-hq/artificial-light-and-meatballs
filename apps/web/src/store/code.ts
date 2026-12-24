/**
 * What this page runs. The build puts a hash of everything into the name of its script, so another name is
 * other code. Undefined where nothing was built, as in a test, or where there is no page at all, as in a simulation.
 */
export const codeOf = (page = globalThis.document as Document | undefined): string | undefined => page?.querySelector('script[type="module"][src]')?.getAttribute("src") ?? undefined;
