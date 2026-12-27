// What a tip costs. The database (start_tip) works out the same fee and refuses
// any other; the contract refuses more than 5%. Safe in the browser.

export const TIP_FEE_PERCENT = 2;
export const TIP_MIN_CENTS = 100;
export const TIP_MAX_CENTS = 10_000;
export const TIP_DAILY_CENTS = 20_000;
export const TIP_NOTE_MAX = 80;

/** Paid by the sender on top, so the other person gets exactly the amount. Rounded down. */
export const tipFeeCents = (amountCents: number): number => Math.floor((amountCents * TIP_FEE_PERCENT) / 100);
export const tipTotalCents = (amountCents: number): number => amountCents + tipFeeCents(amountCents);

/** Why this amount can't be sent, or null. `balanceCents` null: not known yet. */
export function tipAmountProblem(amountCents: number, balanceCents: number | null): string | null {
  if (!Number.isInteger(amountCents) || amountCents < TIP_MIN_CENTS) return `The smallest tip is $${TIP_MIN_CENTS / 100}.`;
  if (amountCents > TIP_MAX_CENTS) return `The most you can tip at once is $${TIP_MAX_CENTS / 100}.`;
  if (balanceCents !== null && tipTotalCents(amountCents) > balanceCents) return "That's more than your balance.";
  return null;
}

/** "$5", "$5.50". */
export const tipMoney = (cents: number): string => `$${(cents / 100).toFixed(cents % 100 === 0 ? 0 : 2)}`;
