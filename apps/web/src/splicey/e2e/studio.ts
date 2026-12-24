import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Ask, AskAnswer, SpliceyAnswer, SpliceyContext } from "../../protocol/splicey";
import { openStack, repo } from "../../test/open-stack";

type Claimed = { lease: string; job: { id: string; data: { input: { prompt: string; context: SpliceyContext } } } };

/** Long enough to be seen by a test on a busy Mac. */
const SEEN_MS = 1200;
const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));

/** A throwaway studio, and somebody who answers from what the page sent of the screen. */
export default async function startStudio(): Promise<() => Promise<void>> {
  execFileSync(process.execPath, [join(repo, "apps/web/node_modules/vite/bin/vite.js"), "build", "--logLevel", "error", join(repo, "apps/web")], { stdio: "inherit" });
  const { url, stop } = await openStack(["--no-seed", "--web", "built"], { folder: await mkdtemp(join(tmpdir(), "alm-e2e-splicey-")) });
  process.env.ALM_E2E_URL = url;
  const post = async (path: string, body: object): Promise<unknown> => {
    const response = await fetch(url + path, { method: "POST", headers: { "Content-Type": "application/json", "X-ALM": "1", "X-ALM-Agent": "worker" }, body: JSON.stringify(body) });
    if (response.status >= 400) throw new Error(`${path}: ${response.status} ${await response.text()}`);
    return response.status === 200 ? response.json() : undefined;
  };
  const work = async ({ lease, job: { id, data } }: Claimed): Promise<void> => {
    const { prompt, context: { step, map, marks = [], pictures = [] } } = data.input;
    const answer: SpliceyAnswer = { reply: "", offers: [], about: [], changeIds: [] };
    // "Do {…}" is an ask of the page, word for word.
    if (step === "say" && prompt.startsWith("Do ")) {
      const ask = JSON.parse(prompt.slice(3)) as Ask;
      const { answer: page } = (await post(`/api/worker/jobs/${id}/ask`, { lease, id: randomUUID(), ask })) as { answer: AskAnswer };
      answer.reply = `${page.isDone ? "Done" : "Not done"}. ${page.says} It is on ${page.map?.page}.`;
    } else if (step === "say" && prompt.startsWith("Write ")) {
      // His own work, signed as his and by the lease of this turn.
      const changeId = randomUUID();
      const response = await fetch(`${url}/api/changes`, { method: "POST", headers: { "Content-Type": "application/json", "X-ALM": "1", "X-ALM-Agent": "Splicey", "X-ALM-Lease": lease }, body: JSON.stringify({ id: changeId, label: "Write", ops: [JSON.parse(prompt.slice(6))] }) });
      answer.reply = response.ok ? "Written." : `Not written: ${await response.text()}`;
      answer.changeIds = [changeId];
    } else if (step === "say") {
      const on = marks.flatMap((mark) => mark.on.map((one) => ({ ...one, thing: map?.things.find(({ name }) => name === one.name) })));
      answer.reply = [
        `You said “${prompt}” on ${map?.page}.`,
        ...on.map(({ thing, part, time }) => `${[thing?.is, thing?.label, part, time && `${time.from} s to ${time.to} s`].filter(Boolean).join(", ")}.`),
        ...(pictures.length > 0 ? [`With ${pictures.length} picture.`] : []),
      ].join(" ");
      answer.about = on.flatMap(({ name, thing }) => (thing?.is === "scene" ? [{ name }] : []));
      answer.offers = [{ label: "That one" }];
      const words = answer.reply.split(" ");
      await post(`/api/worker/jobs/${id}/said`, { lease, reply: "", doing: "Looking at the page" });
      await wait(SEEN_MS);
      await post(`/api/worker/jobs/${id}/said`, { lease, reply: `${words.slice(0, 3).join(" ")}…` });
      await wait(SEEN_MS);
    }
    await post(`/api/worker/jobs/${id}`, { lease, status: "succeeded", result: answer });
  };
  let isOver = false;
  const loop = (async () => {
    while (!isOver) {
      const claimed = (await post("/api/worker/claim", { worker: "pretend", types: ["crew"] }).catch(() => undefined)) as Claimed | undefined;
      if (claimed) void work(claimed).catch((error: unknown) => {
        // The director stopped him, and this is how he hears it.
        if (!String(error).includes("lease_lost")) console.error(error);
      });
      else await wait(40);
    }
  })();
  return async () => {
    isOver = true;
    await loop;
    await stop();
  };
}
