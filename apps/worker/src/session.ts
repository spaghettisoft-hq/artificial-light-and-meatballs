import { readFile } from "node:fs/promises";
import * as z from "zod/mini";

/** Where ALM is, and the secret that lets this worker in as an agent. */
export type Session = { origin: string; agent?: string };

export type FindSession = () => Promise<Session>;

/** The secret goes to this machine and nowhere else, whatever the file says. */
const session = z.object({ origin: z.string().check(z.regex(/^http:\/\/127\.0\.0\.1:\d+$/)), agent: z.string().check(z.minLength(1)) });

/** Reads the file anew each time. A server that starts again has another secret, and maybe another port. */
export const sessionIn = (path: string): FindSession => async () => session.parse(JSON.parse(await readFile(path, "utf8")));
