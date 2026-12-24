// Where a withdrawal to another network may go. Shared by the screen (to say
// what's wrong before anything is sent) and the server (which decides).

import { isAddress } from "viem";
import type { RelayNetwork } from "./networks.ts";

const ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
/** Addresses nobody holds the key to. */
const DEAD_ENDS = ["0x0000000000000000000000000000000000000000", "0x000000000000000000000000000000000000dead", "11111111111111111111111111111111"];

/** Whether it reads as 32 bytes, which is what every Solana address is. */
function isSolanaKey(text: string): boolean {
  if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(text)) return false;
  let n = BigInt(0);
  for (const c of text) n = n * BigInt(58) + BigInt(ALPHABET.indexOf(c));
  const leading = /^1*/.exec(text)![0].length;
  return leading + Math.ceil(n.toString(16).length / 2) === 32;
}

/** Why money can't go to `to` on this network, or null. */
export function destinationError(network: RelayNetwork, to: string, wallet: string): string | null {
  const wrong = `That isn’t ${/^[AEOX]/.test(network.name) ? "an" : "a"} ${network.name} address.`;
  // A mixed-case 0x address carries its own typo check, so it's used.
  if (network.route === "solana" ? !isSolanaKey(to) : !isAddress(to)) return wrong;
  const is = (a: string) => to.toLowerCase() === a.toLowerCase();
  if (DEAD_ENDS.some(is)) return wrong;
  if (is(network.usdc)) return "That’s the USDC token, not a wallet.";
  if (is(wallet)) return "That’s your Rivaly wallet. It only works on Elysium.";
  return null;
}
