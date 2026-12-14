import assert from "node:assert/strict";
import { test } from "node:test";
import { evaluateFactor, rankCorrelation } from "../src/finance/quant/factors.ts";

test("ranks use average ties and reject constant ranks", () => {
  assert.equal(rankCorrelation([1, 1, 2, 3], [9, 9, 4, 3]), -1);
  assert.equal(rankCorrelation([1, 1, 1], [2, 3, 4]), null);
});

test("factor uses the observation window and the return starts one session later", () => {
  const days = Array.from({ length: 27 }, (_, i) => `2026-11-${String(i + 1).padStart(2, "0")}`);
  const codes = ["a", "b", "c", "d", "e", "f", "missing"];
  const bars = Object.fromEntries(codes.slice(0, 6).map((code, i) => [code, Object.fromEntries(days.map((d, j) => [d, j <= 20 ? 100 + j * (i + 1) : 200 + (j - 21) * (i + 1)]))]));
  const got = evaluateFactor(codes, days, bars, "momentum");
  assert.deepEqual([got.signal_day, got.entry, got.exit], [days[20], days[21], days[26]]);
  assert.deepEqual(got.excluded, ["missing"]);
  assert.equal(got.rank_ic, 1);
  assert.equal(got.group_size, 2);
  assert.ok(Math.abs(got.rows[0]!.return_pct - 15) < 1e-10);
  delete bars.f![days[22]!];
  const incomplete = evaluateFactor(codes, days, bars, "momentum");
  assert.equal(incomplete.rank_ic, null);
  assert.deepEqual(incomplete.excluded, ["f", "missing"]);
});
