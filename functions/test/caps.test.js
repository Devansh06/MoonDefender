import { test } from "node:test";
import assert from "node:assert/strict";
import { SCORE_CAPS, minSessionSeconds, validateBounds } from "../lib/caps.js";

test("score caps match the Supabase table exactly", () => {
  assert.deepEqual(SCORE_CAPS, {
    1: 8000, 2: 18000, 3: 32000, 4: 50000, 5: 72000,
    6: 98000, 7: 130000, 8: 168000, 9: 214000, 10: 270000,
  });
});

test("minSessionSeconds matches (level - 1) * 60 + 30", () => {
  assert.equal(minSessionSeconds(1), 30);
  assert.equal(minSessionSeconds(2), 90);
  assert.equal(minSessionSeconds(10), 570);
});

test("validateBounds accepts a plausible submission", () => {
  assert.deepEqual(validateBounds({ score: 12230, level: 7, accuracy: 84 }), { ok: true });
});

test("validateBounds rejects out-of-range levels", () => {
  assert.deepEqual(validateBounds({ score: 100, level: 0, accuracy: 50 }), { ok: false, reason: "invalid_level" });
  assert.deepEqual(validateBounds({ score: 100, level: 11, accuracy: 50 }), { ok: false, reason: "invalid_level" });
  assert.deepEqual(validateBounds({ score: 100, level: "7", accuracy: 50 }), { ok: false, reason: "invalid_level" });
});

test("validateBounds rejects out-of-range accuracy", () => {
  assert.deepEqual(validateBounds({ score: 100, level: 5, accuracy: -1 }), { ok: false, reason: "invalid_accuracy" });
  assert.deepEqual(validateBounds({ score: 100, level: 5, accuracy: 101 }), { ok: false, reason: "invalid_accuracy" });
});

test("validateBounds rejects non-positive scores", () => {
  assert.deepEqual(validateBounds({ score: 0, level: 5, accuracy: 50 }), { ok: false, reason: "invalid_score" });
  assert.deepEqual(validateBounds({ score: -5, level: 5, accuracy: 50 }), { ok: false, reason: "invalid_score" });
});

test("validateBounds rejects scores above the level cap", () => {
  assert.deepEqual(validateBounds({ score: 8001, level: 1, accuracy: 50 }), { ok: false, reason: "score_implausible" });
  assert.deepEqual(validateBounds({ score: 8000, level: 1, accuracy: 50 }), { ok: true });
  assert.deepEqual(validateBounds({ score: 270001, level: 10, accuracy: 50 }), { ok: false, reason: "score_implausible" });
});

test("validateBounds rejects NaN and Infinity scores", () => {
  assert.deepEqual(validateBounds({ score: NaN, level: 5, accuracy: 50 }), { ok: false, reason: "invalid_score" });
  assert.deepEqual(validateBounds({ score: Infinity, level: 5, accuracy: 50 }), { ok: false, reason: "invalid_score" });
});
