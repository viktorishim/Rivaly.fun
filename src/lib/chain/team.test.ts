import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { isMoneyFlag, NOT_IN_TEAM, stakeBlockedFor } from "./team.ts";

type Answer = { data: unknown; error: unknown };
type Db = Parameters<typeof stakeBlockedFor>[0];

/** Answers for the flag, and the accounts in the group. */
function fake(flag: Answer, members: string[] | "broken"): Db {
  return {
    from: (table: string) => ({
      select: () => ({
        eq: (_column: string, value: string) => ({
          maybeSingle: async (): Promise<Answer> => {
            if (table === "feature_flags") return flag;
            if (members === "broken") return { data: null, error: { message: "down" } };
            return { data: members.includes(value) ? { user_id: value } : null, error: null };
          },
        }),
      }),
    }),
  } as unknown as Db;
}
const on: Answer = { data: { enabled: true }, error: null };
const off: Answer = { data: { enabled: false }, error: null };

describe("who can stake on mainnet", () => {
  it("lets the group in and nobody else", async () => {
    const db = fake(on, ["ada"]);
    assert.equal(await stakeBlockedFor(db, "mainnet", "ada"), null);
    assert.equal(await stakeBlockedFor(db, "mainnet", "bob"), NOT_IN_TEAM);
  });
  it("lets everyone in once it's opened", async () => {
    assert.equal(await stakeBlockedFor(fake(off, []), "mainnet", "bob"), null);
  });
  it("changes nothing on testnet", async () => {
    assert.equal(await stakeBlockedFor(fake(on, []), "testnet", "bob"), null);
  });
  it("stays closed when the flag is missing or can't be read", async () => {
    assert.equal(await stakeBlockedFor(fake({ data: null, error: null }, []), "mainnet", "bob"), NOT_IN_TEAM);
    assert.equal(await stakeBlockedFor(fake({ data: null, error: { message: "down" } }, []), "mainnet", "bob"), NOT_IN_TEAM);
  });
  it("stays closed, even for the group, when the list or the network can't be read", async () => {
    assert.notEqual(await stakeBlockedFor(fake(on, "broken"), "mainnet", "ada"), null);
    assert.notEqual(await stakeBlockedFor(fake(off, ["ada"]), "unknown", "ada"), null);
  });
  it("keeps the money flags off the general flags page", () => {
    assert.equal(isMoneyFlag("money_paused"), true);
    assert.equal(isMoneyFlag("money_team_only"), true);
    assert.equal(isMoneyFlag("chat_paused"), false);
  });
});
