import { createRemoteJWKSet, jwtVerify } from "jose";
import { embeddedEvmAddress } from "./wallet/evm-credential";
import { verifiedIdentity, type IdentityCredential, type VerifiedIdentity } from "./verified-identity";
import { readIdentityProof, type IdentityProof } from "./withdraw-pin/proof";

// Server-side verification of a Dynamic-issued JWT — never trust one just
// because the client sent it. createRemoteJWKSet fetches Dynamic's public
// signing keys once and caches them in memory, so this only costs a real
// network round-trip on the first call per server instance (the rest are
// free) — see the login-latency breakdown this was designed against.
//
// The JWKS URL is already scoped to our specific Dynamic environment, so a
// token signed by a different environment (or forged) simply fails
// signature verification here — that scoping is doing the same job an
// explicit `iss` check would, without needing to hardcode/guess Dynamic's
// exact issuer string. Confirmed live: this host matches the "JWKS
// Endpoint" shown on Dynamic's own SDK and API Keys dashboard page, and a
// real Google-login token verified successfully against it end to end.
const DYNAMIC_ENVIRONMENT_ID = process.env.NEXT_PUBLIC_DYNAMIC_ENVIRONMENT_ID;

let jwks: ReturnType<typeof createRemoteJWKSet> | null = null;
function getJwks() {
  if (!DYNAMIC_ENVIRONMENT_ID) {
    throw new Error("NEXT_PUBLIC_DYNAMIC_ENVIRONMENT_ID is not configured.");
  }
  if (!jwks) {
    jwks = createRemoteJWKSet(
      new URL(`https://app.dynamicauth.com/api/v0/sdk/${DYNAMIC_ENVIRONMENT_ID}/.well-known/jwks`),
    );
  }
  return jwks;
}

type DynamicVerifiedCredential = IdentityCredential;

export interface DynamicUser {
  dynamicUserId: string;
  email: string | null;
  walletAddress: string | null;
  /** The account's embedded Elysium (EVM) wallet, if Dynamic has made one. */
  evmWalletAddress: string | null;
  /** Emails and outside wallets this person has proved are theirs. */
  verified: VerifiedIdentity;
}

export async function verifyDynamicToken(token: string): Promise<DynamicUser> {
  const { payload } = await jwtVerify(token, getJwks());

  const scope = typeof payload.scope === "string" ? payload.scope : "";
  if (!scope.split(" ").includes("user:basic")) {
    throw new Error("Dynamic token missing user:basic scope.");
  }

  const sub = payload.sub;
  if (!sub) throw new Error("Dynamic token missing sub claim.");

  const email = typeof payload.email === "string" ? payload.email : null;

  const verifiedCredentials = Array.isArray(payload.verified_credentials)
    ? (payload.verified_credentials as DynamicVerifiedCredential[])
    : [];
  const walletCredential = verifiedCredentials.find(
    (c) => c.format === "blockchain" && c.chain === "solana" && c.address,
  );

  return {
    dynamicUserId: sub,
    email,
    walletAddress: walletCredential?.address ?? null,
    evmWalletAddress: embeddedEvmAddress(verifiedCredentials),
    verified: verifiedIdentity(verifiedCredentials),
  };
}

/**
 * Checks Dynamic's pass for a fresh identity check (a new email code, wallet
 * signature or Google check), not a sign-in token. Throws if it isn't one.
 */
export function verifyIdentityProof(token: string): Promise<IdentityProof> {
  return readIdentityProof(token, getJwks());
}
