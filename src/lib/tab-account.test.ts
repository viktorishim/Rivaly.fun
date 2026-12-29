import assert from "node:assert/strict";
import { test } from "node:test";
import { accountChangingHere, isAccountChangingHere, readLastReload, RELOAD_GAP_MS, tabChange, writeLastReload } from "./tab-account.ts";

test("a tab showing the signed-in account is left alone", () => {
  assert.equal(tabChange("a", "a", null, 0), null);
  assert.equal(tabChange(null, null, null, 0), null);
});

test("a switch, a sign-out and a sign-in elsewhere all count", () => {
  assert.equal(tabChange("a", "b", null, 0), "a>b");
  assert.equal(tabChange("a", null, null, 0), "a>out");
  assert.equal(tabChange(null, "b", null, 0), "out>b");
});

test("the same change never loads the page over and over", () => {
  const last = readLastReload(writeLastReload("a>b", 1000));
  assert.equal(tabChange("a", "b", last, 1000 + RELOAD_GAP_MS - 1), null);
  assert.equal(tabChange("a", "b", last, 1000 + RELOAD_GAP_MS), "a>b");
  assert.equal(tabChange("b", "a", last, 1001), "b>a");
});

test("a damaged note is ignored", () => {
  for (const raw of [null, "", "nonsense", "a>b|soon"]) assert.equal(readLastReload(raw), null);
});

test("a change made in this tab is marked until every part of it ends", () => {
  const one = accountChangingHere();
  const two = accountChangingHere();
  one();
  one();
  assert.equal(isAccountChangingHere(), true);
  two();
  assert.equal(isAccountChangingHere(), false);
});
