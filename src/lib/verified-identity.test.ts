import test from "node:test";
import assert from "node:assert/strict";
import { verifiedIdentity } from "./verified-identity.ts";

test("a confirmed email and Google's email count, in lower case, once each", () => {
  assert.deepEqual(
    verifiedIdentity([
      { format: "oauth", oauth_provider: "google", oauth_emails: ["Ada@Example.com", "b@example.com"] },
      { format: "email", email: "ada@example.com" },
    ]).emails,
    ["ada@example.com", "b@example.com"],
  );
});

test("an email from anywhere else proves nothing", () => {
  assert.deepEqual(
    verifiedIdentity([
      { format: "oauth", oauth_provider: "discord", oauth_emails: ["victim@example.com"] },
      { format: "blockchain", address: "So1", wallet_provider: "browserExtension", email: "victim@example.com" },
      { format: "email" },
    ]).emails,
    [],
  );
});

test("only an outside wallet counts, never an embedded or unnamed one", () => {
  assert.deepEqual(
    verifiedIdentity([
      { format: "blockchain", address: "Outside", wallet_provider: "browserExtension" },
      { format: "blockchain", address: "Embedded", wallet_provider: "embeddedWallet" },
      { format: "blockchain", address: "Unknown" },
    ]).wallets,
    ["Outside"],
  );
});
