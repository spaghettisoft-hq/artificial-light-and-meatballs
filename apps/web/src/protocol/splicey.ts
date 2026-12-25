// What the page, the server and the worker say to each other for Splicey. See "Splicey" in docs/protocol.md, and change both together.
import * as z from "zod/mini";

const text = z.string();
const maybe = z.optional;
/** Across, down, width and height in the window, in CSS pixels. */
const screenBox = z.tuple([z.number(), z.number(), z.number(), z.number()]);
/** Seconds from the start of the film on screen. */
const span = z.object({ from: z.number(), to: z.number() });

/** What a price is in. */
const priceUnit = z.enum(["credits", "usd"]);
export type PriceUnit = z.infer<typeof priceUnit>;

/** One thing the director can see that means something. It comes from the page's own marks and never from reading its text. */
export const thing = z.object({
  /** Its name on this screen, such as `approve-all` or `face-surprised`. No two things have the same. */
  name: text,
  /** What it is, in a word or two: `line`, `scene`, `picture`, `field`, `button`, `person`, `timeline`. */
  is: text,
  /** What in the studio it stands for. */
  id: maybe(text),
  /** Its `rev` on this page. Only with an `id`. */
  rev: maybe(z.number()),
  /** The picture it shows. */
  assetId: maybe(text),
  /** What the director reads there. */
  label: maybe(text),
  /** How it stands, in the words of the page: "new, waits for a yes", "approved", "chosen". */
  state: maybe(text),
  /** Where it is in the film. */
  time: maybe(span),
  box: screenBox,
  /** What pressing it does, in one sentence. Without this it can't be pressed. */
  press: maybe(text),
  /** What a press costs, in hundredths of its `unit` like every price here. `money()` says it the way the director reads it. */
  centicredits: maybe(z.number()),
  /** Credits when it isn't there. Five of one are never five of the other. */
  unit: maybe(priceUnit),
  /** What it does can't be undone. Only the director's own finger presses it. */
  isFinal: maybe(z.boolean()),
  /** It takes words, or pictures that are dropped on it. */
  takes: maybe(z.enum(["text", "pictures"])),
});
export type Thing = z.infer<typeof thing>;

/** What is on the director's screen. What is outside the window isn't in it. */
export const screenMap = z.object({
  /** The path with its search, such as `/cast/{id}`. */
  page: text,
  /** What this page is, in one sentence. */
  title: text,
  projectId: maybe(text),
  size: z.tuple([z.number(), z.number()]),
  /** Where the caret or the keyboard is, by name. */
  focus: maybe(text),
  /** Where the film stands, in seconds. */
  at: maybe(z.number()),
  /** In the order he reads them. At most 200. */
  things: z.array(thing),
});
export type ScreenMap = z.infer<typeof screenMap>;

/** What one of his marks lies on. The page works that out from the boxes. A mark can lie on several things, and the first is what he most likely means. */
export const marked = z.object({
  mark: z.number(),
  shape: z.enum(["circle", "arrow", "scribble"]),
  on: z.array(z.object({
    name: text,
    /** How much of it, when that isn't all: "the right half". */
    part: maybe(text),
    /** On the timeline: which seconds. */
    time: maybe(span),
  })),
});
export type Marked = z.infer<typeof marked>;

/** The `context` of a `crew` job with `ask: "splicey"`. */
export const spliceyContext = z.object({
  ask: z.literal("splicey"),
  /** `open` when the key goes down, so he is awake by the time the director has said it. `say` is one turn. */
  step: z.enum(["open", "say"]),
  /** This page, by an id it made when it loaded. Only this one is asked to do something. */
  page: text,
  map: maybe(screenMap),
  marks: maybe(z.array(marked)),
  /** What he pasted or dropped, stored already. At most three. */
  pictures: maybe(z.array(text)),
});
export type SpliceyContext = z.infer<typeof spliceyContext>;

/** Something he can press instead of saying it. It comes back as what the director says next. */
export const offer = z.object({ label: text, assetId: maybe(text) });
export type Offer = z.infer<typeof offer>;

/** What he talks about, which the page lights up: a name from the map, or the id of something that may not be on it. */
export const about = z.union([z.object({ name: text }), z.object({ id: text })]);
export type About = z.infer<typeof about>;

/** The `said` event: all of his answer so far. The next one stands for it. */
export const spliceySaid = z.object({
  jobId: text,
  reply: text,
  /** What he is at while he says nothing, such as "Looking at the picture". */
  doing: maybe(text),
});
export type SpliceySaid = z.infer<typeof spliceySaid>;

/** The job's `result`. */
export const spliceyAnswer = z.object({
  reply: text,
  /** At most three. */
  offers: z.array(offer),
  about: z.array(about),
  /** What he changed himself in this turn, the oldest first. With none, and none by the page, there is nothing to undo. */
  changeIds: z.array(text),
  /** The director said something else before he was done. What he did until then stays. */
  isCutShort: maybe(z.boolean()),
});
export type SpliceyAnswer = z.infer<typeof spliceyAnswer>;

const uiValue = z.union([z.string(), z.number(), z.boolean()]);

/** One of the page's own controls that can be used now, as the UI SDK has it. What is behind an open sheet, or hidden, isn't one. */
export const uiControl = z.object({
  /** What `act` takes. It stays the same for as long as the control is on the page. */
  ref: text,
  /** `button`, `slider`, `segmented-control`, `textarea`, `input`, `dialog`, `popover`, `menu`. */
  is: text,
  label: maybe(text),
  /** Other words around it, when it takes them to tell it from another one. */
  around: maybe(text),
  value: maybe(uiValue),
  min: maybe(z.number()),
  max: maybe(z.number()),
  step: maybe(z.number()),
  /** What it can be set to. */
  items: maybe(z.array(z.object({ value: text, label: text }))),
  /** What an open surface says, and the buttons on it. */
  text: maybe(text),
  buttons: maybe(z.array(text)),
  isOff: maybe(z.boolean()),
  /** What it does, when it costs something or can't be undone. `act` never touches it. */
  onlyDirector: maybe(text),
  /** What `act` can do with it. */
  actions: z.array(z.enum(["press", "setValue", "setOpen"])),
});
export type UiControl = z.infer<typeof uiControl>;

/** What only the director's page can do, as the director. */
export const ask = z.discriminatedUnion("do", [
  z.object({
    do: z.literal("press"),
    name: text,
    /** What the director was told it costs. Without it nothing that costs is pressed. */
    centicredits: maybe(z.number()),
    unit: maybe(priceUnit),
    /** Words for a thing that takes text. */
    text: maybe(text),
    /** Pictures to drop on a thing that takes them. */
    pictures: maybe(z.array(text)),
  }),
  z.object({ do: z.literal("goTo"), page: text }),
  /** What real clips of these shots would cost. It buys nothing. */
  z.object({ do: z.literal("price"), shotIds: z.array(text) }),
  /** New versions of somebody the director said yes to before. */
  z.object({ do: z.literal("again"), characterId: text, change: maybe(text), pictures: maybe(z.array(text)) }),
  /** The controls that can be used now. It changes nothing. */
  z.object({ do: z.literal("snapshot") }),
  /** Uses one control. Never one that costs or that can't be undone, whatever the director said. Those go through `press`. */
  z.object({
    do: z.literal("act"),
    /** From a `snapshot`. */
    ref: text,
    action: z.enum(["press", "setValue", "setOpen"]),
    /** The new value, whether it is open, or the words of the button to press on a surface. */
    value: maybe(uiValue),
  }),
]);
export type Ask = z.infer<typeof ask>;

/** The `ask` event. Only the page with this id acts, and only once it has taken it. */
export const askEvent = z.object({ id: text, jobId: text, page: text, ask });
export type AskEvent = z.infer<typeof askEvent>;

/** How it went, in a plain sentence that Splicey reads. */
export const askAnswer = z.object({
  isDone: z.boolean(),
  says: text,
  /** The price: the one he asked for, or the right one when he had it wrong. */
  centicredits: maybe(z.number()),
  unit: maybe(priceUnit),
  /** The screen afterwards, when it isn't the same any more. */
  map: maybe(screenMap),
  /** For a `snapshot`, which has no `map`: the controls, in the order of the page. At most 100, and at most 40 KB. */
  controls: maybe(z.array(uiControl)),
  /** The page has more of them than fit. */
  hasMore: maybe(z.boolean()),
});
export type AskAnswer = z.infer<typeof askAnswer>;
