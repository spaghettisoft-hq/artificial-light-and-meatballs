import { expect, type Locator, type Page, test } from "../../test/browser";

type Job = { when: string; steps: number; budget: number; ms: number };

/**
 * the director at the studio. It counts as `docs/experience.md` does: a click, a drag or a key is a step, and
 * typing his own words is not. A job that takes more steps than its budget there fails the walk.
 */
export class Walk {
  private readonly jobs: Job[] = [];
  private steps = 0;

  constructor(readonly page: Page) {}

  async job(when: string, budget: number, act: () => Promise<void>): Promise<void> {
    await test.step(when, async () => {
      this.steps = 0;
      const start = performance.now();
      await act();
      const job = { when, budget, steps: this.steps, ms: Math.round(performance.now() - start) };
      this.jobs.push(job);
      expect(job.steps, `“${when}” has a budget of ${budget}`).toBeLessThanOrEqual(budget);
    });
  }

  async click(target: Locator): Promise<void> {
    this.steps += 1;
    await target.click();
  }

  async press(key: string): Promise<void> {
    this.steps += 1;
    await this.page.keyboard.press(key);
  }

  async type(words: string): Promise<void> {
    await this.page.keyboard.type(words, { delay: 8 });
  }

  report(): string {
    const rows = this.jobs.map(({ when, steps, budget, ms }) => `${String(steps).padStart(5)} of ${budget}  ${(ms / 1000).toFixed(1).padStart(6)} s  ${when}`);
    return ["    steps       time  job", ...rows].join("\n");
  }
}
