import type { DataOf } from "../protocol";
import { money } from "../protocol/credits";
import { type Unit, unitOf } from "../protocol/providers";
import type { Store } from "../store";

type Approval = DataOf<"approval">;

/**
 * "62.5 of 200 approved credits spent", or nothing when no approval is open. It isn't by month, because an
 * approval has no dates for what was spent from it. What is in dollars has a sentence of its own.
 */
export function spendingLine(store: Store, now = new Date()): string {
  const isOpen = ({ status, expiresAt }: Approval) => (status === "approved" || status === "spent") && Date.parse(expiresAt) > now.getTime();
  // One that ran out still holds the credits of a job that nobody has settled.
  const approvals = store.list("approval").flatMap(({ data }) => (isOpen(data) || data.reservedCenticredits > 0 ? [data] : []));
  const units = [...new Set(approvals.map(({ provider }) => unitOf(provider)))];
  return units.map((unit) => lineIn(unit, approvals.filter(({ provider }) => unitOf(provider) === unit))).join(". ");
}

function lineIn(unit: Unit, approvals: readonly Approval[]): string {
  const sum = (field: "spentCenticredits" | "capCenticredits" | "reservedCenticredits") => approvals.reduce((total, data) => total + data[field], 0);
  const number = (centicredits: number) => (centicredits / 100).toLocaleString("en-US", { maximumFractionDigits: 2 });
  const [spentNow, cap, held] = [sum("spentCenticredits"), sum("capCenticredits"), sum("reservedCenticredits")];
  const spent = unit === "credits" ? `${number(spentNow)} of ${number(cap)} approved credits spent` : `${money(unit, spentNow)} of ${money(unit, cap)} approved spent`;
  return held > 0 ? `${spent}, ${money(unit, held)} set aside` : spent;
}
