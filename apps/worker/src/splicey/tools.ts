/** What a tool gives back, in MCP's own shape. */
export type Result = { content: ({ type: "text"; text: string } | { type: "image"; mimeType: string; data: string })[]; isError?: boolean };

const words = (description: string) => ({ type: "string", description });
const list = (description: string) => ({ type: "array", items: { type: "string" }, description });
const shape = (properties: object, required: readonly string[] = []) => ({ type: "object", properties, required, additionalProperties: false });
const KINDS = ["project", "character", "set", "scene", "beat", "shot", "take", "cut", "asset", "brand", "campaign", "note", "job", "pitch", "approval"];

/** What Splicey has to work with, in the words he reads. There is none for a single case. */
export const TOOLS = [
  {
    name: "find",
    description: "Finds things in the studio by words, kind or film. Gives each with its name, a title and a line about it. Without words it lists everything of a kind. A line of a script is a `beat`, a place is a `set`, a film is a `project`, and a workspace's kit is a `brand`.",
    inputSchema: shape({ words: words("Every word has to match."), kind: { type: "string", enum: KINDS }, projectId: words("Only in this film.") }),
  },
  {
    name: "read",
    description: "Everything about these things, by name. A film comes with its scenes and what waits for the director there, a scene with its lines, shots and takes, a person with their whole sheet and the films they are in.",
    inputSchema: shape({ ids: list("Up to 20 names, such as `scene5` or `person2`.") }, ["ids"]),
  },
  {
    name: "look",
    description: "Shows you pictures: a picture, a take, what a scene or a shot shows now, somebody's front, a place. Up to 6 at once.",
    inputSchema: shape({ ids: list("Names.") }, ["ids"]),
  },
  {
    name: "change",
    description: "Changes words and facts, all of it as one step. An op creates, patches or deletes one thing. A patch has only the fields that change, and null clears one. The fields: beat {speaker, characterId, line, action, gapFrames, pace}, scene {title, action, sound, setId}, shot {camera, characterIds, leftOutIds, setId, prompt}, set {name, description, seating}, project {title, idea, look, targetFrames}, note {body, target}. Deleting a line takes it out of the film. It changes no picture, and it can't approve anything. The answer says how long the scene and the film are afterwards.",
    inputSchema: shape({
      label: words("In a few words what this did, such as “Cut the second joke”."),
      ops: { type: "array", items: shape({ op: { type: "string", enum: ["create", "patch", "delete"] }, id: words("Its name. Leave it out for a new one."), kind: { type: "string", enum: KINDS, description: "Only for a new one." }, projectId: words("Only for a new one, when it isn't for the film on the screen. Films, people and places belong to the whole studio."), patch: { type: "object" }, data: { type: "object" } }, ["op"]) },
    }, ["label", "ops"]),
  },
  {
    name: "start_job",
    description: `Has something made that is free. It goes on by itself, and the director sees it arrive. Types and their input:
- face_or_side {characterId, place, feeling?, over?, notes}: draws one place of somebody's sheet again, to choose from. \`place\` is front, threeQuarter, side, back, face, hands or pose. A face has a feeling: neutral, happy, sad, angry, surprised or afraid. \`over\` is the picture it starts from, and without it a new one is drawn. \`notes\` are 1 to 3 sentences, and each is one drawing. Three that say the same come back as three of the same, so let each solve what the director said in its own way, far enough apart to see at a glance, and still plainly that feeling. The artist doesn't know what the director said and sees only \`over\` and that one note, so each says all of it: what is different and what stays. It never sees a photo the director brings. That is for sketches.
- sheet {characterId}: makes every place of somebody's sheet that is still empty, from their front.
- sketches {characterId, note?, pictures?}: three new versions of somebody from the front, very different from each other. \`pictures\` are photos that show who it is. The artist sees them, and takes the face, the hair and the build from them, and the clothes stay the ones they have. \`note\` counts more than all of that, so it is only for what the director asked for in their own words, such as "older" or "in that suit". Never describe the photo in it, and leave it out when they only said who it is. Whoever the director said yes to stays as they are until they pick a new one.
- draw {shotIds, change?}: draws the storyboard pictures of these shots or scenes again, from what the scenes say now. With \`change\` it keeps the picture that is there and makes that one thing different.
- place {setId}: draws a place with nobody in it.
- drafts {projectId}: three writers write the film anew.
- panel {cutId}: five viewers look at a cut and leave notes.
- render {projectId, cutId?}: makes a file of the film.
- price {shotIds}: asks what real clips of these shots would cost. Nothing is bought.`,
    inputSchema: shape({ type: { type: "string", enum: ["face_or_side", "sheet", "sketches", "draw", "place", "drafts", "panel", "render", "price"] }, input: { type: "object" } }, ["type", "input"]),
  },
  {
    name: "press",
    description: "Presses something on the director's screen as if they did it themselves, by its name in the list of their screen. That is how they approve, spend and decide, so press such a button only when their own words now were a clear yes to it. What costs needs its price in `price`, and is refused when they haven't been told that price before. `text` is typed into a field. `pictures` are dropped on a thing that takes them.",
    inputSchema: shape({ name: words("Its name in square brackets."), price: { type: "number", description: "For a button that costs: the number in its price, in credits or in dollars as the screen has it." }, text: words("Words to type there."), pictures: list("Names of pictures to drop there.") }, ["name"]),
  },
  {
    name: "snapshot",
    description: "Lists the page's own controls that can be used now, with what each is set to: buttons, sliders, choices, fields, menus and sheets. Each has a ref such as c12 for `act`. The list of their screen says what things mean, and this one what can be set. While a sheet is open it has only what is on the sheet.",
    inputSchema: shape({}),
  },
  {
    name: "act",
    description: "Uses one control from `snapshot`: moves a slider, picks a choice, opens or closes something, or presses a button that is safe. It is for what is free and can be undone, and the director takes it back with Undo. It never spends: whatever costs, can't be undone or is marked as only the director's is refused, even after a yes. For what costs, show a CostQuote card or say the price, ask the director, and then use `press` with the price. It changes nothing while the director is typing.",
    inputSchema: shape({
      ref: words("From `snapshot`, such as c12."),
      action: { type: "string", enum: ["press", "setValue", "setOpen"], description: "One that the control has." },
      value: { type: ["string", "number", "boolean"], description: "For setValue the new value, for setOpen true or false. For press only on a menu or a sheet: the words on the button." },
    }, ["ref", "action"]),
  },
  {
    name: "go_to",
    description: "Opens another page on the director's screen, and tells you what is on it then. Pages: / (home), /cast (everybody), /cast/<person>, /library, /queue, /products/<kit>, and for a film /p/<film>/script, /p/<film>/rough-cut (every scene as a drawing, with ?scene=<scene>&open=scene for one), /p/<film>/produce, /p/<film>/edit (with ?view=review for the notes and the critics) and /p/<film>/publish. A talk has /rehearse and /export after the rough cut.",
    inputSchema: shape({ page: words("The path.") }, ["page"]),
  },
  {
    name: "undo",
    description: "Takes back your last change, or the one before when you call it again. What you pressed for the director they take back themselves.",
    inputSchema: shape({}),
  },
] as const;

export type Tool = (typeof TOOLS)[number]["name"];
export const isTool = (name: string): name is Tool => TOOLS.some((one) => one.name === name);
