# Contributing

Bug reports, ideas and pull requests are welcome. For anything larger than a fix, please open an issue first. [The build plan](docs/build-plan.md) says what comes when, and [the decisions](docs/decisions.md) what is settled.

**License.** What you contribute is under the same [MIT license](LICENSE) as the project: inbound = outbound. There is no agreement to sign. Only send work that is yours to give.

## Set up

With [mise](https://mise.jdx.dev), `mise install` gets Node, `cargo-deny` and `gitleaks`. You still need Rust through [rustup](https://rustup.rs), a C compiler and FFmpeg (`ffmpeg-full` on macOS, see below). `mise run check-fast` is the check to run while you work, and `mise run check` the one before a pull request.

Without mise:

| You need | For |
| --- | --- |
| Rust, through [rustup](https://rustup.rs) | `rust-toolchain.toml` picks the version |
| Node 24.18 or a newer 24 | The web app, the worker and all scripts |
| A C compiler, such as Xcode's command line tools on macOS or `cc` on Linux | SQLite, which is built into the API. There is no database to install |
| FFmpeg and FFprobe, with `libx264`, `libwebp`, `zscale` and `drawtext` | The worker, on the `PATH` or in `ALM_FFMPEG_DIR` |
| [Bun](https://bun.sh) | Only the simulations |

On macOS, install FFmpeg with `brew install ffmpeg-full`. The plain `ffmpeg` formula leaves out parts that ALM needs (`zscale`, `drawtext` and `libwebp`, beside `libx264`). Homebrew doesn't link it, so put it on your `PATH`:

```sh
export PATH="$(brew --prefix ffmpeg-full)/bin:$PATH"
```

```sh
npm --prefix apps/web ci && npm --prefix engines ci && npm --prefix apps/worker ci
node engines/node_modules/playwright-core/cli.js install --only-shell chromium

node scripts/check-public-hygiene.mjs --working-tree
cargo fmt --all --check
cargo clippy --workspace --all-targets --locked -- -D warnings
cargo test --workspace --lib --bins --locked
cargo test --workspace --locked --test it
node scripts/sims.mjs
npm --prefix apps/web run typecheck && npm --prefix apps/web test
npm --prefix apps/worker run typecheck && npm --prefix apps/worker test
```

The voice tests need the voice models, about 1 GB. `node engines/voice/install.ts` downloads them.

### What runs where, today

| Part | macOS | Linux | Windows |
| --- | --- | --- | --- |
| Core crates, web app | Yes | Yes | Yes |
| API and its tests | Yes | Yes | Not until M2 |
| Worker and engines | Yes | Partly, and CI doesn't try it here until M2. iPhone photos, Apple sounds and some pictures don't work yet | Not until M2 |
| Desktop app | Yes, on Apple silicon | Not until M2 | Not until M2 |

On Windows you can work on the core crates and the web app. WSL has the rest of what Linux has.

## While you work

Run the test you are changing until it passes, then the check. A focused run is quick feedback and nothing more: `mise run check-fast` still comes before every commit and `mise run check` before a pull request.

Install the packages first, and again when a lockfile changes: `mise run web-packages` and `mise run worker-packages`, or the `npm ci` line above. Worker tests that render also need FFmpeg on the `PATH`.

```sh
# The web app: one file, or one test in it by name
npm --prefix apps/web test -- src/cards/diff.test.ts
npm --prefix apps/web test -- src/cards/diff.test.ts -t "marks the words"

# The worker: one file, or one test by name
(cd apps/worker && node --import ./src/resolve.ts --test test/provider-registry.test.ts)
(cd apps/worker && node --import ./src/resolve.ts --test --test-name-pattern "share an adapter" test/provider-registry.test.ts)

# Rust: one module of the crates' own tests, or of the server's
cargo test --workspace --lib --locked policy::
cargo test -p alm-api --locked --test it drawing::
```

Keep `--workspace` for the crates' own tests. `-p alm-core` builds a copy of its own the first time, apart from the one `check-fast` made.

The full checks take minutes. Run one in the foreground with a timeout longer than that, or hand the same line to a background task that your tool tracks and tells you when it ends, rather than polling it with `sleep`. The log starts fresh each time, and the line ends with the check's own exit code:

```sh
mkdir -p target
mise run check > target/check.log 2>&1; code=$?; tail -n 40 target/check.log; (exit $code)
```

- **Start it once.** A second copy waits on the same build lock, slows both and writes over the same log.
- **Keep the exit code.** In `mise run check | tail`, the code is the one from `tail`. Use the line above, or `set -o pipefail`.
- **On a busy machine,** `MISE_JOBS=1 CARGO_BUILD_JOBS=2` keeps a check from crowding everything else, and takes longer.

## Turn on the push check

```sh
git config core.hooksPath scripts/git-hooks
```

This repository is public, and a push can't be taken back. The hook looks through every commit and file you are about to send:

| It stops | Do this instead |
| --- | --- |
| Commits with an email address that GitHub doesn't hide, also in lines such as `Co-authored-by` (`author-email`, `committer-email`, `trailer-email`) | Use your [noreply address](https://github.com/settings/emails): `git config user.email 123+you@users.noreply.github.com` |
| Commits that credit an AI coding agent, as the author, the committer or in a line such as `Co-authored-by` (`aiAttribution`). A second hook stops these lines when you commit, and CI refuses them too | Take the line out, and commit as yourself |
| Home folders, private network names and addresses, email addresses | Write `/Users/you`, `example.com`, `127.0.0.1` or `192.0.2.1` |
| Keys, databases, recordings and `.env` files | Leave them out. `.env.example` is fine |
| Metadata in pictures, such as EXIF, text and content credentials | Export the picture again without it |
| Binary files other than PNG, JPEG, WebP, ICO, ICNS and WOFF2, and files over 5 MB | Make them in the test that needs them |

**CI is less strict about commit addresses than the hook.** The hook takes only addresses that GitHub hides, because yours can't be taken back once it is public. If you want to show an ordinary address, that is your choice, and CI accepts it in a pull request. The hook doesn't, so run the check yourself with `node scripts/check-public-hygiene.mjs --range origin/main..HEAD`, which is what CI does, and push with `--no-verify`. CI still refuses an address that a machine made up or that belongs to a private network, such as one that ends in `.local` or `.internal`, or starts with `root@`.

A finding shows the place and the rule, and never the text. Maintainers also keep a private list of words outside Git. `scripts/check-public-hygiene.mjs` says how that works. You don't have it, and the check tells you so and goes on.

## Tests

We build a trophy and not a pyramid. In this order:

1. **Whole user flows** against the real API, worker and browser, with fakes only for models and paid providers. A new feature proves itself here.
2. **Randomized simulation** with [`tear`](https://github.com/anomalyco/tear) for the state machines where a bug costs money or words: the spending ledger, the outbox and its merges, job leases, and coming back from a backup. `node scripts/sims.mjs` runs them, and [Simulations](docs/simulations.md) says how to read a failure. It needs [Bun](https://bun.sh).
3. **Small tests of pure logic,** such as frame math, file names, policy rules and parsers.

Please don't send unit tests that mock everything around a piece of glue, or that repeat what the code says. They break on every change and catch nothing.

## Pull requests

- Keep one change in each, and say why it is needed.
- `ci-merge-gate` is the one required check. It runs what your change can break, on Linux, macOS and Windows.
- **From a fork, everything runs without the maintainers' secrets.** Only the private word list is missing, and a notice says so. The first time, a maintainer has to start the run.
- Never add somebody's face, voice, music or logo without a license for it.
- Report a vulnerability [in private](SECURITY.md).
