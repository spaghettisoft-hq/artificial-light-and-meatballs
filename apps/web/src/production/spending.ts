import { credits, type DataOf } from "../protocol";
import type { Store } from "../store";

/**
 * "62.5 of 200 approved credits spent", or nothing when no approval is open. It isn't by month, because an
 * approval has no dates for what was spent from it.
 */
export function spendingLine(store: Store, now = new Date()): string {
  const isOpen = ({ status, expiresAt }: DataOf<"approval">) => (status === "approved" || status === "spent") && Date.parse(expiresAt) > now.getTime();
  // One that ran out still holds the credits of a job that nobody has settled.
  const approvals = store.list("approval").filter(({ data }) => isOpen(data) || data.reservedCenticredits > 0);
  if (approvals.length === 0) return "";
  const sum = (field: "spentCenticredits" | "capCenticredits" | "reservedCenticredits") => approvals.reduce((total, { data }) => total + data[field], 0);
  const amount = (centicredits: number) => (centicredits / 100).toLocaleString("en-US", { maximumFractionDigits: 2 });
  const spent = `${amount(sum("spentCenticredits"))} of ${amount(sum("capCenticredits"))} approved credits spent`;
  const held = sum("reservedCenticredits");
  return held > 0 ? `${spent}, ${credits(held)} set aside` : spent;
}
