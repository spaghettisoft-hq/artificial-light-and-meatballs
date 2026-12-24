#!/usr/bin/env node
// The hook has to be in place before Node reads the rest, so the rest is loaded afterwards.
import "./resolve.ts";

const { main } = await import("./start.ts");
await main();
