import { useEffect, useMemo } from "react";
import { buildFilm, type BuildOptions, type Entity, type Film, filmFromCut, type Mix, withGap, withLength } from "../../film";
import { type Store, useStore } from "../../store";
import { FilmPlayer } from "../player";
import type { GapChange, LengthChange } from "../trim";
import { StageSlot } from "./stage-slot";
import { Viewing } from "./viewing";

/** Rooms swap their stage and strip in one render. Longer than that and nobody wants the player. */
const LINGER_MS = 3000;

/**
 * One project's film, kept up to date with the store, and the one player that shows it.
 * The stage, the strip and any room share it, so they can never disagree about the frame.
 */
export class ProjectFilm {
  readonly player = new FilmPlayer();
  readonly slot = new StageSlot();
  readonly viewing: Viewing;
  private inputs: readonly unknown[] = [];
  /** A change of timing being dragged. It is on screen but not saved. */
  private draft: ((entities: Entity[]) => Entity[]) | undefined;
  /** The cut being watched. Without one, it is the live film. */
  private cutId: string | undefined;
  /** Another version for a moment, such as a scene before a note was done. */
  private standIn: Film | undefined;
  /** Something else decides what plays, such as two cuts side by side. */
  private lent = false;
  private readonly stop: () => void;

  constructor(
    readonly store: Store,
    readonly projectId: string,
  ) {
    this.viewing = new Viewing(this.player, projectId);
    this.stop = store.subscribe(() => this.update());
    this.update();
  }

  /** Moves a pause. Rebuilds at once, and saves only when the hand lets go. */
  readonly setGap = ({ beatId, gapFrames, done }: GapChange): void => {
    this.retime(beatId, done, (entities) => withGap(entities, beatId, gapFrames), () => {
      this.store.change("Change a pause", (tx) => tx.patch("beat", beatId, { gapFrames }));
    });
  };

  /** Gives a line a set length, the same way. */
  readonly setLength = ({ beatId, frames, done }: LengthChange): void => {
    this.retime(beatId, done, (entities) => withLength(entities, beatId, frames), () => {
      const advance = { type: "frames" as const, frames };
      this.store.change("Change a line's length", (tx) => tx.patch("beat", beatId, { advance }));
    });
  };

  private retime(
    beatId: string,
    done: boolean,
    preview: (entities: Entity[]) => Entity[],
    save: () => void,
  ): void {
    const beat = this.store.get("beat", beatId);
    if (!beat || this.standIn) return;
    if (this.store.get("scene", beat.data.sceneId)?.data.status === "approved") {
      if (done) this.store.say("This scene is approved. Set it to Revise to change its timing.");
      return;
    }
    this.draft = done ? undefined : preview;
    if (done) save();
    this.update(true);
  }

  /** Watches a cut, or the live film. The playhead stays on the same moment. */
  show(cutId: string | undefined): void {
    if (cutId === this.cutId) return;
    this.cutId = cutId;
    this.update(true);
  }

  /** Plays another version in place of the film. Call it with nothing to go back. */
  readonly playInstead = (film?: Film): void => {
    if (film === this.standIn) return;
    this.standIn = film;
    this.update(true);
  };

  /** Leaves the player to somebody else until the function it returns is called. */
  readonly lend = (): (() => void) => {
    this.lent = true;
    return () => {
      this.lent = false;
      this.update(true);
    };
  };

  /** The live film, or a cut. Undefined when there is no such cut. */
  filmFor(cutId: string | undefined, entities = this.entities()): Film | undefined {
    const { store, projectId } = this;
    if (!cutId) return filmOf(entities, store, store.get("project", projectId)?.data.mainCutId, store.list("scene", projectId).length > 0);
    const cut = store.get("cut", cutId);
    return cut && filmFromCut(cut, entities);
  }

  /** The live film with other takes in it, by shot. Null shows a shot as it was before it had any. */
  filmWith(takes: Readonly<Record<string, string | null>>): Film {
    return filmOf(this.entities(), this.store, this.store.get("project", this.projectId)?.data.mainCutId, true, takes);
  }

  /** Everything the film is made from. */
  entities(): Entity[] {
    const { store, projectId } = this;
    const project = store.get("project", projectId);
    return project ? [project, ...this.parts().flat()] : [];
  }

  dispose(): void {
    this.stop();
    this.player.dispose();
  }

  private parts() {
    const { store, projectId } = this;
    return [
      store.list("scene", projectId),
      store.list("beat", projectId),
      store.list("shot", projectId),
      store.list("take", projectId),
      store.list("cut", projectId),
      store.list("asset"),
      store.list("character"),
      store.list("job", projectId),
      store.list("brand"),
      store.list("campaign"),
    ] as const;
  }

  private update(force = false): void {
    const project = this.store.get("project", this.projectId);
    if (!project) return;
    // The store hands back the same lists until something in them changes.
    const inputs = [project, ...this.parts()];
    if (!force && inputs.every((input, index) => input === this.inputs[index])) return;
    this.inputs = inputs;
    if (this.lent) return;
    const all = this.entities();
    const entities = this.draft?.(all) ?? all;
    const film = this.standIn ?? this.filmFor(this.cutId, entities) ?? this.filmFor(undefined, entities);
    if (film) this.player.setFilm(film, { keepFrame: true });
  }
}

/** The live film, with the main cut's scores under it. A project that is only a cut plays the cut. */
function filmOf(entities: Entity[], store: Store, cutId: string | undefined, written: boolean, takes: BuildOptions["takes"] = {}): Film {
  const cut = store.get("cut", cutId);
  if (cut && !written) return filmFromCut(cut, entities);
  if (!cut?.data.mix.scores.length) return buildFilm(entities, { takes });
  const mix: Mix = { ...cut.data.mix, tracks: [] };
  return buildFilm(entities, { mix, takes });
}

const open = new Map<string, { film: ProjectFilm; users: number; timer: number }>();

/** The film for a project, made on first use and shared by everything on screen. */
export function useProjectFilm(projectId: string): ProjectFilm {
  const store = useStore();
  const film = useMemo(() => openFilm(store, projectId), [store, projectId]);
  useEffect(() => {
    const entry = open.get(projectId);
    if (!entry) return undefined;
    entry.users += 1;
    window.clearTimeout(entry.timer);
    return () => {
      entry.users -= 1;
      if (entry.users > 0) return;
      // Silence at once. Only the pictures linger, in case the stage comes straight back.
      entry.film.player.pause();
      entry.timer = window.setTimeout(() => close(projectId), LINGER_MS);
    };
  }, [projectId, film]);
  return film;
}

/** Plays a film, or one cut of it, from its first frame, also when its stage isn't on screen yet. */
export function playFilm(store: Store, projectId: string, cutId?: string): void {
  const film = openFilm(store, projectId);
  const { player } = film;
  film.show(cutId);
  player.seek(0);
  player.play();
}

function openFilm(store: Store, projectId: string): ProjectFilm {
  const known = open.get(projectId);
  if (known?.film.store === store) return known.film;
  // It lingers from a store that is closed, and would never hear of a change. Only tests open a second one.
  if (known) close(projectId);
  const film = new ProjectFilm(store, projectId);
  // Closes by itself if whatever asked never appears.
  open.set(projectId, { film, users: 0, timer: window.setTimeout(() => close(projectId), LINGER_MS) });
  return film;
}

function close(projectId: string): void {
  const entry = open.get(projectId);
  window.clearTimeout(entry?.timer);
  entry?.film.dispose();
  open.delete(projectId);
}
