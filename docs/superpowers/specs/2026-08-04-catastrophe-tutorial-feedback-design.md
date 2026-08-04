# Catastrophe Tutorial Defeat Feedback

**Goal:** After the player defeats the Catastrophe (boss) rock in the "rock types" tutorial, show a brief confirmation before the tutorial closes, instead of cutting straight to the rock-select screen.

**Non-goals:** No change to the real (non-tutorial) game's boss-defeat feedback — it already shows a `hazardBanner` ("CATASTROPHE AVERTED! +3 Starnet — Next level in 5s") and works correctly; confirmed by user to leave as-is.

## Background

`ROCK_TYPE_STEPS.catastrophe` in `src/tutorial.js` has two steps: a Mission Control message, then a step that spawns the boss and waits via `noActiveRock("catastrophe")`. The instant the boss is cleared, `waitFor()` returns `true` in the same frame the rock is marked `cleared`, `advanceStep()` runs, and — since this is the last step in the sequence — `onSequenceComplete()` immediately calls `showRockTypesComplete()`, which shows the `rockEntryScreen` overlay over the canvas. The player never sees any acknowledgment that the boss died.

Every other step in the tutorial that just needs to show a message uses the established pattern:
```js
{ enter() { missionControl.speak("..."); }, waitFor() { return true; } }
```
`tutorialTick()` gates `waitFor()` behind `missionControl.isSpeaking`, so this idiom already blocks advancement until the typewriter finishes typing *and* holds for a readable pause (`readDelay`, ~1s for a one-line message) — no custom timer needed.

## Design

Add one more step to `ROCK_TYPE_STEPS.catastrophe`, after the existing boss-fight step:

```js
{
  enter() { missionControl.speak("**Catastrophe averted.**"); },
  waitFor() { return true; },
},
```

This reuses the exact pattern every other tutorial message already uses. The bubble types out, holds for its normal read delay, then the step (and sequence) advances to `showRockTypesComplete()` as before.

## Files touched

| File | Change |
|---|---|
| `src/tutorial.js` | Add one step to `ROCK_TYPE_STEPS.catastrophe` |

## Testing

Manual: run the rock-types tutorial, select Catastrophe (or "all"), defeat the boss rock, confirm a "Catastrophe averted." message bubble shows and holds briefly before the rock-select screen appears.
