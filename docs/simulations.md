# Simulations

Some bugs only show when things happen in an odd order: the answer to a change is lost, the page dies, and the studio comes back from a backup. [`tear`](https://github.com/anomalyco/tear) tries thousands of such orders against the real code, looks after every step whether a promise still holds, and cuts a failure down to the few steps that matter.

```sh
node scripts/sims.mjs                      # all of them, as CI does
node scripts/sims.mjs server --runs 500    # more of one side
node scripts/sims.mjs web --seed 7         # one that failed in CI
```

Each runs with one seed that never changes and one that is new every time, and prints both. After that, every **planted bug** has to be found. It needs [Bun](https://bun.sh), and Rust for the server.

| Simulation | What is real | What happens |
| --- | --- | --- |
| `recovery`, `spending`, `leases` in `apps/api/sim` | The whole server without a socket, SQLite, the files and the two secrets of each start | Typing, buying, takes that a provider's filter turns down, calls to a provider with a monthly cap, free work of the ALM Engine that tries to get out to a paid one, two workers and an agent. The server is killed, also halfway through a backup or a recovery, and its file is cut short, written over, gone or put back from before |
| `outbox` in `apps/web/src/store/outbox.tear.ts` | The store, its outbox and merges, IndexedDB and the journal, on two devices | Typing, cutting, turning a scene in 3D while its clip is on the way, undoing and deleting lines that somebody else writes in. Lines go dead, answers get lost, the disk stalls, pages die and the studio comes back from an old backup |

Only the paid providers and, for the web app, the studio are stand-ins. Both remember what they were told, so the code is held against that.

## When one fails

The report has the promise that broke, the steps that break it and a token:

```text
failed: assert:typed-words-survive (assert)
  steps:
    1. cut {"card":"own","who":0}
    2. restore {"back":1}
    3. settle
       failure: w1. went and nobody was asked.
  replay: tear test apps/web/src/store/outbox.tear.ts --test outbox --replay tpbt1_…
```

`npx --prefix apps/web tear test … --replay <token>` does exactly those steps again, in seconds. With `--record <folder>` and then `tear view <folder>` you can go through them one by one. For the server, a token holds only for as long as the choices in `apps/api/sim/src/main.rs` stay the same.

At the end, `scripts/sims.mjs` prints one command for each test that failed and each planted bug it missed. It runs only that test, with the same seed and the same number of runs, so it tries the very same orders without the rest. Run that while you fix it, then the whole of `node scripts/sims.mjs` once more.

Fix the code, add a small test that would have caught it, and run the seed again.

## When you add a promise

1. Check it in `apps/api/sim/src/promises.rs`, or in `check` and `settle` of `outbox.tear.ts`. Give it a name that says what is promised.
2. Plant a bug that breaks it, and add that to `scripts/sims.mjs`. A check that was never seen to fail proves nothing. The server's bugs are changes the simulation makes behind its back, so nothing that ships has a switch for them.
3. If the promise is about something rare, `collect` a label when it happens and give it a share in `cover`. Then a run fails if it hardly ever gets there.
