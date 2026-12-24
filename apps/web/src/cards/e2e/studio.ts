import { execFileSync } from "node:child_process";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openStack, repo } from "../../test/open-stack";
import { addMockup, ANSWERS, DRAWN_MS, picture, sound } from "./film";

type Claimed = { lease: string; job: { id: string; data: { type: string; input: { prompt?: string; context?: { step?: string }; characterId?: string; over?: string; note?: unknown } } } };

/** A throwaway studio, and somebody who answers what he says and draws. */
export default async function startStudio(): Promise<() => Promise<void>> {
  execFileSync(process.execPath, [join(repo, "apps/web/node_modules/vite/bin/vite.js"), "build", "--logLevel", "error", join(repo, "apps/web")], { stdio: "inherit" });
  const { url, stop } = await openStack(["--no-seed", "--web", "built"], { folder: await mkdtemp(join(tmpdir(), "alm-e2e-cards-")) });
  process.env.ALM_E2E_URL = url;
  let isOver = false;
  const post = async (path: string, body: object): Promise<unknown> => {
    const response = await fetch(url + path, { method: "POST", headers: { "Content-Type": "application/json", "X-ALM": "1", "X-ALM-Agent": "worker" }, body: JSON.stringify(body) });
    return response.status === 200 ? response.json() : undefined;
  };
  const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));
  const work = async ({ lease, job: { id, data } }: Claimed): Promise<void> => {
    const tell = (step: object) => post(`/api/worker/jobs/${id}`, { lease, ...step });
    await tell({ status: "running" });
    if (data.type === "draw") {
      await wait(DRAWN_MS);
      await tell({ status: "succeeded", result: { assetId: await picture(url) } });
      return;
    }
    if (data.type === "mockup") {
      const { characterId = "", over, note } = data.input;
      await wait(DRAWN_MS);
      await addMockup(url, characterId, { ...(over && { over }), ...(note !== undefined && { note }) });
      await tell({ status: "succeeded", result: {} });
      return;
    }
    if (data.type === "voice") return void (await tell({ status: "succeeded", result: { assetId: await sound(url) } }));
    const said = data.input.prompt?.split("The director says:").at(-1) ?? "";
    const [, reply = "none"] = ANSWERS.find(([words]) => said.includes(words)) ?? [];
    await wait(300);
    await tell({ status: "succeeded", result: { reply: data.input.context?.step === "say" ? reply : "", changeIds: [], places: [] } });
  };
  const loop = (async () => {
    while (!isOver) {
      const claimed = (await post("/api/worker/claim", { worker: "pretend", types: ["crew", "draw", "voice", "mockup"] }).catch(() => undefined)) as Claimed | undefined;
      if (claimed) void work(claimed).catch(() => undefined);
      else await wait(40);
    }
  })();
  return async () => {
    isOver = true;
    await loop;
    await stop();
  };
}
