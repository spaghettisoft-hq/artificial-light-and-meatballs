# Wire contract

The contract between the API, the web app, the worker and agent tools. The Rust types in `crates/protocol` and the TypeScript types in `apps/web/src/protocol` must match this file. Change this file in the same commit as either.

JSON uses camelCase. IDs are UUIDv7 strings made by whoever creates the entity. Times are RFC 3339 UTC. Film time is an integer **frame** count at the project's `fps`. Spending is an integer count of **hundredths** of what the provider counts in, a credit or a US dollar. The fields that end in `Centicredits` hold those too, whatever the provider.

## One store

Everything the director can edit is an **entity** in one table. The server parses `data` into a typed struct for its `kind`, so an unknown field or a bad value is refused at the edge.

```ts
type Entity = {
  id: string; kind: Kind; projectId: string | null
  rev: number          // goes up by 1 on every write to this entity
  data: object         // typed by kind, below
  deleted: boolean
  updatedAt: string; updatedBy: Author
}
type Author = { type: "owner" | "guest" | "agent" | "system"; name: string }
```

Order uses a string rank in `data.order` (fractional indexing, `a0`, `a0V`), compared by bytes. A label such as "Scene 8" is computed and never stored.

## Changes

A **change** is one atomic, undoable step. Splitting a scene is one change with several ops.

`POST /api/changes`

```ts
{ id: string, label: string,           // "Split scene"
  ops: Array<
    | { op: "create", kind: Kind, id: string, projectId: string | null, data: object }
    | { op: "patch", id: string, baseRev: number, patch: object }   // shallow merge, null clears an optional field
    | { op: "delete", id: string, baseRev: number } > }
```

- 200 `{ seq, entities: Entity[] }`. Sending the same change `id` again returns the first result and changes nothing. The same `id` with different contents gets 422 `id_reused`, so new words are never dropped in silence. `baseRev` may differ, because a client that missed the answer may have caught up since.
- **Stale base.** If the entity moved on but none of the patched fields changed since `baseRev`, the patch applies. If a patched field changed, the whole change is refused with 409 `{ conflicts: [{ id, field, base, theirs, yours }], entities }`. The client keeps both texts and offers a merge.
  - `baseRev` is the last `rev` the server gave you that your edit was made on. An unknown one counts as stale.
  - Writing the value that is already there is not a conflict.
  - A patch to a deleted entity is a conflict on the field `deleted`, so its words are never dropped.
  - An agent or the worker can't delete a scene and leave a live line or shot in it. Each one it didn't delete or move is a conflict on `sceneId`. When the director deletes a scene, a line they didn't name stays, out of the film, and undo brings back the scene with that line in it.
  - A delete on a stale base conflicts on every field that changed since, including one that was cleared.
  - One change raises an entity's `rev` once, however many of its ops touch it.
- **A field ALM doesn't know** is refused, however deep it is. The exception comes after a rollback, when an entity already has one from a newer release. A client may send that back as it is or leave it out, and it stays either way. Changing it, or putting it on something else, gets 422 (`newer_field` for a change). An undo may still take back a change to one, unless an agent asks, the scene or cut is approved, or it is on a take or a stored file. A copy made under a new id doesn't take it along.
- 422 `{ error: { code, message } }` when a rule refuses it. `message` is a plain sentence the UI may show as is.
- There is one writer at a time, so `seq` order is commit order. There is one user. Keep it simple.
- `POST /api/changes/{id}/revert` with `{ id: <new change id> }` writes the inverse as a new change. It refuses with 409 if those fields no longer hold what the change left in them. Undoing a create or a delete needs the whole entity to be as that change left it. An undo with nothing to do records nothing and returns the current `seq` and entities. The lists on a character's sheet and a scene's `outfits` are merged with what came since, in their old order, and only a thing that changed again is a conflict. Undo may step a state back (a scene out of approved, a note out of done). It never rewrites a take, a stored file or an approved cut, and it skips the check that references are alive.
- `GET /api/entities/{id}/history` returns `[{ seq, changeId, label, author, at, before, after }]`, newest first, 500 at most. `?until=<seq>` leaves out what came after, for looking further back. `before` is null for a new entity and `after` is null for a deleted one. An entity it never heard of gets 404.

**What the director has seen.** `seenAt` on a project is the `updatedAt` of the newest thing in it that they have had in front of them. A client copies it and never reads its own clock. It is sent as a patch, but it is no edit:

- It goes alone in its patch, and its change has nothing else in it. Anything else gets 422, and so does an agent, with `owner_decides`.
- It raises `rev` and `seq`, so every device hears of it. `updatedAt` and `updatedBy` stay as they were, and no history has it.
- It never goes back and never conflicts, whatever its `baseRev`. A time that isn't newer, or a film that is deleted, records nothing and returns the current `seq` and entities.
- It never stands in the way of an edit, a delete or an undo with an older `baseRev`.

## Reading and live updates

- `GET /api/sync?scope=studio` returns `{ seq, epoch, recovery?, entities }` for everything with a null `projectId`, plus every `project`, `asset`, `approval` and unfinished `job` or `note`.
- `GET /api/sync?scope=project&project=<id>` returns the project itself and every live entity in it, finished jobs included. The film finds a voice by its words among a project's finished `voice` jobs, so they stay for as long as the project does.
- A note is finished when it is `seen` or `superseded`. A job is finished when it is not `queued` or `running`, unless its `paid` has the state `unknown` or a `stoppedProvider`.
- `seq` and `entities` come from one moment.
- Add `&since=<seq>` to get only what changed, including deleted entities and notes and jobs that just finished.
- `epoch` and `recovery` are about [coming back from a backup](#coming-back-from-a-backup).
- `GET /api/events` is a server-sent event stream. Each `change` event has `id: <seq>` and data `{ seq, changeId, label, author, entities }`. `Last-Event-ID` resumes, and a client sends it on its first connection too, with the `seq` of its last sync. If the gap is over 1,000 changes, or the client is ahead of the server, the server sends `reset` with `{ seq }`, the client syncs again, and the stream goes on from there. A quiet stream sends a `ping` event every 15 seconds. The `said` and `ask` events are in "Splicey". A `settings` event with the data `{}` says that `GET /api/settings` has a new answer. It has no `id` and isn't sent again to a client that was away, so read the settings again on each connection. A `tools` event says the same of `GET /api/tools`. Ignore an event you don't know.

The client keeps a replica in memory and IndexedDB. Reads never touch the network. Edits go to an IndexedDB outbox before they are sent, and leave it only after a 200.

## Coming back from a backup

When the database is damaged, or is an older one than its own backup, the server sets it aside at its next start and goes on from a backup. So history can lose its newest changes, and a client may know more than the server.

- **`epoch`** counts how often that happened. It starts at 0, only goes up, and changes only while the server is down. It has nothing to do with the two secrets, which are new at every start. Every sync has it. Keep it with your copies. Revisions and `seq` from another epoch say nothing about what is here, even when the numbers fit.
- **`X-ALM-Epoch: <epoch>`** says which epoch your copies are from. Send it with every write and with `GET /api/events`. A write from another epoch gets 425 `other_epoch` and changes nothing. An event stream from another epoch starts with `reset`, also when `Last-Event-ID` looks fine. A client without copies leaves it out.
- **`GET /api/sync?scope=…&base=<epoch>`** returns everything a client can edit, deleted entities too, as the first recovery after that epoch left it. That is the last point both histories share. With the server's own epoch, it is everything as it is now. Jobs and approvals aren't in it.
- **`recovery`** is there until the director has acknowledged it, and never for an agent:

```ts
type Recovery = { epoch: number, at: string,
  backup: string, backupAt: string,   // the file it came back from, and when that was made
  salvaged: number,                   // later changes that could still be read in the damaged file
  quarantine: string }                // the folder with the damaged file, which nothing changes or deletes
```

- `GET /api/recovery` returns `{ epoch, recovery: Recovery | null }`. A `settings` event also says that this has a new answer.
- `POST /api/recovery/acknowledge` `{ epoch }` returns the same. It covers that recovery and any before it. Sending it again is harmless. Agents get 403 for both.

Monthly caps and metered calls have no `seq`, so ALM counts their changes apart. A database that is behind its backup in either is an older one. After such a change the next backup is due a minute after the last one and not a quarter of an hour.

**Money is frozen until then.** The backup may be from before something was bought, so in the same step that brings it back:

- Every `requested` or `approved` approval is `expired`, a budget recorded with `alm-api grant` too.
- Every paid job that was `quoted`, `approved`, `reserved` or `submitted` is `unknown`, with its price set aside. It is never sent again, and [the director settles it](#what-needs-the-director).
- No provider that is [paid by use](#paid-by-use) has a monthly cap any more, and each call that wasn't over is `unknown`.
- Every lease is void. A worker gets 409 `lease_lost`, and a free job starts again.
- `POST /api/approvals`, `/api/approvals/{id}/jobs`, `/api/approvals/{id}/decide`, `alm-api grant`, a new monthly cap and `metered/reserve` are refused with 422 `recovered`. A quote is free and still works, and so does `settle`.

**The client loses nothing in silence.** At a new epoch the web app reads `base` and what is there now, before it replaces any copy. What it had on top of `base` goes out again, in up to two changes for each project: first what the server had once told it, and then what the director did there since. Their ids come from the epoch and their contents. So after a crash, or from a second device that knew the same, each counts once. If the server refuses one, each entity in it goes by itself, and the director is asked about whatever still can't go. What the server had once told it never goes over something newer. The director is asked about that too, and about anything here that somebody has deleted there since. When no device has the thing itself any more, they still see the words they wrote in it.

**While the server runs,** damage that SQLite finds stops every write with 503 `damaged`, until the server is started again. A client keeps what it could not send, as after any 5xx.

## Kinds

`?` marks an optional field. Text is a plain string unless stated, and lists of text are lists of strings. A `project` has a null `projectId`. A `pitch`, `scene`, `beat`, `shot`, `take`, `cut` or `note` always has one.

| Kind | Data |
| --- | --- |
| `project` | `type: commercial\|presentation\|image\|meme`, `title`, `idea?`, `stage: idea\|writing\|board\|production\|cut\|review\|done`, `workspace: studio\|private`, `fps`, `aspect: "16:9"\|"9:16"\|"1:1"\|"4:5"`, `targetFrames?` (how long the film should be, at least 1), `brandId?` (the kit version it is made with), `productId?` (the product it is filed under, when that isn't its kit's), `campaignId?` (in the same workspace), `casting?: [{ role, characterId }]` (whom ALM took from the cast for a role in the idea, such as "the host"), `coverAssetId?`, `mainCutId?`, `look?` (what everything in it looks like, when its kit doesn't say), `voices?: { [who]: { voiceId, speed } }` (how somebody sounds in this film before it is recorded, by their id in the cast, or for somebody who isn't in it by their name in small letters with nothing but letters, digits and single spaces; it goes before `voice` on their sheet), `archived`, `seenAt?` (how far the director has seen it, see "What the director has seen") |
| `pitch` | `round`, `writer` (vendor and model), `title`, `premise`, `lines: [{ id, speaker?, text, action?, kept, part?, row?, from? }]`, `why`, `status: writing\|ready\|failed\|picked\|passed`, `parts?`, and only on a script `madeFrom?`, `outline?`, `left?` and `scenes?`. See "The script". |
| `reference` | `url?`, `assetId?`, `title`, `borrow` (what to take from it) |
| `scene` | `order`, `title`, `status: open\|revise\|approved`, `action`, `sound`, `frameAssetId?`, `setId?`, `source?: { cutId, start, end }` (frames in an imported film), `minFrames?`, `outfits?: { [characterId]: outfitId }` (who wears something else than usual here), `ways?` and `way?` (the other ways it could go, see "The script"), `bookend?: { assetId } \| { text }` (the brand's own start or end that played here when they approved it), `previs?: ScenePrevis` (the scene in rough 3D, see "The ALM Engine") |
| `beat` | `sceneId`, `order`, `speaker?` (free text), `characterId?`, `line`, `action`, `advance: { type: "frames", frames } \| { type: "auto" } \| { type: "cue", label? }`, `gapFrames` (silence before it), `frameAssetId?`, `move?: { from: Box, to: Box }`, `gesture?`, `alternates: [{ id, text, why?, author }]`, `voiceAssetId?`, `pace?` (how fast this line is said, against how its speaker talks, 0.5 to 2), `from?: { pitchId, lineId }` (the line of a script it was made from, which stays when they change, move or split what is around it) |
| `shot` | `sceneId`, `order`, `beatIds`, `title`, `camera`, `prompt`, `characterIds`, `leftOutIds?` (people who speak in it and are not in the picture), `setId?`, `model?`, `params`, `frames`, `pickedTakeId?`, `videoReferenceAssetIds?` (clips a model is to follow, such as how somebody moves, in their order. Each is a file of the project or the studio. Only a model that takes `video_references` gets them. They don't come along with the shot, so a take that used one names it in its `recipe`) |
| `take` | `shotId`, `number`, `assetId?`, `jobId?`, `recipe: { provider, model, prompt, params, referenceAssetIds, costCenticredits?, lines? }`, `status: waiting\|ready\|failed\|picked\|rejected`, `reason?`, `critic?: { why, betterTakeId?, untilMs?, isWrong?, fix?: postfx\|regenerate, fixNote?, frames?: [number, number] }` (what ALM's critic made of it, see "What the critic says". A take with a `betterTakeId` stays out of the film while that one is there, unless the director picks it). Everything but `status`, `reason` and `critic` is fixed after creation, except that an empty `assetId` or `jobId` may be filled in once. |
| `cut` | `name`, `number`, `parentId?` (the cut it was made from), `versionOf?` (the film it is another length, shape or size of. Never another version, and it can't change), `targetFrames?` (how long a shorter version should be), `clip?: { fromFrame, toFrame }` (only on a Short: which part of a longer cut it was taken from, in the frames of that cut. `toFrame` is the first frame after it. Its later versions and other shapes keep it. It only says where the Short came from, and what plays is in `sections`), `status: draft\|rendering\|ready\|approved`, `sections: Section[]`, `mix: Mix`, `signs?: [{ id, at, frames, template, text: { [slot]: string } }]` (words over the picture), `captions?: [{ id, at, frames, text }]` (they replace the ones made from the script), `soundCheck?: { at, note? }` (the director listened and it sounds right), `look?: { head?, small?, read?: { family, assetId? }, ground?, ink?, accent? }` (the brand's type and colors, as they were when it was made. Without it the words are in ALM's own), `renderAssetId?`, `format: { width, height, fps }`, `basis: { [sceneId \| cutId]: rev }` (what it was made from, as it was then). Fixed once approved. |
| `note` | `body`, `state` (below), `target: { cutId?, start?, end?, sceneId?, beatId?, shotId?, region?: Box }`, `source: owner\|guest\|agent\|panel`, `seat?`, `severity?: high\|medium\|low`, `reply?`, `resultChangeId?`, `dismissedWhy?` |
| `character` | `name`, `description`, `notes: [{ id, text, author, at }]`, `wardrobe`, `mannerisms`, `referenceAssetIds`, `voice?: { engine, voiceId, speed }` (`engine` is `scratch`, or the id of [a provider](#providers) that speaks), `likeness: fictional\|consented\|parodyPending\|parodySigned\|blocked`, and the sheet, all optional: see "A character's sheet" |
| `set` | `name`, `category: location\|prop\|screen\|template`, `description`, `notes`, `referenceAssetIds` (the first picture is what a place looks like, before anything ALM drew. Only the director adds one, because it leaves for an outside model), `seating?` (who sits or stands where, seen from the front. A scene can say otherwise. A drawing is told only the seats of those who are in it), `emptyAssetId?` (the place as ALM drew it, with nobody in it), `emptyFrom?` (the words it was drawn from. Without a picture they say that it failed, and nobody tries again until they ask) |
| `brand` | `name`, `version`, `previousId?` (the version it was made from, a live brand), `productId?` (the first version of its product, none on the first version itself), `workspace?: studio\|private` (`studio` when absent), `iconAssetId?` (the picture that stands for the product inside ALM), `logoAssetIds`, `colors: [{ name, hex }]`, `fonts`, `voice`, `look?` (what everything in its films looks like and is made of. Every drawing and clip starts with it), `lookAssetIds?` (pictures that show how everybody in its films is made, best one whole still of somebody invented. The first four go along with every free drawing and every empty set. Only the director adds one, because it leaves for an outside model. An agent's next version of a kit, with `previousId`, may keep those the one before has. A studio file with the tag `look-offer:<product id>` is offered on the kit's page), `product?` (what it is, how somebody uses it, and what it looks like in a hand), `productAssetIds?` (pictures of it. The first goes along with a drawing that shows it. Only the director adds one, because it leaves for an outside model), `humor?` (what is funny here, what never is, and lines that got it right), `claims`, `bannedWords`, `endCards: Array<{ assetId } \| { text }>`, `sonicAssetIds`, and all optional: `taglines`, `intro` and `outro` (each `{ assetId } \| { text }`), `tone: Tone`, `serious` (when to be), `castIds`, `placeIds`. Older kits have plain strings in `endCards`. One that is a UUID reads as `{ assetId }` and any other as `{ text }`. A sync may still return them, and the next write to the kit stores them typed. |
| `campaign` | `name`, `productId` (its workspace), and what is different there, all optional: `brief`, `tone: Tone`, `look`, `lookAssetIds`, `humor`, `voice`, `serious`, `taglines`, `castIds`, `placeIds`, `outro`, `archived`. Its `projectId` is null. |
| `asset` | `sha256`, `name`, `mime`, `bytes`, `media: video\|image\|audio\|document`, `width?`, `height?`, `frames?`, `fps?`, `durationMs?`, `rights: cleared\|temp\|unknown\|blocked`, `rightsNote?`, `origin: upload\|generated\|import\|render\|scratch`, `sourceUrl?`, `silentOnly`, `photoOfPerson?` (a photo of a real person), `workspace`, `tags`, `derived: { poster?, proxy?, peaks?, strip?, sound? }` (each a sha256), `madeFrom?` (ids, see "What may leave"). Created only by an upload. `sha256`, `bytes`, `origin`, `workspace` and `madeFrom` are fixed, and `silentOnly` can't be turned off. |
| `job` | See "Jobs". Read-only to clients. |
| `approval` | See "Spending". Read-only to clients. |

`Box` is `{ x, y, w, h }` as fractions of the frame from 0 to 1. `Tone` is `{ rating?: "G" | "PG" | "PG-13" | "R", swearing?: "none" | "bleeped" | "free", never?: string[] }`, where `never` is what is never shown or said.

**What a project is made with.** A workspace is a product: all the versions of its kit, named by the id of the first. `kitOf(shelf, project)` in `apps/web/src/kit/kit-of.ts` puts the layers together, for the page and the worker, and says where each value comes from. Nobody reads a `brand` directly for a project.

- The nearest layer wins, field by field, and an empty field takes the one above. `tone` goes by each of its own fields.
- A campaign's `look` goes after the workspace's words. A project's own `look` counts only when no kit has one.
- A project keeps the kit version in its `brandId`. Without one it gets the newest of its `productId`.
- A campaign of another workspace counts as none. Without an `outro`, the kit's first end card is the outro.

**A note's `target`.** With a `cutId`, `start` and `end` count frames from the start of that cut. Without one, the note is about the live film, and they count from the start of its beat, or else its shot, or else its scene, so the note stays on its moment while the film around it changes. No `start` means all of whatever is named. An empty `target` is the whole film. `end` is the frame after the last one. `seat` names the panel seat that found it, or holds the first name a guest gave.

**Section** is one of the following, each with `id`, `frames` and an optional `sceneId`:

- `{ type: "clip", assetId, in, fit: "cover"|"contain", muted, focus?: { x, y }, hold?: true }`. `hold` shows its first frame for the whole section.
- `{ type: "still", assetId, move?: { from, to, offset?, frames? }, focus?: { x, y } }`. A move is as long as its section and eases in and out. A part of a longer move, such as half of a split shot, says how long the whole move is in `frames` and how much of it is over in `offset`. Both are whole frames and come together, and `offset` can't be more than `frames`.
- `{ type: "card", template, text: { [slot]: string }, background?, logoAssetId?, fontAssetId? }` for titles, app screens and end cards. `fontAssetId` is an uploaded font for its words, and it needs clear rights like any picture

A card with the template `design` is a poster, a social card, a thumbnail or a logo. Each version in an `image` project is a cut with one such card, and its other sizes are cuts that are a `versionOf` it. `text` holds the words in `title`, `line` and `fine`, and these, which are never shown as words:

- `design`: `full`, `half`, `big`, `framed` or `duo`. `ground`, `ink`, `accent`, and `titleColor`, `lineColor`, `fineColor` are colors as `#rrggbb`.
- `crop`: across and down from 0 to 100, then the zoom from 1. `tones`: the picture's shape, then how dark and how light it is in 16 by 16 squares, as two hex digits each. It is measured when the picture is chosen, so the page and the renderer make words read in the same way.
- `titleAt`, `lineAt`, `fineAt`, `logoAt`: across and down in hundredths of the room between the margins, then the width and the letter size in hundredths of the short side. Without them the layout places everything.
- `face`: a typeface's name. One that isn't ALM's own comes from the card's `fontAssetId`. `logoInk`: the color the mark mostly is.

**A meme** is a cut with one sign whose template is `meme-over`, `-bar`, `-line`, `-open`, `-poster`, `-note` or `-sign`. A still is a card with the template `ground` and the picture as its `background`. The sign's text also holds where the words are and the shape they chose. `apps/web/src/memes/meme.ts` is the one place that reads and writes this.

`focus` is the spot that stays in a narrower frame, as fractions of the picture from 0 to 1. With `fit: "contain"` it says where the whole picture sits in a frame with room to spare.

**Mix** is `{ tracks: [{ id, role: dialogue|effects|music|voice, name, clips: [{ assetId, at, in, frames, gainDb, fadeIn, fadeOut, sceneId? }], gainDb, muted, solo }], scores: [{ id, name, assetId, rights }], activeScoreId?, stops?: [{ at, frames }], duckDb, targetLufs }`. The music is silent during `stops`. When the scene that some music began in is left out of a cut, the music plays on under what comes next, and its clip gets the `sceneId` of that scene. All positions are frames. A track with the id `score` holds no clips. Its `gainDb` and `muted` are the level of the score that plays.

### A character's sheet

Everything it takes to make somebody again. All of it is optional, and each is a field of its own, so words typed on two devices only meet in the same field.

| Field | Holds |
| --- | --- |
| `sheet` | `[{ id, place, feeling?, label?, outfitId?, assetId?, candidateIds }]`. `place` is `front`, `threeQuarter`, `side`, `back`, `face`, `pose`, `hands` or `clip`. `feeling` is for a face: `neutral`, `happy`, `sad`, `angry`, `surprised` or `afraid`. `assetId` is the picture they approved. |
| `outfits`, `usualOutfitId` | `[{ id, name, words }]`, and the one they wear when a scene names none. A scene or a place may name an outfit that is gone. Read that as none. |
| `propIds` | Sets that are props of theirs |
| `colors`, `heightCm` | `[{ name, hex }]`, and a whole number |
| `backstory`, `mood`, `wants`, `relations`, `speechStyle` | Words. `relations` is who they are to the others. |
| `catchphrases`, `neverSays`, `sayAs` | Two lists of words, and `[{ word, as }]` |
| `productionVoice` | `{ provider, voiceId, model, params, direction }`, for the finished film. `voice` is the one for the rough cut. |
| `recipes` | `[{ id, provider, model, words, params, referenceAssetIds, proofAssetId? }]`: what gets them right with a model, and a picture or clip that shows it |
| `proposals` | `[{ id, field, text, author }]`: words from an agent for one of the text fields, `catchphrases` or `neverSays`. They take one over in one change that writes the field and takes the proposal out, so one undo brings both back. |

- Every picture is in the character's own workspace, and in the same project or the studio. To use a file from a film on a shared character, upload it again without a `projectId`. The bytes are there already, so the answer is its `assetId` in the studio.
- Every place, outfit, recipe and proposal has an `id` of its own. `clip` holds a video and every other place a picture. For each outfit there is one of each view and one face for each feeling. There is one `clip`. A character has any number of poses, hands and faces without a feeling.
- **An approved picture is only ever replaced.** The old one has to stay on the character, as a candidate or in `referenceAssetIds`. Undo brings it back.
- **A `photoOfPerson` stays a reference.** It can't be a place's `assetId` or in a recipe's `referenceAssetIds`, and gets 422 `photo_of_person`. It is about the bytes, so a mark, or taking one off, goes for every copy in the same change, and for one that is uploaded or restored later. Marking a picture that is already chosen doesn't take it off, so leave a marked one out of anything you draw from or export.
- **A photo on a character's page may leave to make that character.** That goes for any grown-up the director adds. It goes to whoever draws, which is `settings.imagesBy`, to ChatGPT, which says in words what it shows, and to Higgsfield, with a `mockup`, a `develop`, or a picture of them. Settings says so where the director chooses who draws. Once they have an approved `front`, a scene gets that and never the photo. Only the director puts a picture in `referenceAssetIds`. Blocked people and files still go nowhere.
- **A picture they put with what they say goes along with that drawing.** `pictures: [{ assetId, what? }]` in the `note` of a `mockup`, or in the `recipe.params.note` of a `draw`, are files they pasted, dropped or chose on a card. They put them there, and that is their yes to sending them to whoever makes this drawing, also when it is a `photoOfPerson`. No other job may take them because of the `note`. An agent that asks for a job with such a picture gets `owner_decides`, and a blocked one goes nowhere. They are never among the recipe's `referenceAssetIds`, so none goes into a clip. The drawing's file names them in `madeFrom`. `what` is the one thing to take from it, such as "the jacket". For somebody new without `what`, it is who they are: the page also adds it to their `referenceAssetIds`, so from then on it goes along to make them, such as for their sheet, by the rule above. It asks for three new ones with the words they had as `versions[0]`. In a scene it shows whatever they say of it, or without words the framing and the light, and nobody's face comes from it. The page marks each new one as a `photoOfPerson`.
- **Somebody new.** `stage` is `mockup` until the director says yes, then `approved`. `extra` is somebody in the background, who needs no sheet. Without one they are approved, as everybody was before. `role` is `main` or `minor`. `mockups: [{ assetId, description, wardrobe, over?, note? }]` are ways they could look, in the order they were drawn. `over` is the one they wanted another version of, and `note` a `Wish` from `apps/web/src/cards/note.ts`. The page approves one by making it the `front` and setting `stage`. An agent creates somebody with any `stage` and never changes it. Until it is `approved`, their words are the agent's own to write, and it may delete them.
- **Somebody they said yes to can be made again.** They ask for it on their card, with words or a photo, and a `mockup` without a `run` adds versions while they stay as they are. Only they can: an agent that starts a `mockup` for anybody whose `stage` isn't `mockup` gets `owner_decides`. When they say Go to a new one, the page makes it the `front` in one change. The old one stays in `mockups` and as a candidate. Approved places that were drawn from the old front, by `madeFrom`, become candidates, and a recipe that used it goes. Then `develop` draws every place again that has only such pictures, and puts the new one first. A `mockup` or a `develop` stops when the front it began with isn't theirs any more. The page has their scenes in this film drawn again, except approved ones. Before that it writes each shot's `pickedTakeId`, so that undo brings the old pictures back too.
- **More than one look.** `looks: [{ id, name, productId?, sheet, colors?, outfits?, usualOutfitId?, recipes? }]` is the same person made another way. The fields above are the first look. `lookFor` in `apps/web/src/kit/kit-of.ts` takes the look made for a project's workspace, or else the first. Ids of places, outfits and recipes are unique across all looks.
- **A job that makes somebody.** While its `develop` job runs, a worker sends changes to that character with the header `X-ALM-Lease`. It may then also fill in what is empty: `backstory`, `mood`, `wants`, `relations`, `speechStyle`, `catchphrases`, `neverSays`, `sayAs`, `colors`, `heightCm`, `mannerisms`, `outfits`, `usualOutfitId` and a scratch `voice`. It may add `recipes`, and do the same inside a look. It writes over nothing, and the director picks every picture.
- **Agents suggest.** They may add candidates, places without an `assetId`, and `proposals`. Anything else on the sheet gets `owner_decides`, and so does a paid `voice`, deleting a character with an approved picture, and saying that a photo isn't one.
- A scene keeps an outfit only if a character in the film's reach has it when it is written. Any other is left out and never refused, so splitting, copying or joining scenes works after an outfit went.
- Every picture on a sheet, chosen or not, leads back to its person, and so does what was made from it. So the likeness rules hold for all of them. The other way round, a character brings their approved and recipe pictures along, but not the candidates.
- Choosing a `productionVoice` starts no job and spends nothing.
- **Two devices.** The app merges the lists here by what their things are called, as it does for a cut. When both approve a picture for the same place, the later one is approved and the other becomes a candidate. `sheet` and `referenceAssetIds` go together, so an approved picture never gets lost between them. The server merges the same lists when it undoes, so taking one thing back leaves alone what came to the others since.

### Rules the server enforces

- An approved scene refuses edits to itself and its beats, except that its `order` may change, so scenes around it can be moved. Setting its status back to `revise` unlocks it and is recorded. The same change may then edit it. Shots and takes stay open to the director, and an agent may add to them.
- `mainCutId`, `pickedTakeId` and other references must point at a live entity of the right kind in the same project, or in the studio. This is checked when the reference is written. Deleting a target later leaves the reference, and readers treat it as missing. A new cut may have every scene and file that its `parentId` has, also one deleted since.
- **Products.** A product is the first version of its kit, so a kit's product is `productId ?? id`. A film's is its own `productId`, or else its kit's product. Every `productId` names a first version, which may be deleted by now. A brand's is fixed once it is set, and it can't be set on a version that names a product with other live kits or films in it, unless the same change gives those their new `productId`. A film that is there only through its `brandId` counts too. If a kit joined another product meanwhile, an undo that would bring its `productId` back sets that product's instead.
- A brand's `iconAssetId` is a picture from the same workspace as its logos. It is only a label and no part of the kit's look: a new one needs no new version, changes no film, render or approval, and no export looks at it.
- **A film with an approved cut keeps its `brandId`**, and gets 422 `locked` if anybody changes it. It may still get another `productId`, and that touches nothing else.
- Note states: `draft → queued → sent → working → done → seen`. `working → failed → sent`. Any of the first four `→ superseded`. `done → sent` reopens it. Panel findings start at `draft`. Accepting one queues it and dismissing one supersedes it with a reason in `dismissedWhy`. Any other new note starts at `draft` or `queued`. One change may take a note through `sent` and `working` to `working`, `done` or `failed`, so it undoes in one step. One function in `crates/core` owns this.
- Signs, captions and music stops can't go past the end of the film, which is the sum of its sections' `frames`. An edit that makes the film shorter has to bring them in too, in the same change.
- A cut's `clip.fromFrame` comes before its `clip.toFrame`. Changing `clip` alone keeps `renderAssetId` and `soundCheck`, because it is neither seen nor heard.
- Changing a cut's `sections`, `mix`, `signs`, `captions` or `look` clears its `renderAssetId`, and so does undoing such a change. Attach a new render with the `rev` it was made from. If one of those changed since, it gets a 409 on that field.
- Changing `sections` or `mix` also clears `soundCheck`, and one set on an older `rev` gets the same 409. The server lets the director approve a cut without a sound check. The room asks for it.
- **The director's calls.** An agent can't approve or unlock a scene or a cut, set a cut's `soundCheck`, loosen a character's `likeness` or an asset's `rights`, delete one that isn't at its loosest, take photos away from a blocked or unsigned character, or create a `consented` or `parodySigned` character. In an approved scene it can't delete a shot, move one to another scene or change its `pickedTakeId`. It also can't add or move in a shot that has a `pickedTakeId`, or let one that has it cover more beats, because a picked take wins its lines. Once a shot there has a take with a file, it can't uncover its beats or change its `order` either. It can't delete such a take or change its `status`, or delete a file or an imported cut that the scene uses. It can't change the `sections`, `mix`, `signs`, `captions`, `look` or `format` of that cut, or the render of one with no sections. It makes a new version instead. In a project with an approved scene or cut, it can't change the `fps` or delete the project. Undoing counts too. It gets 422 `owner_decides`. It can only undo a change that an agent made, and gets `not_yours` for any other. Making any of it stricter is fine.
- **`workspace: studio|private`** is on projects, kits and files. A new one has `studio`. What is `private` never leaves this machine, see ["The private workspace"](#the-private-workspace). Only the director takes a project or a kit out of it again, and an agent gets 422 `owner_decides`.

## The live film

`apps/web/src/film` turns a project into a playable `Film` with one pure function. The worker imports the same function and the same card templates to render, so a preview and a render cannot disagree. `fixtures/film/*.json` holds the expected results.

For each beat in order, the picture is the first that exists: the take of a shot that covers it, the beat frame, the scene's `source` footage, the scene frame, then a card with the line. Its sound is the first that exists: a real voice (its asset's `origin` is not `scratch`), the footage's own sound (its file has `peaks`), then a scratch voice. An `auto` beat lasts as long as the take that covers it, or else its voice plus 8 frames, or else an estimate of 2.6 words per second with a one second minimum. A `cue` beat lasts as long as an `auto` one, then waits for a click.

- **Best take.** The take is the one the director picked. Until they pick, it is the newest one that is `ready`, so a take is in the film as it lands. A take that is a picture plays as a still. While a drawing is `waiting`, or when it `failed`, the one in its `params.over` stays up. A picked drawing whose `status` is only `ready` is one that came back with an undo or a swap, so newer footage takes its place. In a scene with no beats, any shot covers the whole scene. When several shots cover a beat, one with a picked take always wins, and then the first in order. So a shot added later never takes a line from a take they chose.
- **Pauses.** `gapFrames` holds the picture before it, so a pause never gives away the next picture. The first pause in a scene shows its own beat's picture.
- **Takes.** A take that covers several beats plays through the pauses between them, and carries on from where it stopped after a cutaway. One that is too short freezes on its last frame.
- **One take, several lines.** Its `auto` beats share what is left of the take after its set lengths and the pauses it plays through, up to its last beat. That counts the pause before a cutaway and not the one after. They share it in proportion to their estimates, and the last one takes the rest. A set length always wins. An unmeasured take counts as long as its shot's `frames`.
- **Sound.** Each beat has one sound, never two. In an approved scene, the voice pinned when it was approved comes first. The pause after a beat belongs to it. Imported footage counts as footage, and plays only what its cut's mix lets through. Where the next scene carries on from the same place in a file, the sound runs on without a seam.
- **Scratch voices.** The film finds a scratch voice by its words. It is the result of a finished `voice` job in the project whose `text` is the beat's line, trimmed, and whose voice is the speaker's. Changed words have no such job, so they are silent and timed by the estimate until there is one, and changing them back brings the old sound back. If its file was deleted, the next such job counts. Approving a scene in the app puts the scratch voices it plays on its beats, so later ones never change it. An approved line with none also takes the same words in another voice. A voice that comes after the approval never changes the length of its line, so nothing moves. A scratch `voiceAssetId` on a beat still plays, unless its job said other words.
- **Recordings.** A paid voice's `generate` job has the `line` it was made for. When the beat says something else, not counting punctuation and capitals, the recording is silent and the scratch voice takes over. It stays in `voiceAssetId`, so the old words bring it back. A recording with no such job always plays, because nobody else knows what it says.
- **Who speaks how.** A speaker in the cast, by `characterId` or by name, has their character's scratch voice. The cast is the studio's characters and the project's own, and of two with one name the oldest counts. Whomever the film's drawings already show under a name (`recipe.params.shows`), also somebody of its own without an id, keeps it when another one is `approved` later. A line or a shot linked to that other one brings them in. Lines with no speaker, or a narrator, share one voice. Every other speaker gets one from a fixed list by name: a woman's or a man's, going by the sheet, then the name, then the directions in their own lines, or any where that isn't clear. The oldest line picks first, so a new speaker never changes the others.
- **Overrun.** A voice longer than its beat is never cut. It runs on over the next beat, the beat carries `overrun`, and the film holds its last picture until the last word.
- **Length.** A scene lasts at least `minFrames`, or else the length of its `source`. A scene with no beats lasts as long as its take, and no less. With none of these it lasts two seconds.
- **On-screen text.** A line whose speaker is "On screen" is a sign. It is a title card, or a lower third over a picture. It is not drawn over `source` footage, which already shows it. It is never spoken or captioned, and an `auto` one lasts a second plus three words a second, at least two seconds.
- **What is only heard.** A beat with no line whose `action` is `SOUND:` and something is never a picture. What was up stays up. The storyboard shows it as text.
- **Cards.** A scene is a card when it has only words on screen, with sounds and voices over them. A voice counts as over the card when each shot of the scene has no `characterIds`, no `camera`, no `prompt` and no picked take, and either somebody is in `leftOutIds` or the scene's `action` is empty or describes a card. Without any shot, the title, the `action` or a line's `action` has to call it a card, such as "end card" or "words on black". Its words stay up while somebody speaks. Nobody draws one and nobody shoots one.
- **Talks.** In a `presentation`, a still shows all of itself and doesn't drift. A clip plays to its end on the last slide it covers, even if little is said over it. A scene with no beats waits for a click too. A line with no picture shows its scene's title, or its own words when there is no title. `clicksOf` in `apps/web/src/film/talk.ts` cuts a film at its clicks, for rehearsing and for exports.
- **The brand's type.** `film.look` comes from the project's kit, and every card, sign, caption and slide wears it. A kit lists its typefaces in order: the first is for headlines, the second for small print, and the last for what one reads, such as a line, a caption or a paragraph. One whose file isn't in the library is passed over, and ALM's own does its work. Colors go by name first: paper, ground or background, then ink or text, then signal or accent. A kit that names none gives its first dark color as the ground and its first light one as the ink. A color that has less than 4.5 to 1 against the ground isn't used on it. A `cut` keeps the look it was made with, so an older one changes only when they press the button in the Cut room.
- **The brand's ending.** In a `commercial`, a last scene that is only a card ends with the kit's `outro`. A voice after the last line they wrote plays over it, and its last frame stays up until the voice is done. The lines the director wrote, in the script or in the project's idea, come first as cards of their own. Other lines give way, and so does the brand's bare name. A film plays if the frame has its shape. In another shape, and when the outro is words, it is an `end` card with the first logo, the words, and an address if the kit has one in them. ALM never makes one up. A kit that says nothing ends on its logo, or on its name. The first scene opens with the kit's `intro` in the same way, if there is one. A scene with a picked take, a picture of their own, `source` footage or a camera direction stays as it is. The storyboard shows what plays there, and nobody draws a picture for it. Approving the scene puts what played on it as `bookend`, and an approved scene plays only that. So one they approved with the script's own ending keeps it, and a newer kit changes neither.
- **Always the outro.** A commercial whose last scene is no card has the kit's `outro` after it. It stands in `film.scenes` with the id `outro` and is no scene of theirs, so nothing in the script or on the storyboard stands for it. In a cut it is a section with no `sceneId`, which they can take out. It isn't added when the last scene is footage that came in finished, or a card with a picture they put there.
- **The brand's sounds.** A beat with no line whose `action` is `SOUND: ` and the name of a file in the kit's `sonicAssetIds` plays it over whatever the footage has, and lasts as long as it does. In the brand's ending it plays as the ending starts.
- **Not ready.** A missing file, or a `silentOnly` one with no proxy, counts as not there.

## Media

- `POST /api/uploads` `{ sha256, bytes, name, mime, projectId?, silentOnly?, rights?, origin?, workspace, derivedFrom?, madeFrom? }` returns `{ uploadId, offset }`, or `{ assetId }` when the bytes are already stored. `rights` defaults to `unknown` and `origin` to `upload`. Asking again for an unfinished upload returns it with its offset. The bytes of a silent-only file can't get their sound back. A file that an agent adds again keeps the strictest `rights` its bytes ever had. The bytes are stored once, and still two files can have them. A file for the Private workspace, or for a film of it, is `private`, and never the one that the studio has. And what was made in a film, with a `projectId` and a `madeFrom`, is never a file outside of that film, so nobody else's gets its rules. Only that a file is a `photoOfPerson` is true of its bytes, and so of every file with them.
- With `derivedFrom: <assetId>` the file is a poster, proxy or other copy of that asset. It has to be in the same workspace. Its bytes are stored, no asset or job is made, and the answer is `{ sha256 }`. A copy of a silent-only clip needs `silentOnly: true`, which says it was made without the sound. Without it, the copy may be from before the clip turned silent, and gets 422 `silent_only`.
- A file that would pass the storage cap is refused with 422 before any byte is sent.
- `PATCH /api/uploads/{id}` with `Upload-Offset` and a raw body of up to 8 MiB. It returns `{ offset }`. `GET` returns the same, to resume. The wrong offset always gets 409 `{ error, offset }`. An upload that is already over gets 404, and asking for the file again returns its asset. The last part checks the SHA-256 and returns `{ assetId }`. If the offset already equals `bytes`, an empty part finishes it. A bad checksum gets 422 and the upload is gone, so start again.
- A new asset queues a `derive` job.
- `GET /media/{sha256}` serves with byte ranges, the right type and `immutable` caching. `?name=` sets a download name.
- `derived.proxy` of a video is H.264 at the same frame count, 1280 pixels on its long side (1920 for a silent-only clip, whose proxy is all anyone sees), with a key frame each half second. The proxy of a silent-only clip is always encoded again and never has the same bytes as the original, even if that was silent too, because the original is never served. For an image it is a WebP of up to 1920 pixels. An SVG is drawn at 1920 whatever size it names, with no scripts and no network. For an Apple `.caf` sound it is an `.m4a`, and other sounds have none.
- `frames`, `fps` and `durationMs` of a video describe that proxy. A phone records frames at uneven times, so ALM first lays them on a steady grid, frame `n` at `n / fps`. The player and the renderer both count on that grid. The original file is not changed.
- `derived.strip` is a JPEG grid of evenly spaced frames, ten to a row, 120 pixels high each. There are `tiles = clamp(ceil(frames * 2 / fps), 1, min(100, frames))` of them, and tile `i` shows frame `floor(i * frames / tiles)`.
- `derived.peaks` is JSON, `{ perSecond: 100, values: number[] }`, with each value from 0 to 255.
- `derived.sound` is the proxy's sound as an `.m4a` with the same packets, for a video that has sound and is not silent-only. A player decodes this and not the video, because WebKit's `decodeAudioData` hears only the first part of a long video. It starts at the video's first frame, with silence if the sound starts later.
- **Turning silent.** Setting `silentOnly` on a clip clears its `derived` and queues a new `derive` job in the same change. From then on `/media` refuses every copy it had before, unless another clip still uses those bytes. A `derived` patch based on a `rev` from before gets a 409 on `silentOnly`.
- `silentOnly` files have audio removed by the worker before a proxy exists, and the original is never served. The one exception is the worker making that proxy, which sends `X-ALM-Lease: <lease>` from its running `derive` job.

## Memos

A memo is what the director says into a microphone, while they say it. It is one channel of 16-bit little-endian samples, 16,000 a second, with no header. It never becomes an asset, because agents can read those, and they are only thinking aloud until they send it.

- `PATCH /api/memos/{id}` with `Upload-Offset` and a raw body of up to 8 MiB adds to it and returns `{ offset }`. The first part, at 0, starts it. The page makes the id. The wrong offset gets 409 `{ error, offset }`, which is where to go on. One memo is an hour at most, and more gets 422 `too_long`. Memos count against the storage cap like files do, part by part.
- `GET /api/memos/{id}` returns `{ offset }`, or 404 when there is none.
- To get words, start a `transcribe` job for each phrase while they go on talking. The page asks for a draft at every short pause, and for the whole thought once it is over. Only that goes in a field. A phrase that hasn't all arrived gets 422 `not_here_yet`.
- `GET /api/memos/{id}/sound` answers only the worker whose running `transcribe` job sends its lease as `X-ALM-Lease`, and only with that job's phrase. Everybody else gets 403.
- Agents get 422 `owner_decides` for all of it. A `transcribe` job doesn't exist for them either: not in a sync, an event, a history, an edit, an undo or a tool. `access.rs` has the one rule. The worker is an agent too. ALM can't tell it from another agent that claims jobs in its place, for a memo or for a silent-only original, so this stops mistakes and not somebody who means to.
- A memo is deleted when the next one starts, a week or more after it began.

## Jobs

`POST /api/jobs` `{ id, type, projectId, input }` creates one and returns `{ seq, entities }` with the job. Repeating an `id` is harmless and returns the job as it is now. The same `id` with a different type, project or input gets 422 `id_reused`. `generate` is refused here, because it starts from an approval. So is `voice` with the `elevenlabs` engine, because it costs credits. Quote the line instead.

```ts
type Job = { type: string, input: object, status: "queued"|"running"|"succeeded"|"failed"|"cancelled",
  progress?: { fraction?: number, message?: string }, result?: object, error?: string,
  attempt: number, paid?: Paid, people?: { [shotOrBeatId]: string[] }, notBefore?: string }
```

| Type | Input | Result |
| --- | --- | --- |
| `derive` | `{ assetId }` | fills the asset's facts and `derived` |
| `voice` | `{ beatId, text, voice }`. Free, so `voice.engine` is `scratch` or a provider on this machine that [the registry](#providers) says can do `tts`. One here that can't gets 422 `invalid_data`, and one outside 422 `needs_approval`. How to say it can come along too, see [Sound on this computer](#sound-on-this-computer). | `{ assetId?, skipped?, provenance? }`, and patches the beat if its line has not changed. `skipped` says why there is no new voice. A line whose speaker is "On screen" is a title and is never spoken. A newer request, or a voice set since, wins over an older job. `projectId` is required. |
| `voice` without a beat | `{ text, voice }`, 1 to 2,000 characters with a `projectId` and 1 to 300 without | `{ assetId, provenance? }`, a sample to hear before picking a voice, or a line for the film to find by its words. Its origin is `scratch`. It changes nothing else. `projectId` may be null, and then the file belongs to the studio. |
| `pitch` | `{ round, writers, run? }`. No writers means the studio's own three. | `{ pitchIds, problems }`. The pitches exist at once as `writing` and fill in. Until its writer has started, `why` says what the writer is going for. |
| `write` | One of four, each with an optional `run`: `{ pitchId, keptLineIds }`, where the lines may come from any pitch. `{ from: "drafts", round }` for one script from all the ready pitches of a round. `{ from: "idea" \| "script" }` for a script the director wrote themselves, in the project's idea or in its unapproved scenes. That one only cuts it into scenes, and their words stay as they are. `{ from: "film", add: 2, writer }` adds exactly two scenes after the ones that are there. `writer` is who the director chose, by the name that `settings.editor` has for them. Any other `add` gets 422 `invalid_data`, and so does another field, no `writer`, or one who can't write. One who isn't the `editor` of the job's `settings` gets 422 `other_writer`. | `{ sceneIds, shotIds, replaced, pitchId?, wroteBy? }`. See "What `write` does". |
| `crew` | `{ prompt, context: { room?, sceneId?, beatId?, frame?, selectedIds?, ask? } }`. With `ask: "alternates"` it adds other ways to say `beatId`, and `prompt` may be empty. With `ask: "memes"` it writes three options as cuts, about `assetId` or about something from the library, and `prompt` may say what they should be like. In a meme project it edits the options they have, and `cutId` is the one on their screen. With `ask: "card"` somebody listens while they go through their scenes. `step` is `open`, `say` or `close`, and `about` is the id of what they are saying: asked again with more words, the first answer is dropped and that job fails with "They went on." It changes nothing. `reply` has the changes, in the lines that `agents/card.md` describes, and the page writes them. With `ask: "scene"`, `prompt` is their note on `sceneId`. It changes the words, the camera and who is in the picture of that scene, in one change, and asks for a new drawing when the picture should differ. Where they wrote something meanwhile, their words stay. Notes on one scene go one after the other. The look and the people are never changed: `places` says where to do that, with an `href`. With `ask: "splicey"` it is a turn of Splicey's, see "Splicey". | `{ reply, changeIds, places: [{ label, sceneId?, href? }] }`. Undo the changes from the last to the first. |
| `notes` | `{ noteIds }` | `{ done, failed }`. Moves each note to `done` or `failed` with a reply. |
| `panel` | `{ cutId, seats }`. No seats means all six: `coldViewer`, `continuity`, `brandAndClaims`, `rightsAndLikeness`, `soundOff`, `pace`. A cut without a `renderAssetId` is rendered first. | `{ noteIds, problems, film? }`. `film` is what a `render` answers with, when this job had to make one. Findings are draft notes with that `seat`. The first line of `body` is the finding and the rest is the evidence. |
| `place` | `{ setId, over?, run? }`. Free, like `draw`. Draws a place of a film with nobody in it, because they asked on its page. With a `run`, `write` asks for it: every scene there waits for somebody new, and the place is drawn meanwhile. `over` is the picture they want another one for. Two at once are one picture. | `{ assetId }`, and it is the set's `emptyAssetId` |
| `quote` | `{ items: [{ shotId, recipe } \| { beatId, recipe }] }` | `{ centicredits: number[], balanceCenticredits?, referenceHashes? }`, one price for each item in order, what is left at the provider when it says so, and which files the prices are for. See "Spending". |
| `mockup` | `{ characterId, count?, versions?: [{ description, wardrobe }], over?, note?, change?, productId?, run? }`. Free, like `draw`. Draws somebody from the front, 1 to 3 times, and three without a `count`. Each joins `mockups` as it is drawn. The `projectId` is the film it is for, also for somebody of the studio. Without one, `productId` says whose look they get. `over` is one of their pictures, `note` what they said and drew about it, and `change` the same in a sentence. | `{ assetIds }` |
| `develop` | `{ characterId, lookId?, only?: { place, feeling?, outfitId?, over?, note?, count?, change? }, run? }`. Free, like `draw`. Makes the whole sheet from the approved front, and leaves alone every place that has a picture. `only` is one place, and that again. `count` is 1 to 3 of it to choose from, and one without it. `change` says in a sentence what should be different, for whoever has no marks to send, such as Splicey. `note` stays as the page writes it. Without an approved front it gets 422 `no_front`. The front of another look is drawn from that of the first. | `{ assetIds }` |
| `kit` | `{ productId, campaignId?, brief? }`, with a null `projectId`. Drafts what a workspace or a campaign doesn't say yet, and never touches what it does. `brief` is the text of a brief the director brought, which the page reads on this machine. ALM drafts from it like from their own words, and doesn't put it in the kit. The space around it doesn't count, an empty one is none, and one of more than 24,000 letters gets 422 `invalid_data`. A second job for the same gets 422 `already_running`. | `{ draft }`, with the kit's own field names |
| `draw` | `{ shotId, takeId, recipe, run?, sceneIds? }`. With a `run`, the worker goes on to the next scene without a picture when it is done, and `sceneIds` are then the only scenes it goes on to. Each drawing hands them to the next one. Free, so `recipe.provider` is one that [the registry](#providers) says can `draw` and is `free` or on a `subscription`, and nothing asks the director. Today those are `codex` and `google`, and ALM puts in `settings.imagesBy` of the job's own `settings`, whichever of them was asked for. Any other gets 422 `needs_approval`, whatever the recipe says it costs. Queuing it makes the waiting take, and the take ends with the job. A reference has to be the approved picture of a place on a character's sheet, a picture in a character's `referenceAssetIds` with `origin: import`, or a picture ALM made for this project, or a cleared frame of a scene in rough 3D: one in the `previs.keyframeAssetIds` of a scene of this film, or the `frameAssetId` of one of its lines, with `origin: render` and nothing in its `madeFrom`, however far back and whoever made it, that couldn’t go along by itself. It ends at a picture on somebody’s sheet, which the director approved. A picture of their own in `referenceAssetIds`, also a `photoOfPerson`, goes only until they have an approved `front`. Another gets 422 `not_on_sheet`. `recipe.params.after: [{ takeId, shows, place? }]` names earlier drawings of the same film, who is on them, and the place when it is the first drawing of this one's place. `recipe.params.chain` says what a still of a set follows, see "Stills of a set". `recipe.params.setId` is where this one was drawn. `recipe.params.empty` is there while the place has no picture: the words to draw it from with nobody in it. The first scene in a place has the worker do that before anything else, and put it on the set. A scene that follows goes on as soon as it is there. If it fails, the scene is drawn without. Pictures that a drawing finds while it runs, such as this one or an earlier frame, weren't there when it was checked. So right before each goes out the worker of a `draw` or `place` job asks `POST /api/worker/jobs/{id}/pictures` `{ lease, assetIds }`, which answers `{ assetIds }` with those that may. The rest stay here and the scene is drawn without them. A 422 means that the drawing itself may not go any more. `recipe.params.place` is the name of the place when its picture is among the references, after the people. `recipe.params.pictures` says who or what is on each reference, in their order. `recipe.params.product` is the name of the product when the last reference before the close-ups is its picture. `recipe.params.look` is how many pictures of the look there are. They are the last references. They stay home when everybody in the scene has a picture and so does the place, and `recipe.params.lookFor: "place"` says that they are only for drawing the place empty. `recipe.params.known` is there when the kit has no picture of the look and somebody has no face yet: then the one picture that `look` counts is of somebody ALM knows from the workspace. An empty place is drawn without it. A drawing made with other ones than the kit has now isn't sent along for later ones. Everybody with a picture goes along with it every time, also when they change the same drawing again and again, and their face is never taken from a drawing. `after` names people only when they have none. A drawing made from an older description of somebody or some place isn't sent along for them. `recipe.params.shows: [{ id?, name }]` is who the drawing itself was asked to show. `recipe.params.onScreen` has the ids of those whose face only plays on a phone, a TV or another screen in it. Their picture goes along after those of the people in the room, and they are not in `shows`. The worker waits for those and sends them along. `params.from: { takeId, change }` makes it the same picture as that take with one thing different, and that one goes along. `params.note: { sentences: [{ text, marks, isHeard? }], marks: [{ id, at, shape, box, points }], seen?, was? }` is what they said and drew about the picture before, from their cards. It stays with the take, so every revision knows what was asked for. With marks the picture goes along a second time, with the marks on it, which the worker draws from their points. A sentence that `isHeard` is about the words and stays here. Without a picture to start from, the sentences go with the words of the scene. When a sentence names the product, or says "our app", the product's words and picture go along as if the scene named it. `params.over` names the drawing it replaces. `params.brought` is true for one that came along with its film from another copy of the studio. Its cast had other words and pictures there, so it is old only when its scene changes, or when the director approves a face that isn't among its references. `params.knownFaces` has the pictures they had approved here when it came, which don't make it old either. A job that names a blocked drawing in any of these gets 422, so whoever asks leaves it out: one that is blocked, that was made from something blocked, or that shows somebody blocked. The scene is drawn from the next best, which is another drawing, the empty set or the words, and `params.leftOut` has the names of the scenes whose picture it went without. And a provider that charges gets `needs_approval`. | `{ assetId }` |
| `proof` | The same, without a `brief`, which gets 422 `invalid_data`. Draws a person, a place and a card in that look, for them to judge it by. `POST /api/worker/jobs/{id}/pictures` says for a `mockup`, a `develop` and a `proof` which pictures may go along: those of that character, those of the look, and the approved fronts of the usual cast. A `mockup` and a `develop` may also take a drawn picture of anybody else who isn't blocked, chosen on their sheet or one they came to ALM with, and never a photo. | `{ assetIds }` |
| `produce` | `{ ask: "plan", mark }` or `{ approvalId, quoteId }`. Free. `mark` says which script a plan is for. The server starts the other one itself, whenever the director says yes to a quote with shots or adds one to an approval. | For a plan, `{ takes: [{ shotId, takes, why }] }`: the shots that want more than one take. The other waits until all takes of that quote are over, tries a plain failure once more within the cap and with the same files, and never one that a filter turned down, writes a `critic` on each take, and makes the first cut when the film has none: `{ cutId? }`. |
| `generate` | `{ quoteId, shotId, takeId, recipe, people?, referenceHashes? }` for a take, `{ quoteId, beatId, line, speaker?, recipe, people?, referenceHashes? }` for a voice | `{ assetId, skipped? }`. Paid. See "Spending". |
| `render` | `{ cutId?, preset }` | `{ assetId, srtAssetId?, vttAssetId? }`. Without a `cutId` it renders the live film. |
| `export` | `{ cutId, rev?, presets, audience: private\|public }`. `rev` is the version they asked about. | `{ assetIds, warnings? }`, or a refusal with the sentences of `POST /api/exports/check` |
| `icon` | `{ brandId, url }`, with a whole `http` or `https` address. `projectId` is the kit's own, so null for one in the studio. | `{ assetId }`. Free. Only the director starts it, and an agent gets 422 `owner_decides`. The file gets the address as `sourceUrl`, the kit's `workspace` and `rights: "unknown"`. It becomes `iconAssetId`, unless the director asked for another address since or put a picture there themselves. A kit has the icon of the address they asked for last. |
| `transcribe` | `{ memoId, from, to }`, a phrase of a memo in samples, up to a minute long and all of it here. `projectId` is null. | `{ text }`, empty when nobody spoke. Free, and made on the worker's own machine. The names of products, of the studio's cast, and Splicey, ALM and Higgsfield are spelled as they are in ALM. Only the director starts one, and an agent gets 422 `owner_decides`. |
| `previs` | `{ spec, sceneId?, mode?, passes?, keyframeFrames? }`, with a `PrevisSpec`. Free. `mode` is how the scene was shown when somebody asked, as in `ScenePrevis`, and the page always says it. `passes` can have `color`, `clay` and `depth`, each once, and `color` is always made. `keyframeFrames` are up to 100 frames that are kept as pictures too, in order. See "The ALM Engine". | `{ assetId, clayAssetId?, depthAssetId?, keyframeAssetIds?, diagnostics, usedSoftwareGl? }`: the clip, its other passes, a PNG for each of `keyframeFrames`, and what won't look right. With a `sceneId` it is on the scene as well. |
| `postfx` | `{ stack, range?, preview?, takeId?, shotId?, cutId?, sectionId? }`, with an `FxStack`. Free. `range` is `[from, to]`, the first frame with effects and the first one after them, 1 to 3600 frames. `preview` is `normal`, or `splitWipe` or `slowMo` for a clip that is only there to look at. `cutId` and `sectionId` come together. A field that isn't there is left out and never null. See "Effects on a clip". | `{ assetId?, fxStackHash, usedCpuFallback?, lowConfidenceFrames?, newTakeId?, previewAssetId? }`: the picture or clip with its effects, or the frames in which it lost a logo, and never both |
| `inspect` | `{ assetIds?, sceneIds?, question?, provider? }`: 1 to 8 pictures, each once, 1 to 500 scenes of the film, each once, or both, and what to look for in up to 2,000 characters. `provider` is a model on this machine that [the registry](#providers) says can look at `images`. Without one nobody is asked, and the pictures are only measured. Free. See "The check before the shoot". | `{ findings: Finding[], marks?, lookedBy? }`, with no findings when nothing is wrong |
| `audio` | One of five by its `does`, an `AudioInput`. `{ does: "music" \| "sfx_text", prompt, modelId?, controls?, consentVerified? }`, `{ does: "sfx_video", videoAssetId, prompt?, … }`, `{ does: "lipsync", videoAssetId, audioAssetId, … }`, `{ does: "beats", assetId }` and `{ does: "tempo", assetId, tempo }`, with a `tempo` from 0.96 to 1.04. Free. See [Sound on this computer](#sound-on-this-computer). | `{ assetId, provenance? }`, a new file, or `{ bpm, beatsSec, confidence }` for `beats`. Never both, and an answer of another shape gets 422 `invalid_data`. |

**Jobs keep the settings they started with.** A new `pitch`, `write`, `draw`, `place`, `mockup` or `develop` gets `input.settings` from ALM: `{ writers, editor, imagesBy, drawingsAtOnce, roughVoices, goAllTheWay }`, as they are at that moment. A step of a run hands them to the next one, so a running film goes on as it began. A job without them in a `run` that has begun gets the ones of that run. `settings` that no other of these in the same `run` has are refused, and so are any on a job of another type. A job that is sent again without them is still the same job. For a `private` film they name only the models on this machine that the director chose, if there are any.

**A run** goes from an idea to a drawn storyboard by itself. Every job in it carries the same `run`, a UUID that the page makes. Without one, a job does its one step and stops.

- **A `pitch` can say which idea it is from.** `ideaMark` in its input is a short mark of the text, made by `apps/web/src/writers/idea-mark.ts`. The page compares it with the idea as it is now, to ask whether the writers should write again. Without it nobody asks.
- **`pitch` starts `write`** when all the writers are done, or 60 seconds after the second draft. `write` starts as many drawings as `drawingsAtOnce` says, and each drawing starts the next one. Which scene that is, and what its words are, is decided at that moment, so an edit made on the way is in it. A scene is tried once in a run.
- **A job starts the next one before it ends,** so when no job of a run is `queued` or `running`, the run is over. The next one's id comes from the run and the step, so a job that runs again after a crash finds what it started.
- **`POST /api/runs/{run}/stop`** ends its jobs as `cancelled`, and returns them with the takes and drafts that ended with them. What was made stays. A draft or a script that was still being written ends as `failed`. Any further job with that `run` gets 422 `run_stopped`. To go on, start a new run with the step that is missing.
- **Who is drawn first.** All free drawings share `drawingsAtOnce`. What they asked for themselves goes first, then everybody's first sketch, the places whose scenes wait, the other sketches, and then the scenes in the order of the film. Sketches go by how much somebody is in the script. The rest of a character's sheet comes last. While a scene is made none of it begins, and one that is under way stops for a scene and begins again later. See `apps/worker/src/people/turns.ts`.
- **A drawing waits when the subscription has little left.** It is `queued` with a `notBefore`, and `progress.message` is the sentence for the director. It looks again within the hour and goes on by itself. Only the drawings that were under way wait, so as many as `drawingsAtOnce`. When the director has chosen somebody else for `imagesBy` since, that one draws it the next time it looks. The file then says who drew it, and the recipe who was asked. A release from before `imagesBy` refuses a waiting drawing of `google`, and it can be asked for again there. It also takes the drawings that `google` made for clips.

**What `write` does.** One change brings everything, so one undo takes it all back, and the same job run twice makes one script.

- **`from: "film"` only ever adds.** It goes on with the film as it is, and the scenes that are there, their lines, shots, pictures and the project itself aren't touched. It takes nothing away and adds no closing card.
  - An answer that hasn't exactly two scenes, or has one that is only words on a card, is refused, and nothing of it lands.
  - The new scenes are drawn by themselves only when `writer` is also `settings.imagesBy`, because the director was told about nobody else. The welcome page chooses them for both. Otherwise the first picture stands in.
  - Only `writer` is asked, whom the director was told about. ALM takes the job only when that is the `editor` in the job's own `settings`. Before the worker sends anything it reads today's settings, and when somebody else is the `editor` by then, the job fails and nobody hears of the film. In a film that stays on this machine it is enough that they are still one of the `writers`. When they can't, because of a sign-in, a limit or [a monthly cap](#paid-by-use), the job fails with that sentence and nobody stands in. They hear the words of the film and see no picture.
  - Whoever [the registry](#providers) says can `draw` for nothing draws the new scenes, when there is a `run`. Those drawings have the new scenes as their `sceneIds`, so a scene that was there and has no picture gets none. For anybody else the picture of the first scene stands in: each new scene has it as its `frameAssetId`, and its lines have a closer `move`. No field marks that. `isStandIn()` in `apps/web/src/production/stand-in.ts` tells it from the picture being that of a scene that was there before, wherever either of them stands in the film, and a drawing or a take ends it.
  - The onboarding makes the ids of the job and of its `run` from the film's own, so two windows and a reload ask for the same job.
- **Every other one takes away the unapproved scenes that were there.** If they edited those meanwhile, they stay and the new ones go after them. `from: "drafts"`, and `from: "idea"` with a `run`, start without them pressing anything, so they leave the old scenes alone if they ever changed one by hand. If they ask for another script while one of these is being written, it ends with no scenes.
- **Each scene gets its first shot,** over all of its lines, with a `camera` and everybody who is seen in `characterIds`. What we see is the scene's `action`, and `prompt` stays empty, so an edit to the scene is an edit to the picture. A plain title card and a talk have no shots. `shotIds` are in the order of the scenes.
- **Whoever is in it and not in the cast becomes a character of the film,** with a look and clothes, so they are the same person in every picture. They are written to fit what the film looks like, `filmLook()` in `apps/web/src/cast/prompt.ts`. If neither the product nor the film says that yet, the script brings one line for the film's `look`. A real public person gets `parodyPending`. The next script uses the same characters. It takes away the ones it doesn't need, unless they changed them or they are a real person.
- **In a run, whoever is new is found while the script is cut into scenes.** Each gets a look, clothes, a line on who they are (`backstory`) and how they talk (`speechStyle`). They are characters of the studio, so somebody they approve can come back, and `project.casting` has them by their name in the script. `role: "main"` is somebody they would choose the face of: `stage` is `mockup`, and a `mockup` job starts with three different versions. `role: "minor"` is an `extra` and is just drawn. A scene that shows a `mockup` waits. Every other one is drawn, and the page starts the rest when they approve them or make them an extra. Until then no other film knows them, `isInFilm()` in `apps/web/src/film/casting.ts`. The next script takes away a `mockup` or an `extra` that it doesn't need and that they did nothing with.
- **The cast comes first.** When their idea names only a role and somebody in the cast fits it, they play it. `project.casting: [{ role, characterId }]` says so, from the moment the script is done.
- **Every place it is in becomes a set of the film,** named once with its look and who sits where, and each scene has it as its `setId`. The next script uses the ones that are there, and takes away those it doesn't need, unless they changed them. A talk and a plain title card have none.
- **`from: "drafts"`** has the editor make one script from all of them, and then cuts it into scenes without being able to change a word that is said. An `action` may be put in other words where the camera of its scene needs that. `pitchId` is the script and `wroteBy` the vendor of its editor, which is `settings.editor`. If that one can't, the next one does. Every line they kept, from any round, is in it once, word for word. What they wrote as dialogue in the idea may come out sharper, and then what they wrote is one of the `others` of that part.

**The script.** The one script made from the drafts of a round is a `pitch` in that round too. `madeFrom` tells it apart, `isScript()` in `apps/web/src/writers/rounds.ts`, and `roundOf()` leaves it out. It exists from the moment the editor starts, so a page can say truly where it is.

- **`parts: [{ id, name, what, rows, approach?, others? }]`** is what happens, in order, in a draft and in the script. Each line has the `part` it is in. `rows` are the marks of the rows of the idea that a part covers, and a line of a draft has the `row` it plays. ALM numbers those rows itself, `rowsOf()` in `apps/worker/src/writers/breakdown.ts`, and an editor who leaves one out has to say so in `left: [{ text, why }]`.
- **While it is `writing`,** `outline` has the names of all its parts before the first one is there, and `parts` and `lines` have the finished ones. If another vendor has to take over, both start again. Then it is `ready` and the scenes come, all in one change.
- **While it is cut into scenes** it is `ready`, and `scenes: [{ title, camera, lines, again? }]` has every scene that is decided so far, with the ids of its lines. When the check finds something, all of them come once more. Until a scene is there again, the one from before stands with `again: true`. The film's own scenes come all at once after it, and only those count.
- **`from` of a line** is whose words it has: the id of a draft, `owner` or `editor`. ALM finds that out by comparing the words. What a model says about it isn't used.
- **`others: [{ from, place, idea, lines }]`** are the really different ways a part could go, each with whole lines that have ids of their own. `instead` takes the place of the part and `after` comes after it. Where the director left something open, every draft is there. `from: "owner"` is what they wrote, where the script says something else than that. Where it is only tidied up there is none. A way has exactly the rows of its part, so when it is swapped in nothing is lost and nothing comes twice.
- **A part with `others` shares its scenes with no other part.** Two small ones without may share one. Each `beat` has `from: { pitchId, lineId }`, so its line and its part can be found from it, also after they moved or split scenes.
- **The ways are on the scenes too,** each whole, so a card needs nothing else: `ways: [{ id, by, what, place, action, camera?, lines: [{ id, speaker?, text, action? }], takeId? }]`. `by` is `owner`, `editor` or the vendor. `way: { id, by, pitchId, what? }` is the one that is up, which is in the scene's lines and not in `ways`. When a way covers several scenes, each gets the lines for its own rows, and none where nothing else is said. So a swap is one change to one scene: the lines, `action` and `camera` trade places with what was up, and nothing is deleted. A line that stays the same stays the same beat, with its voice. An `after` way adds a scene behind this one. It is there while no line of the film has a `beat.from` with one of its lines. `takeId` is the card's, and ALM never fills it. While it is on the screen and its way isn’t up, the scene waits for a picture of its own. The lines keep their ids, so `beat.from` still says whose words they are.
- **Everybody in a way has the name the script gives them,** also when that writer called them something else.

A render `preset` is `review` or `master`, then an optional shape (`-16x9`, `-9x16`, `-1x1`, `-4x5`), then an optional `+captions` to burn them in: `review`, `master-9x16+captions`. A review is at most 1080 pixels on its short side and carries a notice when anything in it is not cleared. Only a plain `review` or `master` becomes the cut's `renderAssetId`. A blocked asset refuses the render. A render is attached only to the cut it shows. If the cut changes meanwhile, the worker renders it again.

Two more presets make slides from the live film, with one slide for each click, and take no `cutId`: `pptx` and `pdf`. In the PowerPoint file, words on cards and signs are text they can edit, in the brand's own typeface, which comes along inside the file when it is TrueType and allows it, clips start with their slide, and the lines they say are the speaker notes, with actions in brackets. The PDF has the slides alone. `result.assetId` is the file.

An export takes those presets and five more. `captions` gives an SRT and a VTT. `stems` gives dialogue, effects and music as 24-bit FLAC, each as long as the film. They add up to the mix before its final limiter, all turned up or down by the same amount. `poster` is a JPEG of the first frame that isn't black, and `poster@480` is one of frame 480. `page` packs an approved cut into a ZIP: one web page that plays it, with its poster and captions. `page@480` picks the poster. The page loads nothing from anywhere else, it needs the audience `public`, and ALM never publishes it. `picture` is the first section of the cut as a PNG, once everything on it has come in. `picture-1080x1350` draws it at another size, and `-jpg` or `-pdf` at the end makes another kind of file. A PDF keeps letters as letters. When words on it can't be read where they lie, the file is made and `warnings` says so in a sentence, such as "picture: The headline can’t be read on what is behind it." Pass that on. An `export` may carry the cut's `rev`. Then it makes files of that version only, and fails if the cut has changed since. A client can also find the files again by it. Everything in one export shows the same version of the cut, and `assetIds` follow the order of `presets`. Captions are left out when nobody speaks.

The worker calls out only. `POST /api/worker/claim` `{ worker, types }` waits up to 25 seconds and returns `{ lease, job: Entity, local? }` with a 60 second lease, or 204. With `local: { provider? }` nothing in the job may leave this machine: the worker asks no model and no provider outside, and `provider`, an id in the registry, does everything that a model is needed for. Without a `provider` nobody may be asked. A job of [the ALM Engine](#the-alm-engine) always has a `local`. `POST /api/worker/jobs/{id}` `{ lease, status, progress?, result?, error? }` renews (`running`), finishes (`succeeded`) or fails (`failed`) it, and returns the job. With `later`, an `until` and an `error` that says why, it goes back in line until then and keeps all its attempts. A lost lease gets 409, and the worker stops. Sending the last report again is harmless. The worker writes what a job makes through `/api/uploads` and `/api/changes`, then reports. An unpaid job whose lease runs out is queued again, three times at most.

### The ALM Engine

`previs`, `postfx` and `inspect` are done on this machine for nothing, or not at all. A worker films a `previs`, puts the effects of a `postfx` on a clip, and does an `inspect`.

- **Nothing outside and nothing paid starts as one of them.** The server looks through the whole input, however deep. A `provider`, `vendor` or `engine` who isn't on this machine, a `recipe` that doesn't say who, `settings` that lead to anybody outside, or a `costCenticredits` that isn't 0 gets 422 `needs_approval`. So does one of those that can't be read, such as a `provider` that is null.
- **It is checked again when a worker claims the job,** and one that names somebody outside by then fails and isn't given out.
- The claim always has a `local`, whatever film it is for. Only `inspect` can have a `provider` in it, the one that it names.
- Anything else that isn't in the shapes below gets 422 `invalid_data`, also `settings` that stay here. `crates/core/src/engine.rs` and `apps/web/src/protocol/engine.ts` have the same shapes, and the files in `fixtures/engine` hold both to them.

```ts
type PrevisSpec = { version: 1, shot: ShotSpec,
  room?: Room,                              // without one it plays on an open floor
  assets: PrevisAsset[],                    // up to 200, each with an id of its own
  module?: { source: string },              // up to 64 KB of code, in a sandbox without a network
  controls?: Control[] }                    // what the director can turn without touching the code
type ShotSpec = { shotId?: string, width: number, height: number,   // even, 16 to 3840
  fps: number, frames: number,              // up to 120, and 1 to 3600
  camera?: Array<{ at: number, position: Point, target: Point, fov: number }>,   // the first at frame 0, then in order
  framing?: { subject?: string,             // the id of a thing. Without one, the first person, or else the first thing
    size?: "WS"|"MS"|"MCU"|"CU",            // from head to feet, from the waist, from the chest, or the face
    lens?: number,                          // 24 to 85, in millimeters on a full-frame camera
    move?: "static"|"pushIn"|"pullOut"|"dollyTrack"|"orbit"|"pan"|"tilt"|"crane" } }   // a shot has a camera, a framing or both
type Room = { width, depth, height,         // 1 to 100 meters, around the middle of the floor
  color?, floor?, ceiling?, wainscot?: { height, color? },
  openings?: Array<{ type: "window"|"door", wall: "back"|"front"|"left"|"right", at, width, height, sill? }> }   // up to 20
type PrevisAsset = { id, name, position?: Point, rotation?: Point, scale?: Point, place?: Placement,
  source: { type: "shape", shape: "box"|"sphere"|"capsule"|"plane", color? } | { type: "picture", assetId } |
    { type: "mannequin", motion?: "idle"|"walk"|"sit"|"reach"|"wave"|"jump", color? } |
    { type: "particles", effect: "smoke"|"exhaust"|"fire"|"magic", color? } }
type Placement = { on?, leftOf?, rightOf?, inFrontOf?, behind?,   // ids of things that come before it in the list
  facing?: string,                          // the id of any other thing, or `camera`
  gap?: number }                            // 0 to 50 meters, 0.15 without one
type Control = { id, label } & ({ type: "number", min, max, value } | { type: "color", value } |
  { type: "toggle", value } | { type: "choice", options, value })
type Point = [number, number, number]       // right, up and towards the camera, in meters. `rotation` is in degrees

type ScenePrevis = { mode: "keyframe"|"previs-3d",   // what stands for the scene: its stills, or the shot in 3D
  spec: PrevisSpec,
  assetId?, clayAssetId?, depthAssetId?, keyframeAssetIds?: string[],   // what was last made
  keyframeFrames?: number[], diagnostics?: Diagnostic[], usedSoftwareGl?: boolean,
  mark?: string }                           // which spec all of that shows, by `previsMark()`
type Diagnostic = { kind: "outOfFrame"|"cameraInWall"|"cameraInThing"|"outsideRoom",
  thing?: string,                           // the id of the thing in the spec that it is about
  from: number, to: number, what: string, fix: string }   // both frames count, and `what` and `fix` are sentences

type Finding = { id: string,                 // the same for the same thing each time, and of its own in one answer
  code: "blackBorders"|"blackPicture"|"wrongShape"|"tooSmall"|"unreadable"|      // measured
    "outOfFrame"|"cameraInWall"|"cameraInThing"|"outsideRoom"|                    // what the solver said about the shot in 3D
    "oldPrevis"|"missingKeyframe"|"staleStill"|"looseStill"|"missingStill"|"unstyledBeat"|   // what goes together
    "placeDrift"|"castDrift"|"otherFlaw"|"notLookedAt",                           // what a model here saw, or why none looked
  severity: "error"|"warn"|"info", message: string,        // a sentence or two for the director
  sceneId?, beatId?, assetId?,
  fix?: { kind: "rechain"|"addKeyframe"|"rerenderPrevis"|"redraw", label: string, sceneId?, beatId?, shotId? } }
type FxStack = { version: 1,
  ref: { id: string, number: number, previousId?: string },   // which version of which stack, and the one before it
  nodes: FxNode[],                          // up to 32, over up to 8 files. Each takes only what comes before it
  output: string }                          // the id of a node
type FxNode = { id } & ({ type: "source", assetId } |     // the first one is what the job is about
  { type: "grade", input, exposure, contrast, saturation } |
  { type: "bloom", input, threshold, amount, halation?, radius? } |
  { type: "grain", input, amount, seed } | { type: "vignette", input, amount } |
  { type: "blend", input, over, mode: "normal"|"add"|"multiply"|"screen", amount, mask?, region? } |
  { type: "colorSwap", input, from: Color, to: Color, tolerance, softness, mask? } |
  { type: "steamSoften", input, amount, scale, seed, mask?, region? } |
  { type: "sparks", input, count, speed, color: Color, glow, seed, region? } |    // 1 to 2000 of them, at a speed of 0 to 4
  { type: "logoRepair", input, assetId, pins: Pin[], shading, blur, grain, occlusion?: boolean, confidence? } |
  { type: "wgsl", input, source, uniforms?: { [name]: number } })   // one at most, up to 64 KB, with up to 32 numbers
type Color = string                         // such as "#d0342c"
type Region = { x, y, w, h }                // a part of the picture, as shares of it
type Pin = { frame: number,                 // counted from the start of the clip. 1 to 32 pins, in order
  corners: [Spot, Spot, Spot, Spot] }       // top left, top right, bottom right, bottom left
type Spot = [number, number]                // shares of the picture, right and down, -0.5 to 1.5
```

**Where things are in a previs.**

- `position` is the middle of a shape or a picture, the point on the floor where a person stands, and where particles come from. A shape is 1 meter on each side before its `scale`, and a person 1.78 meters tall. Everybody and everything looks to the front, `[0, 0, 1]`, until it is turned.
- A `place` puts a thing next to others, as seen from the front, and on the floor unless it says `on`. Then `position` is how far from there, and can be left out. `leftOf` and `rightOf` can't come together, and neither can `inFrontOf` and `behind`. `rotation` goes on top of what `facing` does.
- Somebody who walks starts at their place and goes where they are turned. Somebody who sits `on` something has their hips on it, and anybody else who sits gets a stool.
- A `framing` changes the `camera` in this order: `lens` the angle, `size` how far away it is, and `move` goes on top. Without a `camera` it stands in front of the `subject`, 35 mm and `MS`. `pushIn` and `pullOut` begin at the `size`. `dollyTrack`, `orbit` and `pan` go along with a subject who walks.
- `at` of an opening is its middle: to the right on the back and the front wall, and towards the front on the others. It lies inside its wall and over no other, and a door has no `sill`.
- The code in `module` has one default export, a function that gets `{ THREE, scene, camera, controls, assets, shot, random }`. `controls` has the values by their ids, and `assets` the things. What it returns, a function or something with an `update`, is called with `(frame, seconds)` before each frame. It runs in the page that draws, in Chromium's sandbox: no network, no cookies, no workers, and it is killed when it doesn't come to an end.

**What comes out.** Every clip is H.264 High, `yuv420p`, with its index at the front, and exactly as long as `frames`. `clay` is all one neutral gray. In `depth` white is near and black is far, by the same distances through the whole shot. Smoke and light are only in `color`. Without a graphics card the processor draws the same, slower, and `usedSoftwareGl` says so. The files have the origin `render`, the pictures in them as `madeFrom`, and no more rights than those have. With a picture of the `private` workspace in it, a file is `private` as well. A picture that is `blocked` is refused. With a `photoOfPerson` in it, every one of the files is one too.

**`previs` on a scene.** The worker puts what it made there in one step, and `mark` says which spec it was.

- It leaves the scene alone when that is approved by then, when its `spec` is another one, or when the director took it out of 3D meanwhile, also before a worker had the job. The files are in the library all the same.
- With a `mode` in the job's input, the scene has to have a `previs` of that `mode` still. Without one, it doesn't matter how the scene is shown, and a scene that never had a `previs` gets one with the `mode` `keyframe`, so the film doesn't change until the director says so. One that had a `previs` once and has none now gets none.
- A job that starts over after it was on the scene films nothing again. Its result is what it put there.
- An edit to the `spec` leaves the clip where it is. It plays on, and it is an old one while `mark` isn't that of the `spec`. A clip that lands meanwhile and the edit both stay. An undo takes back the edit and leaves the clip, and the undo that takes the scene out of 3D takes the clip along.
- In a scene with the `mode` `previs-3d` the film plays the clip from the start of the scene to its end, over drawings and over takes that nobody picked. Footage that the director picked goes before it, line by line. Without a clip it plays as with `keyframe`.

**Effects on a clip.** The first `source` of a `postfx` is the clip or the picture that it is about. What comes out is as large and as long as that, and every other `source` plays along with it frame by frame and holds its last one.

- **A stack that was used is never changed.** An edit makes the next `number`, with the one before as its `previousId`.
- `input`, `over` and `mask` are ids of nodes. An effect with a `mask` is where that picture is bright, and one with a `region` only in there. `seed`, `frame` and both ends of `range` fit into 32 bits. `halation`, `radius`, `tolerance`, `softness`, `scale`, `glow`, `shading`, `blur`, `confidence`, and the `amount` of steam are shares, 0 to 1. `radius` and `scale` are shares of the height. The `exposure` is in stops, and `contrast` and `saturation` of 1 change nothing.
- **What comes out.** A clip is H.264 High, `yuv420p`, BT.709, with its index at the front. Only the frames of the `range` are taken apart. All others go straight into the new clip, and the sound is copied byte for byte, when an MP4 can hold it. A picture becomes a PNG. A side is up to 3840 pixels.
- **On the graphics card or without.** `usedCpuFallback` says that the processor drew it. It does the same sums, slower. A `wgsl` needs a graphics card, and without one the job fails and says so. A driver that plays one on the processor counts as none.
- **A `wgsl` can't get at anything.** It is one `@fragment` function that gets `source`, `samp` and a uniform `fx` with `time`, `frame`, `progress`, `size` and its `uniforms`, all in group 0. `fx` is a `struct`, and none of the `uniforms` is called like one of the four. It has no memory to write to, no extensions, lists of up to 4096 numbers all together, and only `for` loops that say outright how often they go around and never step past the last number there is. `apps/web/src/cut/postfx/check-wgsl.ts` has these rules for the page and the worker. The process that runs it is killed at a limit, and when nothing happens for a minute.
- **`logoRepair` follows something flat from its `pins`** through all frames of the `range`, and the pins are on frames of it. It takes away what is written there, puts the picture on, and gives it the light, the blur and the grain of the clip. Whatever passes in front stays in front, unless `occlusion` is false. **ALM never guesses where a logo is.** When it is less sure than `confidence` in any frame, 0.6 without one, it makes nothing at all. A frame in which it couldn't follow the logo, or in which two pins contradict each other, is lost whatever the `confidence` is. The job succeeds with `lowConfidenceFrames`, counted from the start of the clip, and the director pins the logo there or leaves those frames out.
- **A part of another clip,** such as a take that was paid for, goes over this one with a `blend` of the mode `normal`, an `amount` of 1, and a `mask` or a `region`. When that is all of the stack, every sample outside of the mask goes into the encoder exactly as it came out of the clip. The paid take itself comes from `generate`, with a quote and a yes of its own, and never from here.
- An answer that isn't whole, contradicts itself or has a null in it gets 422 `invalid_data`, and the job goes on.
- `fxStackHash` names what the effects look like: the nodes, the `output` and the `range`, and not the `ref`. The file has it as a tag, `fx:<hash>`, beside the tag `post-fx`. A render counts it among what decides a section, so other effects make only those sections again.
- **Nothing changes in place.** With a `takeId` or a `shotId` the shot gets one more take, `newTakeId`. It has the recipe of the take it was made from, with `costCenticredits: 0` and `params.postfx: { from?, stack, hash, usedCpuFallback?, waits? }`. A pick stays. `waits: true` is on a take that was made while its scene was approved. It never plays by itself, whatever else the shot has, also when that is a frame and no take. The film goes on as it was until the director picks this one. With a `cutId` the worker only makes sure that the section still shows this file. The page puts the new one there, also after it was closed in between, as one step that undo takes back. It only changes which file is shown, and an approved cut goes on in a new version. When the director changed the clip there meanwhile, the new one only lies ready.
- A clip to look at has `previewAssetId`, the same as `assetId`. It is no take, and nothing plays it.
- **The rules of its files go on to it.** The new file has them as `madeFrom`, no more rights than the strictest of them, and is `private`, `silentOnly` or a `photoOfPerson` when one of them is. A film of the Private workspace makes only `private` ones, each a file of its own. A file that is `blocked` is refused.

**Stills of a set.** A still that is drawn from a frame in 3D keeps the room, the light and the people of the others. `apps/web/src/production/chain.ts` plans that for the page and the worker alike.

- **Which ones belong together.** With frames in 3D it is every shot in the same place, in the order of the film, whatever scene it is in, and without a place those of its scene. In a scene without 3D the first shot is drawn as always, and its further ones follow it. `chain.still` counts from 1.
- **What goes along,** always in this order and before everything else, so that the numbers in the words are those of the pictures: the frame of the 3D clip that the shot begins with, which decides the geometry, then the first still of the set, then the one that shows whoever isn't in that one and has no picture of their own. The frame is also the first of `referenceAssetIds`. After them come the people, the place, the product and the rest as in any `draw`. No empty place is drawn first.
- `recipe.params.chain: { still, keyframe?: { frame, mark }, master?: { takeId, shows, product? }, hero?: { takeId, shows, product? }, follows?: takeId[] }`. `mark` is the `previsMark()` of the shot the frame shows, `shows` is who is known from that still, and `follows` are takes that are only waited for.
- **The master is the first still of the set and never another one.** While it is missing or blocked, or the shot has no cleared frame in 3D, the still isn’t drawn and the page says what to do first, `whyHeld()` in `drawing.ts`. Where the first still can be drawn it is asked for as well, unless a picture of the director’s own is there.
- **One after the other.** The worker starts a still once every take in it is over, and draws one of a set at a time, also when two pages asked for them and neither knows of the other. Without the first still, or when that or the frame may not go any more, nothing is drawn and the take says why. A `hero` that may not go stays here, and the still is drawn without it. Every picture is asked about once more when it is the still’s turn, right before it goes, and then they are counted.
- **What it was made from** is in the `madeFrom` of the still: the frame, the first still and the hero. So their rights and the `private` workspace go on to it.
- **When one is behind.** A still is old once its first still or its hero is another take, or once the `spec` in 3D is another. Nothing draws it again by itself. The director does, and that makes a new take.

**The check before the shoot.** An `inspect` with `sceneIds` looks through the stills of those scenes, in the order of the film. It changes nothing.

- **Without a `provider`** everything is measured, also the picture of a scene or a line that the director brought: black bars along an edge, a shape that isn't the `aspect` of the film, a shorter side under 540 pixels, a file that can't be opened. Then come the `diagnostics` of the shot in 3D while they are of that very shot, lines without a frame in it, and stills that are missing or behind.
- **With one** the model there also gets each still next to its frame in 3D and the first still of its set, and says where the room or the people are others. A still that is behind anyway isn't shown. Of the models that are installed, the first that can look at pictures does it.
- **When nobody there can look,** because the model only reads, the program isn't running or it has none, the job still succeeds with all that was measured, and one finding `notLookedAt` says why.
- `marks` has a short mark of each scene as it was checked, `sceneMark()` in `apps/web/src/production/scene-mark.ts`. The words and pictures its stills would be drawn from now are in it, and what the solver said. With another one by now, what was said doesn't count any more. `lookedBy` is the model that looked.
- A `fix` is only an offer. A `rechain` without a `shotId` is for all the stills of its scene. The page does it when the director presses, and never in an approved scene.

### Sound on this computer

Music, sounds, moving lips and voices come from models on this computer, in an `audio` or a `voice` job. The shapes are in `apps/web/src/protocol/audio.ts` and `crates/core/src/audio.rs`, and `fixtures/engine` holds both to them. An `audio` job is one of the ALM Engine, so it is free and stays here: whatever names somebody outside or a price gets 422 `needs_approval`, also deep inside `controls`. A voice from a provider goes through a quote and the director's yes as before.

```ts
type AudioTask = "tts" | "stt" | "sfx_text" | "sfx_video" | "music" | "lipsync" | "align"
type VoiceDirection = {                     // beside `text` and `voice` in a `voice` job
  emotion?: string, stylePrompt?: string,   // "whispering, out of breath"
  referenceAudio?: uuid, consentVerified?: boolean,
  seed?: number, durationTarget?: number, tags?: string[],
  controls?: Record<string, string | number | boolean | string[]> }   // what else that very model has
type Provenance = { modelId, modelHash, adapter, seed?, rights: "cleared"|"temp"|"unknown", durationMs }
```

- **A direction is there or it isn't.** What nobody says is left out, and `null` is refused. Words have something in them besides white space, as Unicode has it, and their length counts in characters and not in what JavaScript calls length. The recording to copy is `referenceAudio`, right beside the words. In the `controls` of a `voice` job it gets 422 `invalid_data`.
- **`controls` are the model's own.** Their names and limits are in its catalog entry. What nobody set has the model's own `default`, which the worker puts in. The server checks only their shape, and the worker, which has the model, says which of them it doesn't know. A direction in a `voice` job that the model can't follow is left out, because a film may have been directed for another one. A `referenceAudio` never is.
- **A voice is copied only with a yes.** A job with a `referenceAudio`, in the input or in its `controls`, gets 422 `needs_consent` unless `consentVerified` is `true`, whoever asks. The worker asks once more, and so does the process that has the model.
- **Only the director says that somebody agreed.** A `voice` or an `audio` job with `consentVerified: true` from anybody else gets 422 `needs_owner`, whatever it is for. An agent can ask for everything that needs no yes.
- **Moving a real person's lips** takes the same yes, when the clip or anything it was made from is a `photoOfPerson`.
- **Every file that goes in is held to the same rules,** whether or not somebody is copied: `videoAssetId`, `audioAssetId`, `assetId` and `referenceAudio`. It has to be there, a clip where a picture is taken from it, and a clip or a sound where that is heard. It can't be `blocked` or `silentOnly`, nor of the Private workspace for a film that isn't private. All of that holds for everything it was made from as well, however far back and also when that was deleted since, and a `blocked` file with the same bytes counts. Otherwise it is 422 `bad_reference`. The server asks when the job is made and again when a worker takes it. The worker asks before the model starts and once more before it saves anything.
- **What comes out is a new file,** and what went in stays as it was. `madeFrom` has every file that went in, also the recording of a copied voice, and leads from there to all that is behind it. Its `rights` are the strictest of the model's `outputRights` and of everything behind it, and it is a `photoOfPerson` when any of that is. It is private in a private film. A `seed` is in its `provenance` only when the model said which one it used. Music and sounds have the origin `generated`, and a moved lip or a changed tempo `render`.
- **Everything that a model made is at −16 LUFS** over its whole length, with one gain. What is quiet in a line stays quieter than what is loud. A line goes to the model whole, unless its adapter says that it takes a few sentences at a time.
- **The beats** are found in any music, whoever made it. Under a `confidence` of 0.3 there is no beat that anybody would tap along to, and the page moves nothing. It moves cuts by at most a quarter of a second, through one step on the cut.

**`AudioModelManifest`** is what a model of the [catalog](#tools-on-this-computer) says about itself on one system.

```ts
type AudioModelManifest = { version: 1, id, name, does: AudioTask, adapter: string,
  recommended: boolean,
  codeLicense: { spdx, url },               // of the program that runs it
  weightLicense: { spdx, url },             // of the model itself, which is often another one
  outputRights: "cleared"|"temp"|"unknown",   // what its sounds may be used for
  runtime: "onnx"|"ggml"|"os"|"mlx"|"cuda"|"cli",
  hardware: { tiers: string[] },            // "cpu", "apple-silicon-16gb", "gpu-vram-8gb". Any one is enough
  controls: Record<string, Control>,
  files: Array<{ path, url, bytes, sha256 }> }
type Control = { title, description? } & (  // a small part of JSON Schema
  | { type: "string", enum?, format?: "multiline"|"asset", maxLength?, default? }
  | { type: "number"|"integer", minimum?, maximum?, multipleOf?, default? }
  | { type: "boolean", default? }
  | { type: "array", items: { type: "string", enum?, maxLength? }, maxItems?, default? })
```

One is `recommended` only when both licenses are `Apache-2.0`, `MIT`, `BSD-3-Clause`, `BSD-2-Clause` or `ISC` and `outputRights` is `cleared`. The page draws `controls` whatever they are. `referenceAudio` is the only one that is a file, and it always is one. No control is called `provider`, `vendor`, `engine`, `recipe`, `settings`, `costCenticredits` or `consentVerified`.

## Splicey

One assistant over the whole app. The shapes are in `apps/web/src/protocol/splicey.ts`, and that file and this section change together. Three sides take part: the **page** the director speaks on, the **server**, and the **worker**, where they think.

**A turn is a `crew` job** `{ prompt, context: SpliceyContext }` with `context.ask: "splicey"` and a null `projectId`, on every page. There is one conversation for the whole studio.

- `step: "open"` when the key goes down, with an empty `prompt`. It wakes them and ends at once with an empty `reply`. `step: "say"` is what the director said, with the map of the screen, what the marks lie on, and up to three pictures they pasted. They are stored before the turn is sent.
- Only the director starts one. A request with `X-ALM-Agent` or from an agent's address gets 403 `forbidden`, as with `decide`.
- Of the context, only `pictures` counts as something that goes out and is checked for it. Every other id in it is just words.
- The map has at most 64 KB. The server keeps it beside the job: the worker gets it with its claim, and no event, sync or progress has it.
- One turn at a time. When the director says something else, the worker cuts the one before short. What was done stays, and its `result` says `isCutShort`. The page stops a turn with `POST /api/jobs/{id}/cancel`.
- The studio's sync has the 20 newest finished turns with `step: "say"`, without their maps. A finished `open` is in no sync. The worker picks up the conversation from them after a restart, and so does a page that has just loaded.
- `result` is a `SpliceyAnswer`.

**The map** has everything in the window that means something, by the page's own marks. Splicey works from it alone, so a thing says what it is, how it stands and what a press does. `name` only has to be the only one on this screen. The worker writes the map as text, gives everything with an id a short name such as `line16`, and turns these back before anything leaves. No model ever sees or copies an id.

**Their words as they come.** The worker sends `POST /api/worker/jobs/{id}/said` `{ lease, reply, doing? }`, up to ten times a second, and the server passes it on as a `said` event with the data `SpliceySaid`. Nothing is stored and it has no `id`. Each has the whole answer so far, so a page that missed one has lost nothing. The end is the job's `result`.

**Their own work** is signed `Splicey`, and the rules for agents hold for it. The worker sends `X-ALM-Lease` with every `/api/changes` and `/api/jobs` of a turn. So the server knows what belongs to it, and refuses it with 409 once the turn is over or stopped. They may use the pictures in this turn's `context.pictures` and in those of earlier turns that are still in the conversation, on a character and with a drawing, and no other picture of the director's.

**Undo.** `POST /api/jobs/{id}/undo` `{ id: <new change id>, changeIds }` takes back a whole turn, the newest change first, all of it or nothing, with a 409 like `revert`. That is what Splicey changed, which the server knows by the lease, and the page's own steps for them, which are in `changeIds`. They can be mixed up, such as a scene that the page unlocked before they changed a line in it. The `changeIds` in the result say what they changed, so Undo and Cmd+Z know that there is something, also after a reload. Pictures that were made stay, as something to choose from.

**Asking the page.** Some things only the director's page can do, as the director: press a button, use a control, go to a page, ask for a price, make somebody again.

1. The worker sends `POST /api/worker/jobs/{id}/ask` `{ lease, id, ask }`. It waits up to 25 seconds and returns `{ answer }`, or 204 for "not yet". Sending the same `id` again goes on waiting and asks nothing twice.
2. The server sends an `ask` event with the data `AskEvent`, once more on each new connection while it is open. It has no `id` of its own in the stream.
3. The page whose id is in `page` sends `POST /api/asks/{id}/take` `{ page }` before it does anything. It can be taken once, within 8 seconds, while the turn runs. Otherwise the answer is 409 `too_late`, and the page does nothing.
4. Then it does it and sends `POST /api/asks/{id}/answer` `{ page, answer: AskAnswer, words }`, within 60 seconds. `words` is what the director said that this was done on.
5. When nobody took it, the worker's call gets 408 `nobody_there`: nothing was done. When it was taken and no answer came, it gets 408 `unclear`: it may have been done, and Splicey looks before they try again. They never repeat an unclear one that costs.

`take` and `answer` are the director's and get 403 from agents, like `decide`. `ask` and `answer` are at most 64 KB each. The server doesn't read them.

**The page's controls.** Two asks go through the UI SDK, which knows what a slider or a choice can be set to.

- `{ do: "snapshot" }` answers with `controls`, a list of `UiControl`, and `hasMore` when they don't all fit. It has no `map` and changes nothing. What is hidden or behind an open sheet isn't in it, and neither is Splicey.
- `{ do: "act", ref, action, value? }` uses one of them: `press`, `setValue` or `setOpen`. The answer has the `map`, as after a press.

`act` always has a limit of 0, and there is no price it can be given. The page refuses it, whatever the director said, for anything that costs, is `isFinal` or has `data-agent-confirm`, for anything behind a sheet, and for `setValue` while the director is typing. What it changed goes with the turn's Undo and with Cmd+Z, as after a press. So does what follows a moment later, unless the director touched the page meanwhile, or words they said came in: then it may be theirs, and only Cmd+Z takes it back. A refused `act` puts nothing in the turn's Undo but what a press had changed already. The page is never handed to the browser's own agent.

**Cards.** A `reply` can have cards in it, as `apps/web/src/genui/catalog.ts` describes them. They name things by id only. The worker turns the short names in their `…Id` and `…Ids` props into ids before the reply leaves, and touches no other JSON or words.

**Money.** The page decides this in code, whatever Splicey says. It presses something with a price only when all of this holds, and otherwise answers with the reason and the right price:

- The ask has `centicredits` and their `unit`, and they are what the button costs right now. A price on the map, in an ask and in an answer is in hundredths of its `unit`, `credits` or `usd`, and in credits when it has none. The same number in the other one is another price.
- The director had that price before the words that started this turn: it was on the map sent with them, or an earlier `reply` of Splicey's in this conversation said it, exactly as `money()` writes it: "18.75 credits", "1 credit", "$1.23", and "$31" for whole dollars. What they say in this turn doesn't count.

The quote, the cap and the approval are the ones of the button. The page sends the director's words with its yes, as `words` in `decide`, and the approval keeps them.

**What can't be undone.** Splicey can open what leads to it, such as the question before something is deleted. The last button is `isFinal`, and the page refuses to press it for them. So is everything that only the director can say: who agreed to be shown and which files they may use, and in Settings the API keys, the caps, who writes, edits and speaks, and which updates ALM takes. A field that is `isFinal` takes no words from Splicey either.

**The private workspace.** Splicey is a model outside, so nothing `private` reaches them. The page leaves such things out of its map, and on a page of a private film it answers every ask but `goTo` with a no. ALM refuses a map with anything private on it with 422 `private_workspace`, and takes it out of an answer. In what the worker reads for them there is none of it.

## Settings

How the studio works is set once, for every film. It is no entity, so it isn't in a sync, has no history and can't be undone. An older release never sees it.

- **`GET /api/settings`** returns `{ settings, models, chatgpt, allowances }`.
- **`PATCH /api/settings`** takes only the fields that change, and answers like the `GET`. `null` goes back to the default. Two devices that change different fields both keep theirs. An agent gets 422 `owner_decides`.

| Setting | Values | Default |
| --- | --- | --- |
| `writers` | One to three who can do `text` and `json` by [the registry](#providers), each once. See the names below | `anthropic`, `openai`, `google` |
| `editor` | One of them | `anthropic` |
| `imagesBy` | The id of a provider that can `draw` for nothing or on a subscription. Every free drawing is theirs. A job that draws for a film keeps the one it was asked for with, and a `proof` goes by today's setting. Only when that one has no room, and the director has chosen somebody else since, does the other one draw it | `codex` |
| `drawingsAtOnce` | 1 to 4. A run starts as many, and the worker never draws more at once for all films together | 4 |
| `roughVoices` | `own`, or the id of a provider that speaks for nothing. One that costs money is refused until ALM can ask for a limit first | `own` |
| `talkKey` | `alt`, `alt-right`, `meta-right`, `ctrl` | `alt` |
| `goAllTheWay` | Whether a run goes on without their yes to a pitch | `false` |
| `onboarding` | Where they are in their first steps, or null when nobody has begun. See below | `null` |
| `updateChannel` | `stable`, `nightly`. Which updates the desktop app offers. See below | `stable` |

**Whoever is `metered` needs an API key and a monthly cap above 0 before they can be chosen.** Without them a new choice gets 422 `needs_key` or `needs_cap`. One that is chosen already stays when either goes, so that everything else can still be set, and then every call is refused before it goes out. That holds for each part by itself: a writer that lost its cap can't become the editor.

A model on this machine is whichever the program there lists first, because the registry can't know what the director installed.

A setting that is missing, or that this release can't read, is the default and never an error. What a newer release wrote stays in the row.

**`onboarding`** is `{ version: 1, status: open|skipped|done, at: picture|change|writer|iterate|shoot, projectId, passed }`. No job keeps it, and like every setting only the director changes it.

- `projectId` is a UUID that the page makes. It is written down **before** the film is made under it, so a crash in between never makes a second film. The film may not exist yet, or not any more.
- `passed` has the steps that need an account and were passed over: `writer`, `shoot` or both.
- Only the place is kept. Whether there is a picture, a change or a take is in the film itself, and the page goes back to the first step whose work isn't there. It starts no job by itself.
- The page shows `/welcome` by itself only while this is null and the studio has no project. Any other `version`, name or field is refused.

**`updateChannel`** is `stable` for the tested releases, or `nightly` for those, the betas and what is built from `main` most nights. Any other value is refused with 422 `invalid_data`, and in the row it counts as `stable`. No job keeps it, and only the director changes it.

- The page only sends it here. The desktop app has the server in it, reads the setting there, and looks for an update again as soon as it changes. When the server can't start or its database can't be read, the app goes by `stable`.
- Nothing ever goes back to an older version, because an older one may not be able to read the database. Whoever goes from `nightly` to `stable` keeps what they have until a newer stable release is out.
- `stable` reads `latest.json` of the newest stable release on GitHub, and `nightly` reads `nightly.json` on the branch `feeds`. Either way the app takes only a signed archive from the GitHub release of that very version.
- A copy from a package manager looks for no updates on either.

**Names here aren't always ids.** `writers`, `editor`, the `writer.vendor` of a pitch and the `vendor` in a report were there before [the registry](#providers). In them `anthropic` and `openai` have always been the subscriptions, and old studios, their history and devices that were away are full of them. So they keep that meaning, and the two APIs of the same names in the registry have another name in these places. This never changes what a stored choice costs.

| Name here | Provider | Paid |
| --- | --- | --- |
| `anthropic`, or `claude` | `claude` | On a subscription |
| `openai`, or `codex` | `codex` | On a subscription |
| `anthropic-api` | `anthropic` | By use |
| `openai-api` | `openai` | By use |
| anything else | the one with that id | |

ALM always answers with the first name of each. A name that nobody knows is refused in a new choice, and can be read everywhere. Anything called `provider`, and the slot of a key, is the id. `crates/core/src/providers.rs` and `apps/web/src/protocol/providers.ts` have this table.

**`PUT /api/worker/status`** is how the worker says what its models can do. It takes `{ models, chatgpt, allowances }`, replaces what it said before and answers 204. It needs `X-ALM-Agent`. ALM can't tell the worker from another agent.

- `models: [{ vendor, model, state: ready|limit|signIn|broken, says, until, checkedAt }]`. A program on this machine is in it while it runs, with the model it would write with, and `higgsfield` with an empty `model` and whether it is signed in. Whoever has an API key is only in it once they were used. `says` is a sentence for the director, one line of at most 200 characters, and never what a tool printed. `says` and `until` may be null.
- `allowances: { [providerId]: { windows: [{ usedPercent, resetsAt, minutes }], drawUntil, checkedAt } }` is how much of each subscription is used. Drawings wait once `drawUntil` percent of a window is used. `resetsAt` and `minutes` may be null.
- `chatgpt` is `allowances.codex` under its older name, or null. A report may leave either out, and ALM always returns both.
- A report in which only a `checkedAt` is new sends no `settings` event.

## Tools on this computer

The programs and models that ALM can install, such as FFmpeg and the local voices. `engines/tools/catalog.json` is the list, the server has it built in, and `custom-models.json` in the tools folder adds the director's own. Nothing here is an entity. **ALM downloads nothing that the director didn't ask for.**

The server and the worker have to look in the same folder: `ALM_TOOLS_DIR`, then `ALM_MODEL_DIR`, then `tools` in ALM's own folder. The server reads three things there and trusts nobody's word for them: `custom-models.json`, `selection.json`, and the `receipt.json` of each installed entry. A model of the director's own that the worker would refuse is left out.

**`GET /api/tools`** returns the state, for the director and for agents:

```ts
{ platform: "win-x64" | "mac-arm64" | "mac-x64" | "linux-x64" | null,
  decided: boolean,                       // false until the director has chosen
  selection: { tts: string, stt: string,     // an id, "recommended" or "none"
    sfx_text?, sfx_video?, music?, lipsync?, align? },   // missing until somebody chooses, and then "recommended"
  entries: Array<{
    id, kind: "tool" | "phonemes" | AudioTask, version, name, description,
    recommended: boolean,                 // ALM's pick for this computer, one at the most for each kind of model
    requires: string[], sizeBytes: number,
    license: { name, url? }, source?, attribution?,   // of a model, the same as `weightLicense`
    // Only a model has these. One that somebody added has no `codeLicense` and `weightLicense`.
    outputRights?: "cleared" | "temp" | "unknown",
    codeLicense?, weightLicense?, adapter?, runtime?, hardware?, controls?, voices?,   // as in `AudioModelManifest`
    fits?: boolean,                       // whether this computer is large enough
    missingPack?: string,                 // where in the tools folder its pack would be, while there is none
    custom: boolean, installed: boolean,
    status: "idle" | "queued" | "downloading" | "installed" | "error",
    doneBytes?, totalBytes?,              // only while downloading, and as far as anybody knows
    error? }>,                            // a sentence for the director, only with "error"
  wanted: string[] }                      // what the worker is to install, in this order
```

`sizeBytes` is what there is to download. An address that somebody added may not say how much that is, and then it counts as 0. `recommended` in the selection follows ALM's own pick through every release.

**ALM's pick depends on the computer.** Of the models that ALM recommends for a task, it is the largest that fits and can run, by `hardware`, the memory, the chip and the largest graphics card by NVIDIA. One that is installed goes before a larger one that isn't, so an update or a new pack changes nobody's voices. A pick from an earlier release goes on where it is installed. When every one that fits still needs a pack, the largest of them is the pick, and `missingPack` says where the pack belongs. `recommendedFor` in `engines/tools/select.ts` and `pick` in `apps/api/src/tools/catalog.rs` go by the same rules.

**A pack** is what a model runs on when that isn't part of ALM: the runtimes `mlx`, `cuda` and `cli`. ALM never installs one and never runs `pip`. The director puts it on this computer and says where it is in `packs/<adapter>/pack.json`, in the tools folder. It is `{ version: 1, python, home? }`, with the whole path of a Python that has the model's own package in it and, for a model whose makers ship only a folder, that folder. Or it is `{ version: 1, command: [program, ...] }` for a program that speaks [ALM's protocol for models](../engines/audio/runners/alm_protocol.py) itself. An adapter has small letters, digits and single dashes in its name, and the program has to be one that may start.

**What such a program may do.** It is the director's own and trusted like any other program they installed. ALM still gives it no key, tells it to stay offline, and with ALM's own side of a pack nothing in that Python reaches anything but this computer. It gets a folder for small files that goes when it does. What it made is taken only when it is a plain file in the job's own folder, and never a link. A job never has the program's own words in its `error`, because those can have the director's words and folders in them.

**A model of the director's own** is one entry in `custom-models.json`, for any task and any adapter of ALM's but `os-voice`: `{ id, version, kind, adapter, name, files, description?, license?, outputRights?, voices?, requires?, controls?, sentences? }`. `outputRights` is `temp` until they say otherwise. It needs what its adapter needs, such as `espeak-phonemizer` for Kokoro and Piper, unless `requires` says something else. A model that only listens has no `outputRights`, `requires` or `controls`.

| Route | Body | What it does |
| --- | --- | --- |
| `POST /api/tools/choice` | `{ preset: "recommended" \| "skip" }`, or an id for any of `tts`, `stt`, `sfx_text`, `sfx_video`, `music`, `lipsync` and `align` | Writes `selection.json`. A preset is about `tts` and `stt`, and `skip` is `none` for both. What is left out stays as it was. It installs nothing. |
| `POST /api/tools/install` | `{ ids }` or `{ preset: "recommended", includeDictation? }` | Puts them in line, with what each `requires` ahead of it, and leaves out what is installed or in line already. The preset is FFmpeg and the recommended voice, and dictation only with `includeDictation: true`. Whatever else a model does is large, and comes only by its id. One that failed is tried again. |
| `POST /api/tools/cancel` | `{ id? }` | Takes one out of the line, or all of them. What has come so far stays on the disk, and the next install carries on from there. |
| `POST /api/tools/progress` | `{ id, status: "downloading" \| "installed" \| "error" \| "cancelled", doneBytes?, totalBytes?, error? }` | How the worker says how far it is. Answers 204. |

- The first three are only for the director. An agent gets 403. They answer with the new state.
- `progress` needs an agent, as `PUT /api/worker/status` does, and the director gets 403. It counts only for an entry in `wanted`, so a word that comes after a cancel brings nothing back. `cancelled` takes nothing away that was asked for again since. `installed` counts only with a receipt in the folder, and is an `error` without one.
- An id that isn't in this computer's catalog, or a model of the other kind, gets 400 `unknown_tool`, and nothing of that request is done. A body of another shape gets 422 `invalid_data`.
- The line is only in memory. After the server starts again nothing is wanted until the director asks.
- The worker reads `wanted` every few seconds and installs one at a time. It stops one that isn't in there any more. When it stops itself, it says nothing, and the next one goes on.
- A `tools` event with the data `{}` says that `GET /api/tools` has a new answer. It has no `id` and isn't sent again.
- While `selection.tts` is `none`, the web app asks for no `voice` job by itself.

## Diagnostics

**`POST /api/diagnostics`** makes a ZIP for a bug report, about how ALM is doing and with nothing in it about the director or their films. It has no body. The answer is `application/zip` with `Content-Disposition: attachment; filename="alm-diagnostics-YYYYMMDD-HHMMSS.zip"`, in UTC, and `Cache-Control: no-store`. It is the director's, and agents get 403. It writes nothing to the database, and neither writes nor moves an API key, so unlike every other `POST` it also works while [the database is damaged](#coming-back-from-a-backup). If it is the first to come upon that damage, the server refuses every write from then on, as it does whenever it finds some.

*Help → Export Diagnostics…* in the desktop app makes the same ZIP without this address, so it needs no page, no running server and no whole database. It puts it into Downloads.

| File | What is in it |
| --- | --- |
| `README.txt` | What is in the ZIP and what never is, for whoever opens it |
| `system.json` | `{ version, revision, commit, os, arch, package }` |
| `tools.json` | `[{ id, version, installed }]`. A model that the director added is only `{ id: "custom", installed }` |
| `database.json` | `integrityCheck: "ok"\|"damaged"\|"unreadable"\|"unfinished"\|"missing"`, the size of each file, migrations, how many entities of each kind are live and deleted, how old and large each backup is, the last recovery, and how many damaged databases were set aside |
| `providers.json` | `[{ id, state, checkedAt, unit, hasCap, connected? }]` for each provider in the registry. Only one that needs a key has `connected` |
| `jobs.json` | `[{ type, status, paidState, count }]` |
| `logs/api-YYYYMMDD.N.jsonl` | The server's log of the last 7 days, 2 MB at the most and the newest first to stay. A line has only `time`, `level`, `message`, `job`, `jobType`, `attempt`, `durationMs`, `errorClass`, `target` and `file` |
| `redaction.json` | `{ redactions: { [rule]: count }, omitted: [{ file, rule }] }` |

What can't be read is `null`, and a name that this release doesn't know is `unknown`.

Three things keep it clean, one behind the other:

1. **Only what is on a list gets in.** Each file is put together from numbers, states and names that are in ALM's code. A log line whose sentence, module or file isn't one of them loses it. A job's id becomes `job-1`, the same everywhere in the ZIP.
2. **Whatever looks private is taken out:** keys, tokens, addresses with a query, email and IP addresses, host names, home folders, and the names of the account and the computer.
3. **Each finished file is read once more,** also behind URL, JSON and base64 encoding. One that still has a secret of this start, the name of the account or the computer, or the home folder in it is left out as a whole, and `redaction.json` says so.

**The log** is in `logs` in the data folder: a new file each day and after 512 KB, 8 files and 7 days at the most, which only this user can read. It never has more than what a line above may have, so what an error said, a prompt or a path is only on the standard output. In code, say what happened in one fixed sentence, put the rest into fields, and add the sentence, and a file that logs for the first time, to the lists in `apps/api/src/diagnostics/journal.rs`. Tests look for any that is missing there.

## Providers

`providers/registry.json` is the only list of who ALM can work with: what each can do, whether what it is sent leaves this machine, and how it is paid. It is built into the server, the web app and the worker, and Settings lists everybody from it. The server goes by its own copy, so no worker or agent can call a paid provider free or an outside one local. Whoever isn't in it is outside and costs money.

| `billing.kind` | What it means | What allows a call |
| --- | --- | --- |
| `free` | On this machine | nothing has to |
| `subscription` | Paid by the month somewhere else | nothing has to |
| `quoted` | Names its price first | an approval, below |
| `metered` | Costs something with every use, and says how much afterwards | [a monthly cap](#paid-by-use) |

**`billing.unit`** is what it counts in: `credits`, `usd` or `none`. Every amount is in hundredths of that, and is shown as "18.75 credits" or "$1.23". **Amounts in two units are never added up,** because nobody knows a rate between them. A sum over several providers is one for each unit. A provider that isn't in the registry, as in an approval from before it, counts in credits.

**`enabledByDefault: false`** means that nobody has tried a provider's prices, field names and files with a real key yet. The worker sends it nothing, and the web app offers its models nowhere. Settings still lists it and takes its key. Today that is `kie`.

### API keys

Keys are in the system's keychain, or on a system that never had one that works, in `secrets.json` in the data folder, which only this user can read. They are never in both, and `secrets.json` says in which. Once the keychain has them, ALM keeps, forgets and reads none while it is locked or gone, so a key that was replaced or deleted can't come back from there later. When a keychain turns up after a start without one, it takes over what was done to the file, deleted keys too. A key goes in and never comes out over HTTP. All three are the director's and get 403 from agents.

- `GET /api/secrets` returns `{ storage: "keychain"|"file", connected: { [slot]: boolean } }`, with every `auth.slot` in the registry.
- `PUT /api/secrets/{slot}` `{ value }` keeps a key in place of the one before. It is one line of printable ASCII, 4 KB at most. The answer is that of the `GET`. No answer repeats what was sent, also not to say what is wrong with it.
- `DELETE /api/secrets/{slot}` forgets one, also when it isn't there, and answers the same.

A slot that isn't in the registry gets 422 `invalid_data`. When the keychain is locked, when it has the keys and is gone, or when `secrets.json` can't be read, nothing changes and the answer is 422 `secret_storage`. The last two calls send a `settings` event. `alm-api` uses the file unless `ALM_SECRETS=keychain` is set, so that a test or a second studio never touches the director's own keys.

**The worker gets a key over the pipe to the app that started it,** and in no other way: not over HTTP, in a command line, in an environment or in a file. With `--supervised` it writes a JSON line on its output, and the app answers on its input:

```json
{"type":"secret","id":"1","slot":"openai"}
{"type":"secret","id":"1","value":"sk-…"}
```

`value` is null when there is no such key. Answers may come in any order. A question may come any time after `start`, and one that nobody answers fails after two minutes. `Secrets::answer` in `apps/api/src/secrets.rs` gives the app its line. The worker passes no key on to a program it starts. The other messages are in `apps/worker/README.md`. A worker that nobody supervises has no keys.

### Paid by use

A `metered` provider can't be approved call by call. The director sets one cap for each month instead, and it holds for every month until they change it. Without one nothing is called. A month is one in UTC, and a call belongs to the one in which it was allowed.

```ts
type ProviderCap = { provider: string, unit: "usd"|"credits", month: string,   // "2026-12"
  capHundredths: number | null,       // null until the director sets one
  spentHundredths: number, reservedHundredths: number, remainingHundredths: number }
type MeteredCharge = { chargeId: string, state: "reserved"|"charged"|"released"|"unknown",
  estimateHundredths: number, chargedHundredths: number | null, cap: ProviderCap }
```

- **`GET /api/providers/caps`** returns `{ caps: ProviderCap[] }`, with every metered provider in the registry. An agent may read it too.
- **`PUT /api/providers/{provider}/cap`** `{ capHundredths: number | null }` is the director's and gets 403 from agents. It returns the `ProviderCap` and sends a `settings` event. `null` takes the cap away. It may be lower than what is spent, and then nothing more goes out this month.
- **`POST /api/providers/{provider}/metered/reserve`** `{ chargeId, attempt, estimateHundredths }` returns the `MeteredCharge`. Only an agent may, and the director gets 403. `estimateHundredths` is the most that the call can cost, rounded up and at least 1. **Call the provider only after a 200, and once.** Adding up and setting aside are one step, so calls at the same moment never pass the cap together.
- **`POST /api/providers/{provider}/metered/settle`** `{ chargeId, attempt, outcome, actualHundredths? }` ends the call and returns the same, also only for an agent. `cap` is the month that the call belongs to.

| `outcome` | When | After |
| --- | --- | --- |
| `charged`, with `actualHundredths` | The provider answered, and this is what it cost, rounded up. A call that failed may have cost something too. | `charged`. What it didn't use is free again |
| `notSent` | It certainly never reached the provider, or the provider turned it down before any work began: a 400, 401, 402, 403, 404, 413, 422 or 429. | `released` |
| `unknown` | It may have reached the provider, or nobody can say what it cost. | `unknown`. The estimate stays set aside for the rest of that month |

- **409 `needs_approval`** means there is no cap, or it is 0. **409 `cap_reached`** means the estimate doesn't fit into what is left. Its sentence says how much that is. Do nothing, and tell the director. Nobody else is asked instead, and the same holds for `already_sent`.
- **`chargeId` names the call, and is the same each time its job runs.** The worker makes that UUID from the job, the provider and the step in the job, never at random. `attempt` is the job's own and counts from 1.
- **409 `already_sent`** means that the provider may already have been paid for this call. It comes for a call that is `charged` or `unknown`, and when a call is still `reserved` by another `attempt`. That one may have sent it before its worker went away, so the call becomes `unknown` in the same step, and its estimate stays set aside for that month. Never send it. The director starts it again if they still want it, as a new job with a new `chargeId`.
- **Only the same `attempt` may ask again.** Sending `reserve` again with the same contents, because the answer got lost, sets nothing more aside. **It looks at the cap again,** so when the director took the cap away or lowered it below what is spent and set aside since, it gets the 409 of a new call. The estimate stays set aside, because the server can't know that the call never went out. The worker does, and settles it as `notSent`. With other contents it gets 422 `id_reused`. Sending `settle` again is harmless.
- **A call ends once.** After that, any other outcome gets 409 `already_settled`, and so does `reserve` for one that was `released`. Only the `attempt` that has the yes may settle it, and any other gets 409 `other_attempt`. So nobody makes an unclear call again, and no worker can talk one away.
- A worker that vanishes leaves its call `reserved`, and the estimate set aside for that month, until its job runs again and finds out.
- When a call cost more than its estimate, that is what counts, and it may pass the cap by the difference.
- The worker never asks a metered provider a second time by itself, also not when the answer can't be used.
- **`billing.prices`** in the registry has what each model costs, in dollars for a million tokens: `input`, `cached`, `written`, `output`, and the same again in `long` for a question of `long.from` tokens or more. The estimate counts a token for every byte of the question and all of the longest answer it allows. A model without a price is never asked. The bill is worked out from the tokens in the answer, or is what the provider says it cost (`saysCost`), and is the whole estimate when neither is there.
- A provider that isn't metered gets 422 `not_metered`. A call that nobody knows, or that another provider got, gets 404.

`crates/core/src/metered.rs` decides all of it, and `apps/worker/src/providers/meter.ts` is the one place in the worker that asks. An adapter that has nobody to ask sends nothing.

## Spending

Only `generate` jobs cost money here. No price, cap or charge may pass one million credits or dollars. `crates/core/src/spending.rs` is the one state machine, and clients see approvals and jobs as read-only entities.

```ts
type Approval = { provider: string, shotIds: string[], beatIds?: string[], standing?: true, capCenticredits: number, basis: string,
  status: "requested"|"approved"|"declined"|"expired"|"spent", expiresAt: string,
  reservedCenticredits: number, spentCenticredits: number, reason: string, words?: string }
type Paid = { provider: string, model: string, approvalId?: string, quoteCenticredits: number,
  reservedCenticredits: number, chargedCenticredits?: number, providerJobId?: string, state: PaidState,
  stoppedProvider?: true, referenceChanged?: true, moderation?: Moderation }
type Moderation = "nsfw"|"content_policy"|"ip_detected"|"safety_filter"   // what a provider's filter had against it
type PaidState = "quoted"|"approved"|"reserved"|"submitted"|"succeeded"|"failed"|"refunded"|"unknown"
type Recipe = { provider: string, model: string, prompt: string, params: object, referenceAssetIds: string[],
  costCenticredits?: number }
```

```mermaid
stateDiagram-v2
  [*] --> quoted: a quote is asked for
  [*] --> approved: a quote joins an approval
  quoted --> approved: the director says yes
  approved --> reserved: its turn at the provider, and it fits the cap
  reserved --> submitted: worker says "submitting", once
  reserved --> approved: the provider was stopped
  submitted --> succeeded: settled
  submitted --> refunded: settled
  submitted --> failed: settled, or certainly never sent
  submitted --> unknown: unclear, or the worker vanished before the provider's id
  quoted --> unknown: ALM came back from a backup
  approved --> unknown: ALM came back from a backup
  reserved --> unknown: ALM came back from a backup
  unknown --> succeeded: the director settles it, and the file is here
  unknown --> failed: the director settles it, and there is no file
  quoted --> failed: declined or expired
  approved --> failed: declined, expired or over the cap
  reserved --> failed: declined, expired or not allowed out
```

A job's `status` follows its money. It is `queued` from `quoted` to `reserved`, `running` while a worker holds it, and `failed` when `unknown`. Declined and expired jobs are `cancelled`.

`provider` is an id in [the registry](#providers), such as `higgsfield`. All amounts of an approval, its quotes and its jobs are in what that provider counts in. It has to be spelled the same in the recipe, the approval and `alm-api grant`, because that is how they are matched. `params` is whatever that provider's adapter reads. `lines: [{ beatId, text }]` is what a take is asked to say, as the script has it when it is ordered. It is left out when they wrote the prompt themselves. It is for captions. No adapter sends it, and nothing checks that the beats are still there.

### From a price to a take

1. `POST /api/quotes` `{ id, projectId, items: [{ shotId, recipe } | { beatId, recipe }] }` queues a free `quote` job. An item with a `shotId` is a take. One with a `beatId` is a voice for that line, and `recipe.prompt` holds the words to say. All items use one provider, and takes and voices may mix. The policy check runs first.
   What a quote was asked for never changes, and its takes get exactly that. The page shows the director the prompt, the settings and the files from the quote's own `input`, each file with its SHA-256 from `referenceHashes`, and never from the shot, which may have other words by then.
   A request that waits for a yes, also after a reload, can only be approved on the page while what it buys is what it was. When the director's own page asked for it, the shot has to make the very same recipe now. When an agent did, with a recipe of its own, nobody may have changed the shot, its scene or its lines since the quote. Otherwise the page offers only a no, and it takes a new price. `isOutdated()` in `apps/web/src/production/outdated.ts` decides that.
2. `POST /api/approvals` `{ id, quoteId, capCenticredits, reason, basis?, expiresAt? }` asks the director. The provider, shots and lines come from the quote. It gets 422 `quote_pending` until the quote is finished, and `quote_failed` if it failed. The cap has to cover it. An approval lasts 7 days unless `expiresAt` says otherwise. The `generate` jobs exist from here on, so the UI can list each price.
3. `POST /api/approvals/{id}/decide` `{ decision: "approved"|"declined", capCenticredits?, words? }` is the director's click. `words` is what they said when they decided it by voice, and the approval keeps it. Declining an approval they gave earlier stops everything not yet sent. Each job for a shot gets a `take` with the status `waiting`.
4. `POST /api/approvals/{id}/jobs` `{ quoteId }` starts a fresh quote's takes with what is left of the cap. Use it for a changed recipe. A new shot or line gets 422 `needs_approval`, and so does an approval they haven't given yet. So does a shot or a line that a filter turned down after the director said yes to this approval, also one from `alm-api grant`, whatever the recipe says now.

A quote starts its takes once. Sending any of these again is harmless. Each returns `{ seq, entities }` with what changed, or with the approval and its jobs when nothing did.

- Reserving happens in the same transaction that makes a job claimable. Spent, reserved and waiting credits never pass the cap.
- **One paid job is on its way to a provider at a time**, across all approvals. The next one goes once the provider has said which job the last one is, because its records don't always say which job a charge was for. **Up to three are in the works**, and a shot has only one of its takes out at once. The oldest job that fits under its cap goes next, whichever approval pays for it. So a change to one approval may also return a job of another.
- **Nothing is bought again for a shot or a line that has an `unknown` job**, by anybody and at any provider, until the director settles that job. A quote gets 422 `unsettled` with a sentence for each such shot or line. Leave those out and ask again. In a request for an approval, in takes added to one and in the director's yes, their jobs end as `cancelled` with that sentence and the others go on. If none is left, the answer is 422 `unsettled`. A take that was already approved waits, and goes on once the first is settled. One that a worker already holds gets `unsettled` on `submitting`.
- An `unknown` job doesn't hold the provider. It keeps its credits and the next one may start with the rest. A job that only fits if those credits come back waits for the director to settle it.
- When a take settles, its take entity becomes `ready` with its `assetId`, or `failed` with a `reason`, in the same change. The worker does not patch it.
- When a voice settles, ALM puts it on its line if the line's words and speaker are what they were when the quote was asked for. That is a change of its own, so the director can undo it. If they differ, the line is gone, its scene is approved or it got another voice since, the line stays as it is and the job's result says why in `skipped`. The sound is stored either way, so the UI can offer it. The job's input has the `line` it speaks.
- A quote is an estimate. The director can lose the overrun of the job that is running, plus that of any `unknown` one. Say so on the approval card.

### What needs the director

These two calls and `decide` get 403 from agents. A job that needs them stays in the studio sync after it is over.

- `POST /api/jobs/{id}/settle` `{ chargedCenticredits }` ends an `unknown` job at what the provider's own records say. Use 0 if it never charged. If the worker kept the file, the job becomes `succeeded` and the take `ready`, or the voice goes on its line. If not, it becomes `failed`, and a replacement needs a new quote.
- `POST /api/providers/{provider}/resume` lets a provider go on. A charge above its reservation sets `stoppedProvider` on that job, also when the director settles it themselves, and ALM sends that provider nothing until they do this.

### What the worker does

**A `quote` job** is free and ends like any other job. Claim it, price each item, and report `succeeded` with `{ centicredits: [...] }` to `POST /api/worker/jobs/{id}`. Give one whole number for each item, in the same order, rounded up. If one item can't be priced, report `failed` with a sentence that says which and why. A quote may upload reference files to the provider. ALM has checked by then that they may leave.

**`referenceHashes: Array<{ [assetId]: string }>`** in the same result has the SHA-256 of what goes out for each file, in lowercase hex, with one entry for each item in the same order. That is the hash of the copy that is sent, and not always the asset's own. Each entry names every id in the item's `recipe.referenceAssetIds` and no other, and is empty for an item without files. Anything else gets 422 `invalid_data`. It may only be left out when no item has a file. ALM puts each entry into the `generate` job it becomes, as `referenceHashes: { [assetId]: string }`, and leaves an empty one out. So the director's yes is to those very files.

**What goes out for a file** depends on what the recipe's `params.roles` says it is for:

| File | What is sent |
| --- | --- |
| A picture | Its `derived.proxy`, which doesn't say where a photo was taken |
| A clip a model is to follow (`video_references`, `video_urls`, `video_url` or `reference_video_urls`) | The original, in full quality |
| Any other clip | Its `derived.proxy` |
| A `silentOnly` clip, whatever it is for | Only its `derived.proxy`, which has no sound. The original never leaves, and a quote or a take waits a little for a copy that is still being made |
| A sound | Its `derived.proxy` if it has one, or else the original. Never one that is `silentOnly` |

Each provider has its own word for a use, and the recipe has that word. These mean the same:

| Use | Words |
| --- | --- |
| The first picture | `start_image`, `start_image_url`, `first_frame_url` |
| The last picture | `end_image`, `end_image_url`, `last_frame_url` |
| Pictures of people and places | `image_references`, `image_urls`, `input_urls` |
| Clips to follow | `video_references`, `video_urls`, `video_url`, `reference_video_urls` |
| Sounds to go by | `audio_references`, `audio_urls`, `audio_url` |

A file can change while a worker gets it, so the worker looks at all of them again once they are here, for a price as for a take, and before anything leaves. It also reads every one of them once more, also when it was on its disk already, so the hash is that of the very bytes that go out. One that isn't what its name says is thrown away and ends the job with `referenceChanged`. A job with files and without `referenceHashes`, from before they were written down, isn't sent at all: it takes a new price.

**A `generate` job** makes one take or one voice. A take's input is `{ quoteId, shotId, takeId, recipe }`. A voice's is `{ quoteId, beatId, line, speaker?, recipe }`. Speak `recipe.prompt`, not `line`, which is only there to compare. `recipe` is what was priced, with the price in `costCenticredits`. Send exactly that, with the files in `referenceHashes`. Its money is in `data.paid`. It ends only at `POST /api/worker/jobs/{id}/paid` with `{ lease, step }`, which returns the job. The ordinary endpoint refuses its end with 422 `paid_job`.

1. **Look at `data.paid.state` first.** `reserved` means nobody has sent it. `submitted` means a worker that vanished did, so skip to step 5 with its `providerJobId` and never submit.
2. Get the reference files ready. Each id in `recipe.referenceAssetIds` is an asset, and its file is at `/media/{sha256}`. What is sent for each is in the table above, and a silent-only asset has only its `derived.proxy`. When the job has `referenceHashes`, each file has to have the hash that is there. One can differ because a clip turned silent or its copy was made again after the price. Then don't send it. If any of this fails, report `unsent`, and nothing is spent. When it failed because a file is gone or isn't the one it was priced with, add `referenceChanged: true`.
3. Report `submitting`. **Call the provider only after a 200, and once.** A 422 or 409 means do not send. ALM looks at everything that would go out itself here. It answers 422 `reference_changed` and ends the job as `unsent` with `referenceChanged` when
   - the recipe or the `referenceHashes` aren't those of the job's quote any more, to the letter,
   - a file is gone, has no hash in `referenceHashes`, or one that is neither that of the file nor that of its `derived.proxy` by now,
   - or a file is `silentOnly` and its `derived.proxy` isn't the hash in `referenceHashes`.

   It answers 422 `turned_down` when a filter turned the same shot or line down after the director's yes to this approval. That ends the job as `cancelled`, with nothing set aside and nothing charged, so nobody tries it again.
4. Report `accepted` with the provider's job id as soon as it answers, before anything else.
5. Poll the provider. The lease lasts 60 seconds, so renew it about every 20 with `status: "running"` to `POST /api/worker/jobs/{id}`, and add `progress` if there is any.
6. When it is done, read the charge from the provider's own transaction. Upload the file with the job's `projectId`, that project's `workspace` and `origin: "generated"`. Set `rights` too, because `unknown` keeps the file out of public exports. For a voice, set the asset's `durationMs` as well, so the film is timed right at once. Then report `settled`. ALM places the file, so don't patch the take or the line.

| Step | When | After |
| --- | --- | --- |
| `{ type: "submitting" }` | Right before the call that costs money. | `submitted` |
| `{ type: "accepted", providerJobId }` | The provider took the job. | stays `submitted` |
| `{ type: "settled", outcome: "succeeded"\|"failed"\|"refunded", chargedCenticredits, result?, error?, moderation? }` | The provider finished and you know what it charged, after refunds. `succeeded` needs `result: { assetId }`. `failed` and `refunded` need an `error` the director can read, and have `moderation` when the provider's filter was the reason. With `succeeded` that is refused. | the outcome |
| `{ type: "unsent", error, referenceChanged?, moderation? }` | The provider certainly has nothing: you never called it, or it refused the content. Not allowed after `accepted`. `referenceChanged: true` says that a file isn't the one it was priced with any more, and `moderation` what its filter had against it. Both stay in `paid`. | `failed`, no charge |
| `{ type: "unclear", error, result?, moderation? }` | A timeout, a lost reply, a charge you can't find, or anything you can't explain. If the file is finished, upload it and pass `result: { assetId }`, so it isn't lost while the cost is in doubt. | `unknown` |

- **Lost answers.** Sending `accepted`, `settled`, `unsent` or `unclear` again is harmless. A second `submitting` gets 422 `already_submitted`, even if the first answer never arrived. Then report `unsent` if you never called the provider, and `unclear` if you can't be sure.
- **409 `lease_lost`** means the job has moved on. Stop, and report nothing more.
- **422 on `settled`** leaves the job as it was. Fix what the message says, such as a file that is missing or in another project, and report again.
- **Vanished workers.** Before `submitting` the job is queued again, three times at most. After it, a job with a `providerJobId` is queued to be followed up, and one without it becomes `unknown`.
- One `providerJobId` can't belong to two jobs. If ALM says another job has it, report `unclear`.
- Never retry a take yourself. A new try is a new quote.
- **`referenceChanged` waits for the director.** Their yes was to the files in `referenceHashes`. So `produce` never tries a job with it again, and buys a second try of any other only when its new price is for those same files.
- **`moderation` waits for the director too.** The same thing would be turned down again, so nobody sends it once more by themselves, whatever it cost and however much is left of the cap. An adapter reads it from the code or the status the provider sends, and only then from its words. When it can't tell, it leaves it out.

### When a filter turns a shot down

Produce says which provider blocked it and what that cost, which is nothing unless its own records say otherwise. From there the director can change the prompt, or have somebody else asked:

- The page offers one other model, `alternateFor()` in `apps/web/src/production/fallback.ts`: somebody with another filter who can use what the shot has, at the same provider, at Higgsfield, or at one whose key is known to be there. In a `private` film it offers nobody.
- The press sets `model` on the shot, asks for a new quote and shows it. It buys nothing. No approval from before counts for that shot any more, so there is always a price to say yes to.

The no is about everything that waits for that shot or line on a yes from before it. The other takes under the same approval end as `cancelled` in the same step, before one of them can have its turn. One that waits under another approval or a standing one does so when a worker is about to send it.

### What a prompt says

`composePrompt()` puts a prompt together from the script, the shot, the cast and the look. Two things happen to it on its way out, and neither changes what the director wrote.

**For a provider with a filter,** which is everybody outside, `sanitizePrompt()` in `apps/web/src/production/sanitize.ts` puts some words another way: the names of film studios, the age of anybody under 18, and words such as "explodes" that only sound like violence. The same words always come out the same. What somebody says in the picture stays word for word, because that is what is heard. The recipe has the words as they go out, so they are what the director reads before the yes, with a line that says what was put another way.

**It is priced the way it goes out.** ALM writes each prompt of a quote so that no provider's own cleaning up changes a letter of it later: without space around it, and with `Shot: ` in front of one that starts with `@` or `-`, which Higgsfield's program takes for a file or a flag. A line that is spoken loses such a start instead. `canonical_prompt()` in `crates/core/src/spending.rs` does that when the quote is made, and `canonicalPrompt()` in `sanitize.ts` before, so the page shows the same. An adapter sends the prompt letter for letter, or refuses it.

**For a model that gets a clip to follow** it calls the files by number, in the order of `referenceAssetIds`: `@video1`, `@video2` for its `video_references`, and `@image1`, `@image2` for its `image_references`. A first and a last frame have no number.

### A shot that was filmed in 3D

When the scene of a shot has a clip in 3D, that clip goes out with the shot like one of the director's own, before those. It has to be of the shot as it is now, by its `mark`, and be `cleared` with nothing in it that has to stay here: neither the clip nor anything it was made from, however far back, may be private, silent-only or somebody's photo, and all of it is cleared. The stills go by the same rule, except that they needn't be cleared, and one that was drawn from another staging stays here. `mayLeave()` in `lineage.ts` says so. ALM stops at a picture on somebody's sheet, because that one has the director's own yes. A `move` that the director drew on a line goes before it, unless the `mode` is `previs-3d`. `clipMaterials()` in `apps/web/src/production/follow.ts` says what there is, and `rolesFor()` in `models/models.ts` who gets what:

| Model | `mode` | What it gets |
| --- | --- | --- |
| `happy_wan`, `happy_wan_prime` | `generate` | The clip and the stills of the lines, as `video_references` and `image_references`. Never a first or a last frame beside a clip |
| `kling4_0`, `kling_4_0_flash` | `reference-to-video` | The same. With only the director's own clips it keeps its first frame |
| `seedance_2_5` | `omni_reference` | The clip, its first frame, its last one if the next shot begins there, and the stills in between as `image_references` |
| Any other that takes `video_references` | its own | The clip and the stills, without a first or a last frame |
| One that takes none, such as `veo3_1`, `veo3_1_lite` and `kling/v4/image-to-video` at fal.ai | its own | The still where the shot starts and, if it takes one, the still where it ends. The clip stays here, and Produce says so |

The still where a shot ends is the first one of the next shot of its scene, when both were drawn from the same staging, or else that of its own last line. A frame in 3D is never sent in place of a still. The prompt says when each line is, which still shows it and, in a scene with several shots, which part of `@video1` is this one. Without the clip in 3D nobody knows when a line comes, so then it only says which still shows it.

### What the critic says

After the takes are here, `produce` looks at them on this machine first, for nothing: whether the file plays to its end, is as long and has as many frames a second as it should, whether it is black, has black bars or is cut into several pictures, whether the camera stands still while it moves in the 3D clip that this take was given, and whether what a local model hears is the line. Then a model looks at frames of it beside the drawings of the shot, its frames in 3D and the people in it. For something `private` that is only the model on this machine. What was measured counts over what the model says, and is written down also when nobody could look. A take that can't be opened, or a program that takes too long over one, holds up neither the others nor the cut. A model outside sees no drawing and no frame in 3D that has somebody's photo behind it.

- After `untilMs` nothing happens in it any more. `isWrong` is a take that can't be used as it is.
- `fix: "regenerate"` means another take. `fix: "postfx"` means that the rest is good and effects on this machine can put it right. The page opens them for this take, with the note and the frames.
- `fixNote` says what there is to fix, and `frames` where: the first frame of it and the first one after it, counted like the asset's own `frames`. The first is always the smaller one, or the change gets 422 `invalid_data`, and both fit into 32 bits. Without `frames` it is all of the take.
- It is only an offer. Nothing starts by itself, and the take is never changed. Another take asks for a new quote and a yes.

### Budgets given elsewhere

`alm-api grant --credits 200 --provider higgsfield --note "The director, by chat" --expires 2026-12-31`, run on the server as ALM's user and with its settings, records an approval that the director gave somewhere else. A provider that counts in dollars takes `--usd 200` instead of `--credits`. It has `standing: true`, no `shotIds`, covers any shot or line, and shows the note as its `reason`. That and the director's own click are the only two ways an approval can exist. Recording the same note twice is refused while the first one runs. ALM must not be running, because the two would take turns on one database, and it may be about to be replaced. It has to have been started with this database once. When the database is damaged, or older than its own backup, nothing is recorded: start ALM first, so that it comes back.

## What may leave

`crates/core/src/policy.rs` has one function that every outbound step passes. The API follows every id in the job's input to everything behind it: a cut's sections, sound and scenes, a scene's beats and shots, takes and what they were made from, people and their photos, sets, notes, nested cuts, deleted files, and the file a poster or proxy came from. A beat, shot or take doesn't bring the rest of its scene. The strictest rights on a file win. A `quote` or a `generate` for a provider outside gets 422 `photo_of_person` when one of its files is a render, or the still of a scene or a line, and that is a photo of somebody or was made from one, however far back. It ends at a picture on somebody's sheet, and a photo on somebody's page doesn't count until they have an approved `front`, as with a `draw`. A line brings the character it is linked to, and everyone in the studio and the project that its speaker could name. `crates/core/src/speaker.rs` has that rule, for this check only. It splits a speaker on "and", `&`, `/`, `,` and `+`. It leaves out accents, brackets, "the", marks like V.O. and CONT'D, and what follows a dash. Two names match when every word of the shorter one is in the longer one, so "GAIL" could be Gail Weathers. A wrong match costs only a refusal, and its sentence gives the line and says to change the speaker's name. A person who is only named doesn't bring their photos. A `quote` job keeps in `people` which characters were in each shot or line when it was asked for, and its takes carry them, because the prompt was written then. It checks when a job is made, when a worker claims it, and before a paid job is sent. The people in a take, then and now, are also checked when the director approves it and when it joins an approval. Only linked people and speakers are found. A name that is just written in a prompt or an action is not. An id from another project is refused.

| Going to | Stays here |
| --- | --- |
| Our own machines, a provider with the `locality` `loopback`, private review | nothing |
| A provider, a model or an agent | Blocked people, blocked files |
| The public | all of that, plus files marked `temp` or `unknown` and any `parodyPending` person |

Nothing of the `private` workspace goes to the last two, whoever is in it and whatever its rights are.

### The private workspace

**A film, a kit or a file with `workspace: "private"` never leaves this machine.** Neither does a film that is made with such a kit. A job that would send any of it outside gets 422 `private_workspace` when it is made, fails when a worker claims it, and isn't sent when it is paid for, also when the film became private in between. An approval for it can't be given. A file is as private as anything that it was made from, however far back. The check for a public export has the same code as a problem.

Where a job goes depends on who does the work, and that is read from the registry. Whoever isn't in it is outside.

| Job | Who does it |
| --- | --- |
| `derive`, `render`, `icon`, `transcribe`, an `export` for `private`, a scratch `voice` | This machine |
| `previs`, `postfx`, `inspect` | This machine. One that names anybody outside is refused, for any film |
| `voice`, `draw`, `generate`, `quote` | The provider in the voice, the recipe or the items |
| `pitch` | The `writers` it names, or else `settings.writers` |
| `write` | Everybody in `settings.writers`, and `settings.editor` |
| `crew`, `notes`, `panel`, `produce`, `kit` | The studio's usual models, which are outside. For something private it is the director's model on this machine |
| `place`, `mockup`, `develop`, `proof` | Whoever draws for nothing. Today those are `codex` and `google`, so these are never done for anything private |

For something private, ALM goes by the settings with everybody outside left out: of `writers: ["anthropic", "ollama"]` only `ollama` stays, and does what the editor would have done too. When nobody is left, the job is refused with "This film is in your Private workspace, so it can only use a local model on this computer." A writer outside that the job names itself is refused the same way.

The claim says so in `local`, and the worker holds itself to that at the one place where each question goes out. A job of any other film gets a `local` too when everybody it may ask is on this machine. A model here that can't do something, such as use ALM's tools, says so, and nobody outside stands in. Whether one can look at pictures is only known once it is shown some. One that can't fails the job with what to do about it, and a writer goes on without the pictures.

Nobody knows where an MCP client runs, so for `/mcp` there is nothing private: its lists and `find` leave it out, and reading it gives the same sentence. The worker's REST calls can read it, because a local model needs it. In a job for something else the worker passes over private films and files.

A finished film, a poster or a set of slides carries `madeFrom`: the files, scenes, lines and characters that were in it. Every check follows them, so using a render again is judged like using what is in it. A frame or a still that an image project or a meme takes from a film carries the file and everything in its scene. So does a picture from the library that was the picture of a scene, by the time it is taken. One copied from another project carries the one it was copied from.

`POST /api/exports/check` `{ cutId, audience: "private"|"public" }` returns `{ problems: [{ code, message, kind, id }] }`. Show each `message` as it is, and link it to the entity. An empty list means the export may start. A muted track and a score that isn't active don't count. Somebody whose picture only showed how things are made isn't in the film, and nobody asks about them: the last `params.look` pictures of a take's recipe, and whatever a character's own drawing or an empty place was drawn from. Such a picture still needs its own rights, and a blocked person or file behind it still stops the export. An `unknown` render passes as its own cut's `renderAssetId`, because everything in the cut is checked, and so does a `temp` one that names what it was made from. Any other render that is a clip, a track or a score needs clear rights like any other file.

## Search

`GET /api/search?q=&project=` returns up to 50 `{ results: [{ id, kind, projectId, title, text }] }`. It looks through titles, lines, alternates, notes, file names, tags and characters. Every word has to match. Names come first, then the newest.

## Agent tools

`/mcp` speaks MCP over streamable HTTP: `2026-07-28`, and `2025-11-25`, `2025-06-18` and `2025-03-26` for clients that still use `initialize`. It keeps no session and sends no stream, so `GET` gets 405. It needs no `X-ALM` header, takes only the agents' secret (see "Requests"), and refuses any request with an `Origin`.

- Every write goes through the changes path, signed by the agent. Its name is `X-ALM-Agent`, then the client's own name.
- Reads give each item as `kind=<id> rev=<n>`. Writes take the `rev` back, and a conflict shows both texts.
- Nothing of [the private workspace](#the-private-workspace) can be read or found here.
- Agents can't approve a scene or a cut, here or through `/api/changes`. No tool approves spending, unlocks a scene, or undoes a change that the director made.

## Requests

The server makes two secrets of 256 random bits each time it starts, and they end with it. Everything under `/api` (except `/api/health`) and `/media`, and `/mcp`, needs one of them. Without one, or with one from an earlier start, the answer is 401 `unauthorized`.

| Secret | Who has it | How it is sent | What it makes them |
| --- | --- | --- | --- |
| The director's | The window of the desktop app, and a browser that came in with a ticket | The cookie `alm_session`, with `Path=/; HttpOnly; SameSite=Strict`. It names no `Domain`, so a browser sends it only to the host it came in at. It isn't `Secure`, because there is no certificate on a loopback address | The director, or an agent when `X-ALM-Agent: <name>` is there too |
| The agents' | The worker, MCP clients and scripts, from `session.json` | `Authorization: Bearer <secret>` | Always an agent. `X-ALM-Agent: <name>` says which one |

- One secret never works in the other's place, and with an `Authorization` header the cookie doesn't count. The server compares SHA-256 digests in constant time.
- **`session.json`** is in the data folder beside `studio.db`: `{ origin, pid, agent }`, where `origin` is such as `http://127.0.0.1:51234`. Only the user who runs ALM can open it. It is new at each start, is there only once the server can answer, and goes away when the server ends. Programs get its path in `ALM_SESSION_FILE`, never the secret itself in an environment or a command line. Read it again after a 401 and after a lost connection. **A 401 says that ALM has started again and nothing about a job,** so a worker goes on with its work and tries again.
- **`GET /enter?ticket=<ticket>&to=<path>`** lets a browser in. The desktop app makes such a link for *Open in Browser*, and `alm-api` prints one when it starts. A ticket is good for 30 seconds and one use, and is no secret itself. The answer is 303 to `to` with the cookie and `Cache-Control: no-store`. A ticket that is used or too old gets 401. `to` has to be a path in ALM: one that begins with `//`, or has a scheme, a backslash or a space or control character in it, gets 400. So neither secret is ever in an address or a log.
- Every write needs `X-ALM: 1`, except at `/mcp`. A browser counts every port of this machine as the same site, so a page of another program here sends the cookie along. It can't send this header.
- `/mcp` takes only the agents' secret, never the cookie, and refuses any request with an `Origin` with 403.
- **What only the director does,** such as deciding about money (`decide`, `settle`, `resume`), a monthly cap, API keys, [diagnostics](#diagnostics), choosing and installing [tools](#tools-on-this-computer), and reading or acknowledging [a recovery](#coming-back-from-a-backup), is refused with 403 for the agents' secret, whatever else the request says, and for any request with `X-ALM-Agent`.
- This keeps web pages, other users of the machine and an agent with only its own secret out. A program that runs as the director can read everything they can, and nothing here stops that one.
- **Only this machine's names get in.** `Host` has to be `127.0.0.1`, `localhost` or `[::1]`, with or without a port. Anything else gets 403, also at `/mcp` and `/api/health`, so a web page that points its own name at this machine reads nothing.
- That is the whole security model. ALM has one user, on their own machine.
- `GET /api/health` returns `{ ok, revision }`. It and the files of the web app need no secret, and have nothing of the director's in them.
- **When the server stops,** event streams end, and a claim or a question that waits gets 204 at once. Other requests have a second to finish, and a backup that isn't done is given up. A client that hears no answer sends its change again with the same id. A request that takes longer keeps the data folder locked until it is over, and one that comes after that second gets 503 `stopping`.
- Any other path serves the web app.
