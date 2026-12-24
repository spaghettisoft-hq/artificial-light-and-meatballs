import { flushSync } from "react-dom";
import { isOnScreen } from "../film";
import type { Store } from "../store";
import { addBeat, type Caret, isBlank, mergeBeats, moveBeat, removeBeat, siblings, splitBeat } from "../story/beats";
import { isSeveralLines, parseScript } from "../story/parse";
import { insertScript } from "../story/paste";
import { type Beat, beatsOf, isLocked, type Scene, scenesOf } from "../story/read";
import { mergeScenes, moveScene, setStatus, splitScene, whyApart } from "../story/scenes";
import { completeSpeaker, speakerPatch, speakersOf } from "../story/speakers";
import { type FieldAt, fieldAt, focusCaret, goBack, goForward, goVertical, regionOf } from "./fields";
import type { ScriptUi } from "./ui-state";

type Press = { event: React.KeyboardEvent<HTMLTextAreaElement>; field: HTMLTextAreaElement; at: FieldAt; scene: Scene; beat: Beat | null };

/** The keys that make a script one page. Every surface that shows script text shares them. */
export class ScriptKeys {
  constructor(
    private readonly store: Store,
    private readonly projectId: string,
    private readonly ui: ScriptUi,
  ) {}

  /** Changes the script, shows it, and puts the caret where the hands expect it, all in one frame. */
  change(root: ParentNode, act: () => Caret | null | undefined): void {
    let caret: Caret | null | undefined;
    flushSync(() => {
      caret = act();
    });
    if (caret) focusCaret(root, caret);
  }

  readonly onKeyDown = (event: React.KeyboardEvent<HTMLTextAreaElement>): void => {
    if (event.nativeEvent.isComposing) return;
    const field = event.currentTarget;
    const at = fieldAt(field);
    const beat = at?.kind === "beat" ? (this.store.get("beat", at.id) ?? null) : null;
    const scene = this.store.get("scene", at?.kind === "scene" ? at.id : beat?.data.sceneId);
    if (!at || !scene) return;
    const press: Press = { event, field, at, scene, beat };
    if (this.move(press) || this.stepOut(press)) event.preventDefault();
    else if (isLocked(scene)) this.locked(press);
    else if (this.edit(press)) event.preventDefault();
  };

  /** A whole script, or several lines, becomes scenes and lines. A few words are just typed. */
  readonly onPaste = (event: React.ClipboardEvent<HTMLTextAreaElement>): void => {
    const text = event.clipboardData.getData("text/plain");
    const field = event.currentTarget;
    const at = fieldAt(field);
    if (!at || field.readOnly || !isSeveralLines(text) || (at.field !== "line" && at.field !== "title")) return;
    const beat = at.kind === "beat" ? this.store.get("beat", at.id) : undefined;
    const sceneId = beat?.data.sceneId ?? at.id;
    const root = regionOf(field);
    if (!root) return;
    event.preventDefault();
    if (!this.mayCut(field, at)) return;
    this.change(root, () => insertScript(this.store, this.projectId, parseScript(text), { sceneId, beatId: beat?.id ?? null, at: field.selectionStart, end: field.selectionEnd }));
  };

  private move({ event, field }: Press): boolean {
    if (event.altKey || event.metaKey || event.ctrlKey || event.shiftKey) return false;
    if (event.key === "ArrowUp") return goVertical(field, -1);
    if (event.key === "ArrowDown") return goVertical(field, 1);
    const isAt = (offset: number) => field.selectionStart === offset && field.selectionEnd === offset;
    if (event.key === "ArrowLeft" && isAt(0)) return goBack(field);
    if (event.key === "ArrowRight" && isAt(field.value.length)) return !this.ghost(field) && goForward(field);
    return false;
  }

  /** Escape goes from the words to their card, so the arrow keys walk on from there. */
  private stepOut({ event, field }: Press): boolean {
    const card = event.key === "Escape" ? field.closest<HTMLElement>("[data-card]") : null;
    card?.focus({ preventScroll: true });
    return card !== null;
  }

  /** Return unlocks. Any other typing points at the button that does. */
  private locked({ event, field, scene }: Press): void {
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    if (event.key === "Enter") {
      event.preventDefault();
      setStatus(this.store, [scene.id], "revise");
    } else if (event.key.length === 1 || event.key === "Backspace") {
      const button = regionOf(field)?.querySelector(`[data-unlock="${CSS.escape(scene.id)}"]`);
      button?.animate?.([{ transform: "scale(1)" }, { transform: "scale(1.12)" }, { transform: "scale(1)" }], { duration: 220 });
    }
  }

  private edit(press: Press): boolean {
    const { event, field, at } = press;
    const mod = event.metaKey || event.ctrlKey;
    const isCollapsed = field.selectionStart === field.selectionEnd;
    const atStart = isCollapsed && field.selectionStart === 0;
    const atEnd = isCollapsed && field.selectionEnd === field.value.length;
    if (event.key === "Enter" && mod) return this.breakScene(press);
    if (event.key === "Enter" && !event.shiftKey) return this.nextLine(press);
    if (event.key === "Enter" && at.field === "line" && press.beat && !isOnScreen(press.beat.data)) {
      // The habit from chat. An empty line is only air between two speeches here, and never a new scene.
      return isBlank(press.beat) || this.nextLine(press);
    }
    if (event.altKey && (event.key === "ArrowUp" || event.key === "ArrowDown")) return this.shift(press, event.key === "ArrowUp" ? -1 : 1);
    if (mod || event.altKey) return false;
    if (event.key === "Tab" && !event.shiftKey && at.field === "line") return this.tab(press);
    if (event.key === "ArrowRight" && atEnd && this.ghost(field)) return this.complete(press);
    // The space after "GAIL:" has done its work.
    if (event.key === " " && field.value === "" && at.field === "line") return true;
    if (event.key === "Backspace" && atStart) return this.joinUp(press);
    if (event.key === "Delete" && atEnd) return this.joinDown(press);
    if (event.key === "/" && atStart && press.beat && at.field === "line") {
      this.ui.openMenu({ kind: "beat", id: press.beat.id, anchor: field });
      return true;
    }
    return false;
  }

  /**
   * Whether the text in the field is the script's. Somebody may have changed the line while he was in
   * it, and then a cut would go through words he is not looking at. He is asked which he wants.
   */
  private mayCut(field: HTMLTextAreaElement, at: FieldAt): boolean {
    let agrees = false;
    flushSync(() => {
      agrees = this.store.agrees(at.id, at.field, field.value);
    });
    if (!agrees) field.closest(".editable")?.querySelector(".collision")?.scrollIntoView({ block: "nearest" });
    return agrees;
  }

  private run(press: Press, act: () => Caret | null | undefined): true {
    const root = regionOf(press.field);
    if (root) this.change(root, act);
    return true;
  }

  private nextLine(press: Press): boolean {
    const { store } = this;
    const { field, at, scene, beat } = press;
    const start = (id: string | null | undefined): Caret | null => (id ? { id, field: "line", at: 0 } : null);
    if (!beat) return this.run(press, () => start(isBlankFirst(store, scene) ?? addBeat(store, scene.id, 0)));
    if (at.field === "speaker") return this.run(press, () => ({ id: beat.id, field: "line", at: 0 }));
    const { beats, index } = siblings(store, beat);
    if (at.field === "action") return beat.data.line ? goForward(field) : this.run(press, () => start(addBeat(store, scene.id, index + 1)));
    if (isBlank(beat)) return !this.mayCut(field, at) || this.leaveBlank(press, beat, index === beats.length - 1);
    const isChoosing = field.selectionStart !== field.selectionEnd;
    if (!isChoosing && field.selectionStart === 0) return this.run(press, () => (addBeat(store, scene.id, index), start(beat.id)));
    if (!isChoosing && field.selectionEnd >= field.value.trimEnd().length) return this.run(press, () => start(addBeat(store, scene.id, index + 1)));
    return !this.mayCut(field, at) || this.run(press, () => splitBeat(store, beat.id, field.selectionStart, field.selectionEnd));
  }

  /** Return on an empty last line starts the next scene. On a card, it finishes. */
  private leaveBlank(press: Press, beat: Beat, isLast: boolean): boolean {
    const { store } = this;
    const { scene, field } = press;
    if (!isLast || beatsOf(store, scene).length === 1) return true;
    if (regionOf(field)?.dataset.script !== "page") {
      field.blur();
      removeBeat(store, beat.id);
      return true;
    }
    return this.run(press, () => {
      const made = splitScene(store, scene.id, beatsOf(store, scene).length - 1);
      return made && { id: made.sceneId, field: "title", at: 0 };
    });
  }

  private breakScene(press: Press): boolean {
    const { store } = this;
    const { beat, scene, field } = press;
    return this.run(press, () => {
      const { index } = beat ? siblings(store, beat) : { index: -1 };
      const made = splitScene(store, scene.id, beat && field.selectionStart === 0 && field.value ? index : index + 1);
      return made && { id: made.sceneId, field: "title", at: 0 };
    });
  }

  private shift(press: Press, by: 1 | -1): boolean {
    const { store, projectId } = this;
    const { at, scene, beat, field } = press;
    const caret = { id: at.id, field: at.field, at: field.selectionStart };
    if (beat) return this.run(press, () => (moveBeat(store, beat.id, by), caret));
    const scenes = scenesOf(store, projectId);
    const to = scenes.findIndex(({ id }) => id === scene.id) + by;
    if (to < 0 || to >= scenes.length) return true;
    return this.run(press, () => (moveScene(store, scene.id, to), caret));
  }

  private tab(press: Press): boolean {
    const { beat, field } = press;
    if (this.ghost(field)) return this.complete(press);
    if (!beat || !beat.data.line.trim()) return false;
    this.ui.openAlternates(beat.id);
    return true;
  }

  private joinUp(press: Press): boolean {
    const { store, projectId } = this;
    const { at, scene, beat, field } = press;
    if (!beat) {
      if (at.field !== "title") return this.leave(press);
      const scenes = scenesOf(store, projectId);
      const above = scenes[scenes.findIndex(({ id }) => id === scene.id) - 1];
      if (!above || regionOf(field)?.dataset.script !== "page") return true;
      if (isLocked(above)) return goBack(field);
      const why = whyApart(store, above, scene);
      if (why) {
        store.say(why);
        return true;
      }
      const first = beatsOf(store, scene)[0];
      return !this.mayCut(field, at) || this.run(press, () => (mergeScenes(store, above.id, scene.id), first ? { id: first.id, field: "line", at: 0 } : { id: above.id, field: "title", at: above.data.title.length }));
    }
    if (at.field === "speaker") return goBack(field);
    if (at.field === "action") return this.leave(press);
    // The speaker is what stands right before the caret, so it goes first.
    if (beat.data.speaker) return this.run(press, () => (store.change("Clear speaker", (tx) => tx.patch("beat", beat.id, speakerPatch({ name: "" }))), null));
    if (beat.data.action) return goBack(field);
    const { beats, index } = siblings(store, beat);
    const above = beats[index - 1];
    if (above) return !this.mayCut(field, at) || this.run(press, () => mergeBeats(store, above.id, beat.id));
    if (isBlank(beat) && !this.mayCut(field, at)) return true;
    if (isBlank(beat) && goBack(field)) this.change(document, () => (removeBeat(store, beat.id), null));
    else goBack(field);
    return true;
  }

  private joinDown(press: Press): boolean {
    const { store } = this;
    const { beat, at, field } = press;
    if (!beat || at.field !== "line") return false;
    const { beats, index } = siblings(store, beat);
    const below = beats[index + 1];
    if (!below || below.data.speaker || below.data.action) return false;
    return !this.mayCut(field, at) || this.run(press, () => mergeBeats(store, beat.id, below.id));
  }

  /** Out of an action or sound at its start. If it is empty it goes away behind the caret. */
  private leave({ at, field }: Press): boolean {
    if (!goBack(field)) goForward(field);
    this.ui.unwant(at.id, at.field);
    return true;
  }

  private ghost(field: HTMLTextAreaElement): boolean {
    const at = fieldAt(field);
    const beat = at?.field === "line" ? this.store.get("beat", at.id) : undefined;
    return Boolean(beat && !beat.data.speaker && completeSpeaker(field.value, speakersOf(this.store, this.projectId)));
  }

  private complete(press: Press): boolean {
    const { store, projectId } = this;
    const { beat, field } = press;
    const speaker = completeSpeaker(field.value, speakersOf(store, projectId));
    if (!beat || !speaker) return false;
    return !this.mayCut(field, press.at) || this.run(press, () => {
      store.change("Set speaker", (tx) => tx.patch("beat", beat.id, { ...speakerPatch(speaker), line: "" }));
      return { id: beat.id, field: "line", at: 0 };
    });
  }
}

/** The first line, when it is empty and waiting. */
function isBlankFirst(store: Store, scene: Scene): string | null {
  const [first] = beatsOf(store, scene);
  return first && isBlank(first) ? first.id : null;
}
