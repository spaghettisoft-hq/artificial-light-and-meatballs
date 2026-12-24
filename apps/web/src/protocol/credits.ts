/** Spending is an integer count of centicredits. */
export const CREDIT = 100;

/** "42 credits", "0.5 credits", "1 credit" */
export function credits(centicredits: number): string {
  const amount = centicredits / CREDIT;
  return `${amount.toLocaleString("en-US", { maximumFractionDigits: 2 })} ${amount === 1 ? "credit" : "credits"}`;
}
