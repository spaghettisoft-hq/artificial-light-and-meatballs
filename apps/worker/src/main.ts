#!/usr/bin/env node
// The hook has to be in place before Node reads the rest, so the rest is loaded afterwards.
import "./resolve.ts";

if (process.argv.includes("--supervised") || process.env.ALM_SUPERVISED === "1") {
  const { supervise } = await import("./supervise.ts");
  await supervise();
} else {
  const { main } = await import("./start.ts");
  await main();
}
