# Plan: the new Settings, and Gemini for rough cut images

Status: being built since 2026-12-25.

## Goal

Settings says in one paragraph how a film gets made, and every choice in it can be changed where it stands. The first new choice is who draws the rough cut: ChatGPT or Gemini.

It is done when somebody with only a Gemini subscription can connect it in Settings, choose it for images, and get a whole storyboard without ChatGPT. Everything in today's Settings can still be found and changed.

## Settled

- **One paragraph,** with script choices in blue, rough cut in green and final video in violet. A left menu has Film setup, Voice control, Accounts and App, with search above it and filters below.
- **Gemini is the next image generator.** Claude is not offered for images, because it has no image model and its line drawings are weak and slow.
- **Not in this plan:** the OpenAI and Gemini APIs, Higgsfield and fal.ai for rough cuts, and a model on this machine. An option that doesn't work yet isn't shown in the app.
- The prototype is thrown away. The build is new code on the app's own components.

## What the tests showed

Run on 2026-12-25 with Antigravity 1.5.13 and `gemini-4-hydrogen-low`, on a subscription.

| Question | Measured |
| --- | --- |
| Can it draw with every other tool off? | Yes, with `tools: [generate_image]` in the agent file and no permission bypass. Told to run a shell command, it said it had no such tool, and nothing ran. |
| How long does a frame take? | Nine of ten timed frames took 14 to 22 seconds, and one took 41. Four at once were done in 22. |
| How large are they? | 1344 × 756 for 16:9 |
| Can ALM see what is left? | Yes. `agy --output-format json -p "/usage"` lists the weekly and the five-hour limit with their resets, and asks no model. |
| What does a frame use up? | Not known. Four frames changed the numbers less than they wobble by themselves, about half a percent. |
| How many reference pictures? | **Three at most.** With five or eight, the tool refuses, and the model then leaves some out without saying so. |
| Is there a way around that? | Yes. Four people on one numbered sheet, plus the place, came out right: all four faces and clothes, each doing what the scene says. 30 frames of a film with four people were drawn that way, and in the 12 that were looked at one by one nobody was mixed up. |
| Where is the picture? | In Antigravity's own folder. The agent names the path, and it has to be checked against the run's `conversation_id`. |

## Decided on 2026-12-25

- **Photos of people may go to Gemini,** like every other picture that goes along with a drawing. Each online provider says what it is sent, in the picker where it is chosen and in Accounts. That goes for all of them and not only for Gemini.
- **Script approval stays out of this plan.** The rooms are being rebuilt (Script, Rough Cut, Produce, Edit, Publish), and that changes when a film stops for a yes. The new page says nothing about it, and `goAllTheWay` stays as it is.

## PRs, in order

PR 1 begins with the setting itself. PR 2 is built next to the rest of PR 1, and goes in after it. PR 3 waits for PR 2.

### PR 1: Gemini can draw

The riskiest one, so it goes first.

- [x] Files: `providers/registry.json`, `apps/worker/src/agents/`, `apps/worker/src/providers/adapters/agy-cli.ts`, `apps/worker/src/jobs/{draw,empty-set,proof}.ts`, `apps/worker/src/people/`, `apps/worker/src/standing-report.ts`, `apps/web/src/production/drawing.ts`, `apps/web/src/settings/Credits.tsx`, `crates/core/src/settings.rs`, `docs/protocol.md`
- [x] New setting `imagesBy`: a provider that can `draw` for nothing. The default is `codex`, so nothing changes for anybody. A job keeps it like the others. Only when a drawing would have to wait, and the director has chosen somebody else since, does that one draw it.
- [x] `drawFrame` goes to the adapter of that provider. Whoever calls it stops naming `codex`, and each file says who really drew it.
- [x] More than three references become numbered sheets, and the prompt goes by those numbers. If ALM asked for more pictures than the tool was given, the drawing fails and is not kept.
- [x] Every drawing is checked against what the tool was really told. With other words or fewer pictures it is thrown away and tried once more.
- [x] The allowance of Gemini is reported next to that of ChatGPT, and drawings wait by the same rule: what isn't known counts as used up. Paid credits are never used.
- [x] A choice in today's "Drawn by" row, so it can be used before the new page is there. It says what goes to whom.
- [x] Result: choose Gemini, and a storyboard is drawn while ChatGPT is used up.
- [x] Unit: sheets and their numbers, the allowance, and what is refused.
- [x] Live, passed: a film with four people and one place, on a throwaway studio with the real tool. All frames are there, the four can be told apart in each, and ChatGPT was never started.
- [x] Perf: time for 18 frames, four at once. It fails over 3 minutes. Measured: 178 seconds, with the empty place drawn first. A drawing took 34 seconds in the middle, about 25 of them in Google's own tool. There is no baseline from ChatGPT, because its week was used up.

### PR 2: the new page

- [x] Files: `apps/web/src/settings/`, its tests and `apps/web/e2e/settings.e2e.ts`
- [x] The left menu, the paragraph with its pickers, the writers' room with three seats, Accounts, search and filters. It only has settings that work today.
- [x] An account can be connected inside the picker that needs it.
- [x] Every online provider says what it is sent: scripts, scenes, reference pictures, photos of people, voices. What runs on this computer says that it stays here.
- [x] A writer whose account was never connected shows as an empty seat, although the default names all three. The stored setting stays as it is.
- [x] Undo sends the value from before. It never takes back a key, a cap or a sign-in.
- [x] Keys, caps and who does what stay the director's own finger, and Splicey can't press them.
- [x] Result: the approved prototype, with real data.
- [x] Unit: search, and what each choice means.
- [x] Live: in the browser at 1440, 834 and 390 pixels in all three themes. Every setting of the old page is changed and is there after a reload, with a second window open. Then the first start with no account.
- [x] Perf: time until the page can be used, and the longest frame while a picker opens. Baseline: the old page on `main`. It fails when it is more than 100 ms slower, or a frame takes over 50 ms.
- [ ] **Waits for the director's review.**

### PR 3: the summary

- [ ] Files: `apps/web/src/settings/`
- [ ] The panel on the right: images for a film of 18 scenes, spending without approval, private films, disk space, and where things run. Pointing at a choice shows what it would change.
- [ ] Result and live check: each number matches what the app then does, for all three setups of the prototype.
- [ ] Unit: the numbers.
- [ ] Perf: the longest frame while the pointer moves over the choices. Baseline: PR 2. It fails over 50 ms.

## Risks

- **Gemini may count pictures apart from `/usage`.** Then ALM sees room where there is none. So a refusal by the tool is also a limit, and the drawing waits.
- **A scene without a camera looks like the picture of its place.** Gemini then puts the people into that picture and keeps its angle, whatever else the words say. With a camera it moves, though it can leave out a part, such as "from the ceiling". The writers give every scene one.
- **It could change the words on their way to the tool.** In seven tries, up to 4,200 characters, it passed them on exactly. ALM checks each one.
- **Antigravity can change its tool.** The recorded answers in the tests are from 1.5.13.
- **Terms.** Google's FAQ allows its own program to be run by another one, and not its sign-in to be used directly. ALM only does the first.

## Later

Small things that review found, and that wait for a change of their own:

- When a drawing goes over to the other provider, ask again whether its pictures may leave. A second try of any drawing has the same gap.
- An allowance that can't be read any more stays on the page with its old number.
- "Go on" after a script that failed sends the old `settings` along, and ALM refuses it (`apps/web/src/writers/start.ts`). It is older than this plan, and goes with the new Script room.
- "Draw all" does nothing on a film that was imported with its cut, because `hasPicture` and `scenePicture` disagree. It is older, too.

Larger ones:

- A provider for the final video that is chosen beforehand. It waits for the new Produce room.
- Turning the approval of the script off. It waits for the new Script room.
- Rough cuts with a model on this computer, which would be the first way to draw a private film.
