// Test USDC (Elysium) has 6 decimals, like real USDC.
export const USDC_DECIMALS = 6;

// Elysium transactions (0x… hashes) go through /tx/<hash>, which looks up
// which network the transaction was on and opens that network's explorer.

// Rooms settled before the move to Elysium (December 2026) have Solana devnet
// receipts; they still open on Solana's explorer.
export function explorerTxUrl(signature: string): string {
  if (/^0x[0-9a-fA-F]{64}$/.test(signature)) return `/tx/${signature}`;
  return `https://explorer.solana.com/tx/${signature}?cluster=devnet`;
}

/** The network a receipt is on, for labels ("Verify your stake on Elysium"). Solana signatures are base58, which has no "0x". */
export function txNetwork(signature: string): "Elysium" | "Solana" {
  return /^0x[0-9a-fA-F]{64}$/.test(signature) ? "Elysium" : "Solana";
}
