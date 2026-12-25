#!/usr/bin/env node
// Behaves like the Higgsfield CLI on a bad day. The prompt says which one.
import { spawn } from "node:child_process";
import { appendFileSync } from "node:fs";

const args = process.argv.slice(2);
const prompt = args[args.indexOf("--prompt") + 1] ?? "";
const ID = "00000000-0000-4000-8000-00000000000a";
const end = (code, out, error) => {
  if (out) process.stdout.write(out);
  if (error) process.stderr.write(`Error: ${error}\n`);
  process.exitCode = code;
};
/** Every call that would have cost money, for a test to count. An unknown setting is turned away before it is sent. */
if (args[1] === "create" && prompt !== "unknown setting" && process.env.HIGGSFIELD_FAKE_LEDGER) appendFileSync(process.env.HIGGSFIELD_FAKE_LEDGER, `${prompt}\n`);

if (args[0] === "account" && process.env.HIGGSFIELD_FAKE_SIGNED_OUT) end(1, "", "Not authenticated. Run auth login");
else if (args[0] === "account") end(0, '{"credits": 12.5}\n');
else if (args[1] === "cost" && prompt === "good") end(0, '{"credits": 18.75}\n');
else if (prompt === "id then error") end(3, `["${ID}"]\n`, "Failed to read the result");
else if (prompt === "id in broken json") end(1, `{"id": "${ID}", "sta`, "unexpected EOF");
else if (prompt === "two ids then error") end(3, JSON.stringify([ID, ID.replace(/a$/, "b")]), "Something else");
else if (prompt === "request id") end(3, `{"error": "Bad gateway", "request_id": "${ID}"}`, "Bad gateway");
else if (prompt === "request id in broken json") end(3, `{"request_id": "${ID}", "err`, "Bad gateway");
else if (prompt === "error with an id") end(3, `{"error": "Bad gateway", "id": "${ID}"}`, "Bad gateway");
else if (prompt === "only an error") end(3, "", "Content policy violation");
else if (prompt === "exit 4") end(4, "", "Something the CLI never said before");
else if (prompt === "unknown setting") end(4, "", "Unknown params: bogus");
else if (prompt === "hangs") {
  // As npm's wrapper does: the real program is a child that holds the output open.
  const child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60_000)"], { stdio: "inherit" });
  if (process.env.HIGGSFIELD_FAKE_LEDGER) appendFileSync(process.env.HIGGSFIELD_FAKE_LEDGER, `pid ${child.pid}\n`);
} else end(0, `["${ID}"]\n`);
