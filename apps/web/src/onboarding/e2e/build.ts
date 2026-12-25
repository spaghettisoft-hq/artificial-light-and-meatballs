import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { repo } from "../../test/open-stack";

/** The app as people get it, once for every test. */
export default function build(): void {
  execFileSync(process.execPath, [join(repo, "apps/web/node_modules/vite/bin/vite.js"), "build", "--logLevel", "error", join(repo, "apps/web")], { stdio: "inherit" });
}
