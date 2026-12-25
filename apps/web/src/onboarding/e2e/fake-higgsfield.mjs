#!/usr/bin/env node
// Stands in for the Higgsfield CLI. It writes down everything it is asked, names a price, and loses the answer to
// the one call that would cost money.
import { appendFileSync } from "node:fs";

const args = process.argv.slice(2);
const [what, does] = args;
const say = (answer) => process.stdout.write(`${JSON.stringify(answer)}\n`);
if (process.env.HIGGSFIELD_FAKE_LEDGER) appendFileSync(process.env.HIGGSFIELD_FAKE_LEDGER, `${JSON.stringify(args)}\n`);

if (what === "account") say({ credits: 500 });
else if (what === "upload") say({ id: "00000000-0000-4000-8000-00000000000a" });
else if (what === "generate" && does === "cost") say({ credits: 18.75 });
else {
  process.stderr.write("Error: Bad gateway\n");
  process.exitCode = 3;
}
