import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { centsToStake, cleanStake, stakeToCents } from "./stake-amount.ts";

/** The box after typing a string one key at a time, as a person would. */
const type = (keys: string) => [...keys].reduce((box, key) => cleanStake(box + key), "");

describe("the stake box", () => {
  it("takes dollars and cents as they're typed", () => {
    assert.equal(type("10"), "10");
    assert.equal(type("1."), "1.");
    assert.equal(type("1.5"), "1.5");
    assert.equal(type("1.50"), "1.50");
    assert.equal(type(".5"), "0.5");
  });
  it("stops at two places and one point", () => {
    assert.equal(type("1.999"), "1.99");
    assert.equal(type("1..5"), "1.5");
    assert.equal(type("1.5.5"), "1.55");
  });
  it("takes a comma as the point, for phones that offer one", () => {
    assert.equal(type("1,5"), "1.5");
    assert.equal(type("12,75"), "12.75");
    assert.equal(cleanStake("1,50"), "1.50");
  });
  it("reads pasted amounts without changing what they're worth", () => {
    assert.equal(cleanStake("$1.50"), "1.50");
    assert.equal(cleanStake(" 2.75 USDC"), "2.75");
    assert.equal(cleanStake("1,500"), "1500");
    assert.equal(cleanStake("1,234.56"), "1234.56");
    assert.equal(cleanStake("1.234,56"), "1234.56");
  });
  it("drops leading zeros and anything that isn't an amount", () => {
    assert.equal(cleanStake("007"), "7");
    assert.equal(cleanStake("0"), "0");
    assert.equal(cleanStake("abc"), "");
    assert.equal(cleanStake("-5"), "5");
    assert.equal(cleanStake("123456789"), "1234567");
  });
  it("can be emptied again", () => {
    assert.equal(cleanStake(""), "");
    assert.equal(stakeToCents(""), 0);
    assert.equal(stakeToCents("."), 0);
  });
});

describe("typed amounts in cents", () => {
  it("counts a half-typed amount as it stands", () => {
    assert.equal(stakeToCents("1."), 100);
    assert.equal(stakeToCents("1.5"), 150);
    assert.equal(stakeToCents("1.05"), 105);
    assert.equal(stakeToCents("0.99"), 99);
  });
  it("is exact for every cent from $0 to $1,000, both ways", () => {
    for (let cents = 0; cents <= 100_000; cents++) {
      assert.equal(stakeToCents((cents / 100).toFixed(2)), cents);
      assert.equal(stakeToCents(centsToStake(cents)), cents);
    }
  });
  it("writes whole dollars plainly and cents with two places", () => {
    assert.equal(centsToStake(1000), "10");
    assert.equal(centsToStake(150), "1.50");
    assert.equal(centsToStake(105), "1.05");
  });
});
