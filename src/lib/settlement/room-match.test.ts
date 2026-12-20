import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { roomsWithMatches } from "./room-match.ts";

const MATCH = "10000000-0000-0000-0000-000000000001";

/** Answers each table's read with fixed rows, or an error. */
function fakeDb(answers: Record<string, { data?: unknown[]; error?: { message: string } }>, asked: string[] = []) {
  return {
    from(table: string) {
      asked.push(table);
      const result = { data: answers[table]?.data ?? null, error: answers[table]?.error ?? null };
      const q: Record<string, unknown> = { then: (ok: (r: unknown) => unknown) => Promise.resolve(result).then(ok) };
      for (const m of ["select", "eq", "in", "limit"]) q[m] = () => q;
      return q;
    },
  } as never;
}

const room = (match_id: string) => ({ id: "r1", prediction: "Arsenal to win", status: "open", resolved_outcome: null, participant_count: 2, match_id });

test("a room comes with its match's teams and score", async () => {
  const match = { id: MATCH, home_team: "Arsenal", away_team: "Chelsea", home_score: 2, away_score: 1, status: "finished", kickoff_at: "2026-12-19T15:00:00Z" };
  const [r] = await roomsWithMatches(fakeDb({ rooms: { data: [room(MATCH)] }, matches: { data: [match] } }), { id: "r1" });
  assert.deepEqual(r.match, match);
  assert.equal(r.prediction, "Arsenal to win");
});

test("a room whose match id isn't one of ours has no match, and none is looked up", async () => {
  const asked: string[] = [];
  const [r] = await roomsWithMatches(fakeDb({ rooms: { data: [room("old-id")] } }, asked), { id: "r1" });
  assert.equal(r.match, null);
  assert.deepEqual(asked, ["rooms"]);
});

test("a failed read is an error, never a room without a match", async () => {
  await assert.rejects(roomsWithMatches(fakeDb({ rooms: { error: { message: "down" } } }), { id: "r1" }), /rooms: down/);
  await assert.rejects(roomsWithMatches(fakeDb({ rooms: { data: [room(MATCH)] }, matches: { error: { message: "down" } } }), { id: "r1" }), /matches: down/);
});

test("nothing asks the database to join rooms to matches: there is no link between them", () => {
  const root = join(import.meta.dirname, "..", "..");
  for (const f of readdirSync(root, { recursive: true, encoding: "utf8" })) {
    if (!/\.tsx?$/.test(f) || f.endsWith(".test.ts")) continue;
    assert.doesNotMatch(readFileSync(join(root, f), "utf8"), /match:matches(!\w+)?\(/, f);
  }
});
