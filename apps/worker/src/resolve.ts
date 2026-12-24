import { existsSync, statSync } from "node:fs";
import { registerHooks } from "node:module";
import { fileURLToPath } from "node:url";

/**
 * Lets Node read the web app's TypeScript as it is. Vite allows `./film` for `./film.ts` or
 * `./film/index.ts`, and Node does not. This is the whole reason the worker needs no build.
 */
registerHooks({
  resolve(specifier, context, next) {
    if (/^\.\.?(\/|$)/.test(specifier) && context.parentURL?.startsWith("file:")) {
      const url = new URL(specifier, context.parentURL);
      const path = fileURLToPath(url);
      if (!existsSync(path) || statSync(path).isDirectory()) {
        for (const suffix of [".ts", "/index.ts"]) {
          if (existsSync(path + suffix)) return next(url.href + suffix, context);
        }
      }
    }
    return next(specifier, context);
  },
});
