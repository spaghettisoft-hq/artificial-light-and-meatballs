import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { openStack, repo } from "../../test/open-stack";

/** Starts a throwaway studio, fills it with the demo, and stops exactly what it started. */
export default function startStudio(): Promise<() => Promise<void>> {
  return startStudioWith([]);
}

/** The same with more options for `dev-stack.mjs`, such as the real worker. With `ALM_E2E_URL` set, it uses that one. */
export async function startStudioWith(options: string[]): Promise<() => Promise<void>> {
  if (process.env.ALM_E2E_URL) return () => Promise.resolve();
  const { url, api, stop } = await openStack(options);
  try {
    execFileSync(process.execPath, [join(repo, "apps/web/demo/demo.mjs"), url], { stdio: "ignore" });
  } catch (error) {
    await stop();
    throw error;
  }
  Object.assign(process.env, { ALM_E2E_URL: url, ALM_E2E_API: api });
  return stop;
}
