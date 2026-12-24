import { useEffect, useState } from "react";
import { useSelect, useStore } from "../store";
import { Button } from "../ui";
import { openNewPage } from "./new-release";

const NOTICE_MS = 4200;
/** A short drop is not worth a word. */
const PATIENCE_MS = 4000;
/** Long enough for an edit to reach the studio, which makes a full device no matter. */
const UNSAFE_PATIENCE_MS = 1500;

/** The one quiet line at the bottom. It is empty unless something matters. */
export function StatusLine() {
  const store = useStore();
  const { status, waiting, notice, durable, synced, isHoldingBack } = useSelect((store) => ({
    status: store.status,
    waiting: store.waitingCount,
    notice: store.notice,
    durable: store.durable,
    synced: store.cursor !== null,
    isHoldingBack: store.isHoldingBack,
  }));
  const [shownNotice, setShownNotice] = useState<string | null>(null);
  // A device that never reached the studio has nothing to keep working on. The page says that itself.
  const away = useAfter(status === "offline" && (synced || waiting > 0), PATIENCE_MS);

  useEffect(() => {
    if (!notice) return undefined;
    setShownNotice(notice.text);
    const timer = window.setTimeout(() => setShownNotice(null), NOTICE_MS);
    return () => window.clearTimeout(timer);
  }, [notice]);

  const unsafe = useAfter(!durable && waiting > 0, UNSAFE_PATIENCE_MS);
  const isStuck = useAfter(isHoldingBack, PATIENCE_MS);
  // His words being in danger outranks everything else.
  const text = unsafe ? unsafeText(waiting) : (shownNotice ?? (away ? offlineText(waiting) : isStuck ? WAITS : null));
  return (
    <div className="status-line" role="status" data-shown={text ? "" : undefined}>
      {text && (
        <span key={text}>
          {text}
          {text === WAITS && <Button onClick={() => void openNewPage(store)}>Open it</Button>}
        </span>
      )}
    </div>
  );
}

const WAITS = "ALM has a new version. What you just did is on this device and goes out with it.";

/** True once something has been true for a while. */
function useAfter(now: boolean, wait: number): boolean {
  const [long, setLong] = useState(false);
  useEffect(() => {
    if (!now) {
      setLong(false);
      return undefined;
    }
    const timer = window.setTimeout(() => setLong(true), wait);
    return () => window.clearTimeout(timer);
  }, [now, wait]);
  return now && long;
}

function unsafeText(waiting: number): string {
  const edits = waiting === 1 ? "One edit is" : `${waiting} edits are`;
  return `This device has no room left. ${edits} only in this window, so keep it open until the studio has them.`;
}

function offlineText(waiting: number): string {
  if (waiting === 0) return "Offline. Keep working. Everything here is on this device.";
  return `Offline. ${waiting === 1 ? "One edit is" : `${waiting} edits are`} safe here and will send when the studio is back.`;
}
