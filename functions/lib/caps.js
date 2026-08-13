// Score plausibility limits. These values are ported verbatim from the
// Supabase submit-score Edge Function — changing them weakens anti-cheat.

export const SCORE_CAPS = {
  1: 8000,  2: 18000,  3: 32000,  4: 50000,   5: 72000,
  6: 98000, 7: 130000, 8: 168000, 9: 214000, 10: 270000,
};

// Minimum plausible seconds of play to have reached a given level.
export function minSessionSeconds(level) {
  return (level - 1) * 60 + 30;
}

export function validateBounds({ score, level, accuracy }) {
  if (!Number.isInteger(level) || level < 1 || level > 10) {
    return { ok: false, reason: "invalid_level" };
  }
  if (!Number.isFinite(accuracy) || accuracy < 0 || accuracy > 100) {
    return { ok: false, reason: "invalid_accuracy" };
  }
  if (!Number.isFinite(score) || score <= 0) {
    return { ok: false, reason: "invalid_score" };
  }
  if (score > SCORE_CAPS[level]) {
    return { ok: false, reason: "score_implausible" };
  }
  return { ok: true };
}
