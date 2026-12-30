import assert from "node:assert/strict";
import { test } from "node:test";
import { centsWithGift } from "./balance.ts";

const gift = { cents: 100, inWallet: false };

test("the free stake is shown on top of the wallet until it's sent", () => {
  assert.equal(centsWithGift(0, gift, null), 100);
  assert.equal(centsWithGift(500, gift, null), 600);
});

test("the gift landing in the wallet during a stake isn't counted twice", () => {
  assert.equal(centsWithGift(1, gift, 1), 101); // stake begins
  assert.equal(centsWithGift(101, gift, 1), 101); // the gift has landed
  assert.equal(centsWithGift(1, gift, 1), 101); // the stake took it, gift not re-read yet
  assert.equal(centsWithGift(1, null, null), 1); // used
});

test("their own money leaving with the gift is shown at once", () => {
  assert.equal(centsWithGift(600, gift, 500), 600);
  assert.equal(centsWithGift(100, gift, 500), 200);
});

test("a gift already in the wallet, or none at all, adds nothing", () => {
  assert.equal(centsWithGift(150, { cents: 100, inWallet: true }, null), 150);
  assert.equal(centsWithGift(150, { cents: 100, inWallet: true }, 50), 150);
  assert.equal(centsWithGift(150, null, 50), 150);
});
