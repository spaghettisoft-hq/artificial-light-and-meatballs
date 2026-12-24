import { useState } from "react";
import { useSelect, useStore } from "../store";
import { Button } from "../ui";

const when = (at: string): string => new Date(at).toLocaleDateString("en", { weekday: "long", month: "long", day: "numeric", hour: "numeric", minute: "2-digit" });

/**
 * ALM came back from a backup. It stays until he says that he has seen it, because until then nobody can approve
 * spending, and only he can look up what was bought.
 */
export function RecoveryNotice() {
  const store = useStore();
  const recovery = useSelect((each) => each.recovery);
  const [problem, setProblem] = useState<string | null>(null);
  if (!recovery) return null;
  const { salvaged, backupAt, quarantine } = recovery;
  const later = salvaged === 0 ? "None of the changes after that could be read" : `${salvaged === 1 ? "One later change" : `${salvaged.toLocaleString("en")} later changes`} could still be read and ${salvaged === 1 ? "is" : "are"} there too`;
  const acknowledge = () => {
    setProblem(null);
    store.acknowledgeRecovery().catch(() => setProblem("The studio didn’t answer. Try it again in a moment."));
  };
  return (
    <aside className="recovery-notice" role="alertdialog" aria-labelledby="recovery-title">
      <h2 id="recovery-title">ALM came back from a backup</h2>
      <p>{`Its database was damaged. The backup is from ${when(backupAt)}. ${later}.`}</p>
      <p>What this device had is on its way back, and ALM asks you about anything it can’t take. If a file is missing, add it again.</p>
      <p>
        <strong>Spending is stopped.</strong> ALM may not know of everything that was bought since. Look at your provider’s own history, and settle what Production shows as unclear.
      </p>
      <p>
        The damaged file is kept in <span className="data">{quarantine}</span>
      </p>
      {problem && <p role="alert">{problem}</p>}
      <Button look="primary" onClick={acknowledge}>
        I’ve seen this. Allow spending again
      </Button>
    </aside>
  );
}
