/** The folder of the worker's bundle, or nothing when this runs from its source. Every script of the bundle lies in it. */
const bundle = import.meta.url.endsWith(".ts") ? undefined : new URL("./", import.meta.url);

/** Where a file is that ALM needs at run time: by its path in the bundle, or in the source. `scripts/bundle.mjs` puts it there. */
export const shipped = (inBundle: string, inSource: URL): URL => (bundle ? new URL(inBundle, bundle) : inSource);

/** A folder that only the bundle has. */
export const onlyInBundle = (path: string): URL | undefined => bundle && new URL(path, bundle);
