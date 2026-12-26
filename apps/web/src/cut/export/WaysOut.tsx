import { BareButton } from "../../ui/Button";
import type { Fix } from "./fixes";

/** The ways out of one problem, each one press. */
export function WaysOut({ fixes }: { fixes: readonly Fix[] }) {
  return fixes.map((fix) =>
    "href" in fix ? (
      <a key={fix.label} href={fix.href}>
        {fix.label}
      </a>
    ) : (
      <BareButton key={fix.label} type="button" onClick={fix.run}>
        {fix.label}
      </BareButton>
    ),
  );
}
