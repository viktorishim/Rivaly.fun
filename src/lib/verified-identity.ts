// What a verified Dynamic token proves a person owns: an email they confirmed
// with a code, their Google account's email, or an outside wallet they signed
// with. The token's top-level `email` isn't proof on its own (it can be typed
// into a form), and an embedded wallet proves nothing here. Used to give
// someone their existing account back, so anything unclear is left out. Pure,
// so it's unit-tested.

import type { TokenCredential } from "./wallet/evm-credential.ts";

export interface IdentityCredential extends TokenCredential {
  email?: string;
  oauth_provider?: string;
  oauth_emails?: string[];
}

export interface VerifiedIdentity {
  /** Lower case, the confirmed email first. */
  emails: string[];
  wallets: string[];
}

const clean = (e: unknown) => (typeof e === "string" && e.includes("@") ? [e.trim().toLowerCase()] : []);

export function verifiedIdentity(credentials: readonly IdentityCredential[]): VerifiedIdentity {
  const confirmed = credentials.filter((c) => c.format === "email").flatMap((c) => clean(c.email));
  const google = credentials
    .filter((c) => c.format === "oauth" && c.oauth_provider === "google")
    .flatMap((c) => (Array.isArray(c.oauth_emails) ? c.oauth_emails : []).flatMap(clean));
  const wallets = credentials
    .filter((c) => c.format === "blockchain" && c.address && c.wallet_provider && c.wallet_provider !== "embeddedWallet")
    .map((c) => c.address!);
  return { emails: [...new Set([...confirmed, ...google])], wallets: [...new Set(wallets)] };
}
