import { join } from "node:path";
import { startStudioWith } from "../../review/e2e/studio";

const worker = join(import.meta.dirname, "../../../../worker/src/main.ts");

/** A throwaway studio with the real worker, so the finished files are the real thing. */
export default (): Promise<() => Promise<void>> => startStudioWith(["--worker", worker]);
