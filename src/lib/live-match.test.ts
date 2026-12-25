import assert from "node:assert/strict";
import test from "node:test";
import { freshest, hearMatch, heardMatch, matchFromMessage, onHeard } from "./live-match.ts";
import { mapMatchRow, type MatchRow } from "./supabase/match-mapper.ts";

const row = { id: "m1", competition: "Premier League", home_team: "Fulham", away_team: "Brighton", kickoff_at: "2026-12-26T15:00:00+00:00", status: "live", home_score: 0, away_score: 0, sport_id: 1, provider: "p", box_score: null, updated_at: "2026-12-26T15:10:00+00:00", live_checked_at: "2026-12-26T15:10:00+00:00" } as unknown as MatchRow;
const box = { home: {}, away: {} } as unknown as MatchRow["box_score"];

test("a live message shows the new score over the page's older copy", () => {
  const heard = matchFromMessage({ ...row, home_score: 1, updated_at: "2026-12-26T15:12:00.5+00:00" })!;
  assert.equal(freshest(mapMatchRow(row), heard).homeScore, 1);
});

test("an older message never replaces a newer read", () => {
  const read = mapMatchRow({ ...row, home_score: 2, updated_at: "2026-12-26T15:20:00+00:00" });
  assert.equal(freshest(read, matchFromMessage({ ...row, home_score: 1 })!).homeScore, 2);
});

test("a check with no change still counts as newer", () => {
  const heard = matchFromMessage({ ...row, live_checked_at: "2026-12-26T15:11:00+00:00" })!;
  assert.equal(freshest(mapMatchRow(row), heard).liveCheckedAt, "2026-12-26T15:11:00+00:00");
});

test("figures left out of a message are kept, not wiped", () => {
  const rest: Partial<MatchRow> = { ...row, home_score: 1, updated_at: "2026-12-26T15:12:00+00:00" };
  delete rest.box_score;
  const read = mapMatchRow({ ...row, box_score: box });
  assert.ok(freshest(read, matchFromMessage(rest)!).boxScore);
  hearMatch(matchFromMessage({ ...row, box_score: box })!);
  hearMatch(matchFromMessage(rest)!);
  assert.ok(heardMatch("m1")!.boxScore);
});

test("a message without a match is not one", () => {
  for (const raw of [null, undefined, {}, { id: "m1" }, { ...row, updated_at: undefined }]) assert.equal(matchFromMessage(raw), null);
});

test("screens are told, until they leave", () => {
  let told = 0;
  const leave = onHeard(() => told++);
  hearMatch(mapMatchRow(row));
  leave();
  hearMatch(mapMatchRow(row));
  assert.equal(told, 1);
});
