import assert from "node:assert/strict";
import test from "node:test";
import { cardVersion } from "./card-version.ts";

const card = { rating: 71, tier: "silver", played: 9, form: ["W", "L"], attrs: { acc: 60, frm: 40, str: 15, exp: 36, win: 80, fan: 10 } };

test("the same card keeps its address", () => {
  assert.equal(cardVersion("Ada", "a.jpg", card), cardVersion("Ada", "a.jpg", { ...card, attrs: { win: 80, exp: 36, str: 15, frm: 40, acc: 60 } }));
});

test("anything the card shows changes it", () => {
  const was = cardVersion("Ada", "a.jpg", card);
  for (const now of [
    cardVersion("Adah", "a.jpg", card),
    cardVersion("Ada", null, card),
    cardVersion("Ada", "a.jpg", { ...card, rating: 72 }),
    cardVersion("Ada", "a.jpg", { ...card, form: ["L", "W"] }),
    cardVersion("Ada", "a.jpg", { ...card, attrs: { ...card.attrs, win: 81 } }),
  ])
    assert.notEqual(now, was);
});
