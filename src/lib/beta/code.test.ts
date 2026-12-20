import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomInt } from "node:crypto";
import { CODE_ALPHABET, CODE_EXAMPLE, codePath, codeState, makeCode, readCode } from "./code.ts";

describe("access codes", () => {
  it("makes codes the database accepts, and different ones", () => {
    const seen = new Set<string>();
    for (let i = 0; i < 5000; i++) {
      const c = makeCode((n) => randomInt(n));
      assert.match(c, /^RIVALY-[A-HJKMNP-Z2-9]{4}-[A-HJKMNP-Z2-9]{4}$/);
      assert.equal(readCode(c), c);
      seen.add(c);
    }
    assert.equal(seen.size, 5000);
  });
  it("uses no letter or number that looks like another", () => {
    for (const ch of "0O1IL") assert.equal(CODE_ALPHABET.includes(ch), false);
    assert.equal(new Set(CODE_ALPHABET).size, 31);
  });
  it("reads a code however it was typed or pasted", () => {
    for (const t of [
      "RIVALY-7KQ2-M9XD",
      " rivaly-7kq2-m9xd ",
      "rivaly 7kq2 m9xd",
      "RIVALY7KQ2M9XD",
      "7kq2-m9xd",
      "7KQ2M9XD",
      "RIVALY\u20137KQ2\u2013M9XD",
      "Here's your code: RIVALY-7KQ2-M9XD. It works once.",
      "https://rivaly.fun/beta#RIVALY-7KQ2-M9XD",
    ])
      assert.equal(readCode(t), CODE_EXAMPLE, t);
  });
  it("refuses anything else", () => {
    for (const t of ["", "RIVALY", "RIVALY-7KQ2", "RIVALY-7KQ2-M9X", "RIVALY-7KQ2-M9XDA", "RIVALY-0KQ2-M9XD", "hello there", "https://rivaly.fun/beta"]) assert.equal(readCode(t), null, t);
  });
  it("keeps the code in a link after the #", () => {
    assert.equal(new URL(codePath(CODE_EXAMPLE), "https://rivaly.fun").pathname, "/beta");
  });
  it("says where a code stands", () => {
    const now = Date.parse("2026-12-25T00:00:00Z");
    const c = { used_at: null, cancelled_at: null, expires_at: "2026-12-26T00:00:00Z" };
    assert.equal(codeState(c, now), "unused");
    assert.equal(codeState({ ...c, expires_at: "2026-12-25T00:00:00Z" }, now), "expired");
    assert.equal(codeState({ ...c, cancelled_at: "2026-12-24T00:00:00Z" }, now), "cancelled");
    assert.equal(codeState({ ...c, used_at: "2026-12-24T00:00:00Z", expires_at: "2026-12-24T12:00:00Z" }, now), "used");
  });
});
