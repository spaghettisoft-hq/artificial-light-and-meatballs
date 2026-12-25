import { useStore } from "../store";
import { isLocked, type Scene } from "../story/read";
import { STATUS_NAMES } from "../story/scene-actions";
import { setStatus } from "../story/scenes";
import { Button, StatusWord } from "../ui";
import { BareButton } from "../ui/Button";
import { useScript } from "./ui-state";

/** A scene's status. Press it to change it. `quiet` leaves out Open, which says nothing on a page of words. */
export function StatusButton({ scene, quiet = false }: { scene: Scene; quiet?: boolean }) {
  const store = useStore();
  const { ui } = useScript();
  const { id, data } = scene;
  return (
    <span className="scene-status">
      {isLocked(scene) && (
        <Button className="unlock" data-unlock={id} onClick={() => setStatus(store, [id], "revise")}>
          Change it
        </Button>
      )}
      <BareButton
        type="button"
        className="status-button"
        aria-label={`Status: ${STATUS_NAMES[data.status]}`}
        aria-haspopup="menu"
        data-quiet={quiet && data.status === "open" ? "" : undefined}
        onClick={(event) => ui.openMenu({ kind: "status", id, anchor: event.currentTarget })}
      >
        <StatusWord status={STATUS_NAMES[data.status]} />
      </BareButton>
    </span>
  );
}
