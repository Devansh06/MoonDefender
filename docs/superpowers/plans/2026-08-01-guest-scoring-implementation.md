# Guest Scoring Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Guests get an auto-assigned, unique `Guest_XXXX` name and can appear on the leaderboard / Wall of Sentinels, without the app recording their IP address or creating a persistent server-side identity — only when their score actually places in the visible top 20.

**Architecture:** Two-file change, no backend changes. `leaderboard.js` gains name generation/pattern-matching helpers and exports its existing `TOP_N` constant. `main.js`'s name-modal, `resetGame()`, and `endGame()` logic swap every `=== "Guest"` / `!== "Guest"` literal check for the new pattern check, route guest sessions/submissions through the existing `"anonymous"` IP sentinel (already supported server-side), and add a client-side top-20 qualification gate before submitting a guest's score.

**Tech Stack:** Vanilla JS ES modules, no build step, no test framework — verification is manual (serve locally, exercise the flow in a browser, inspect `localStorage`/network calls).

---

## Files

| File | Change |
|---|---|
| `src/leaderboard.js` | Export `TOP_N`; add `isGuestName()`, `generateGuestName()` |
| `src/main.js` | Import new exports; update `nameSkipBtn` handler, `confirmName()`, change-name button, `resetGame()`, `endGame()` |

No changes to `supabase/schema.sql` or `supabase/functions/*`.

---

### Task 1: `leaderboard.js` — export `TOP_N`, add guest-name helpers

**Files:**
- Modify: `src/leaderboard.js:5` (export existing constant)
- Modify: `src/leaderboard.js:80` (insert new functions after `checkNameAvailable`)

- [ ] **Step 1: Export `TOP_N`**

Change line 5 from:
```js
const TOP_N = 20;
```
to:
```js
export const TOP_N = 20;
```

- [ ] **Step 2: Add `isGuestName` and `generateGuestName` after `checkNameAvailable`**

`checkNameAvailable` currently ends at line 80 (the closing `}` before the `// ── Identity registration ──` comment on line 82). Insert this block between them:

```js

// ── Guest names ────────────────────────────────────────────────────────────
// Guests get an auto-assigned "Guest_XXXX" name (4 alphanumeric chars) instead
// of typing a callsign. They never register an identity or send a real IP —
// see main.js for how isGuestName() routes submissions through the
// "anonymous" session/IP sentinel that start_session/submit_score already
// treat as exempt from rate-limiting and IP tracking.

const GUEST_NAME_RE = /^Guest_[A-Za-z0-9]{4}$/;
const GUEST_CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";

export function isGuestName(name) {
  return GUEST_NAME_RE.test(name);
}

function randomGuestName() {
  let suffix = "";
  for (let i = 0; i < 4; i++) suffix += GUEST_CHARS[Math.floor(Math.random() * GUEST_CHARS.length)];
  return `Guest_${suffix}`;
}

// Retries a few times against the same availability check real names use, so
// two guests can't collide. Astronomically unlikely to exhaust every retry
// (62^4 ≈ 14.8M combinations) — the last attempt is returned regardless.
export async function generateGuestName() {
  let candidate = randomGuestName();
  for (let i = 0; i < 5; i++) {
    if (await checkNameAvailable(candidate)) return candidate;
    candidate = randomGuestName();
  }
  return candidate;
}
```

- [ ] **Step 3: Verify — no syntax errors**

Run: `node --check src/leaderboard.js`
Expected: no output, exit code 0.

- [ ] **Step 4: Commit**

```bash
git add src/leaderboard.js
git commit -m "feat: add guest name generation to leaderboard.js"
```

---

### Task 2: `main.js` — import the new helpers

**Files:**
- Modify: `src/main.js:4`

- [ ] **Step 1: Add `isGuestName`, `generateGuestName`, `TOP_N` to the leaderboard.js import**

Change:
```js
import { isEnabled, getPlayerIP, getStoredName, storeName, fetchLeaderboard, fetchSentinels, submitScore, submitSentinelScore, startSession, isMySub, checkNameAvailable, registerPublicKey } from "./leaderboard.js";
```
to:
```js
import { isEnabled, getPlayerIP, getStoredName, storeName, fetchLeaderboard, fetchSentinels, submitScore, submitSentinelScore, startSession, isMySub, checkNameAvailable, registerPublicKey, isGuestName, generateGuestName, TOP_N } from "./leaderboard.js";
```

- [ ] **Step 2: Verify**

Run: `node --check src/main.js`
Expected: no output, exit code 0.

- [ ] **Step 3: Commit**

```bash
git add src/main.js
git commit -m "feat: import guest-name helpers into main.js"
```

---

### Task 3: Guest name assigned on "Play as Guest"

**Files:**
- Modify: `src/main.js` — the `nameSkipBtn` click handler (currently):
```js
nameSkipBtn?.addEventListener("click", () => {
  applyName("Guest");
  nameModal.classList.remove("show");
  loadLeaderboardAndShowOverlay();
});
```

- [ ] **Step 1: Replace the handler**

```js
nameSkipBtn?.addEventListener("click", async () => {
  if (nameSkipBtn) nameSkipBtn.disabled = true;
  const name = await generateGuestName();
  if (nameSkipBtn) nameSkipBtn.disabled = false;
  storeName(name);
  applyName(name);
  nameModal.classList.remove("show");
  loadLeaderboardAndShowOverlay();
});
```

`storeName()` already persists to the same `localStorage` slot real names use — the existing startup code (`getStoredName()` → `applyName()`) picks it up automatically on the next reload with no further changes needed.

- [ ] **Step 2: Verify — no syntax errors**

Run: `node --check src/main.js`
Expected: no output, exit code 0.

- [ ] **Step 3: Manual verify — fresh guest gets a unique persisted name**

```bash
python -m http.server 8099
```
Open `http://localhost:8099/index.html` in a browser, click "Play as Guest". Confirm:
- The callsign shown (Preferences → look at the callsign display, or check `localStorage.getItem("md_player_name")` in devtools console) matches `/^Guest_[A-Za-z0-9]{4}$/`.
- Reload the page — the name modal does *not* reappear, and the same `Guest_XXXX` name is still shown.

- [ ] **Step 4: Commit**

```bash
git add src/main.js
git commit -m "feat: assign a unique persisted Guest_XXXX name on Play as Guest"
```

---

### Task 4: Reject typed names that look like guest names; simplify the identity-registration guard

**Files:**
- Modify: `src/main.js` — `confirmName()` function (currently lines 931–971, reproduced in full below for context)

Current function:
```js
async function confirmName() {
  const name = nameInput?.value.trim();
  const nameErrorEl = document.getElementById("nameError");
  if (nameErrorEl) nameErrorEl.style.display = "none";
  if (!name) { nameInput?.classList.add("input-error"); return; }
  nameInput?.classList.remove("input-error");

  if (isEnabled()) {
    if (nameConfirmBtn) nameConfirmBtn.disabled = true;
    const available = await checkNameAvailable(name);
    if (nameConfirmBtn) nameConfirmBtn.disabled = false;
    if (!available) {
      if (nameErrorEl) nameErrorEl.style.display = "";
      nameInput?.classList.add("input-error");
      return;
    }
  }

  // Generate a fresh ECDSA keypair and register it under this callsign.
  // A new keypair is always generated when a name is set or changed so that
  // each callsign is tied to a unique device identity.
  if (isEnabled() && name !== "Guest") {
    if (nameConfirmBtn) nameConfirmBtn.disabled = true;
    try {
      const pubJwk = await generateIdentity();
      const result = await registerPublicKey(name, pubJwk);
      if (result?.reason === "name_taken") {
        if (nameConfirmBtn) nameConfirmBtn.disabled = false;
        if (nameErrorEl) nameErrorEl.style.display = "";
        nameInput?.classList.add("input-error");
        return;
      }
    } catch { /* non-blocking — player can still play via legacy path */ }
    if (nameConfirmBtn) nameConfirmBtn.disabled = false;
  }

  storeName(name);
  applyName(name);
  nameModal.classList.remove("show");
  loadLeaderboardAndShowOverlay();
}
```

- [ ] **Step 1: Add the reserved-pattern rejection right after the empty-name check, and drop the now-redundant `name !== "Guest"` guard**

Replace the whole function with:
```js
async function confirmName() {
  const name = nameInput?.value.trim();
  const nameErrorEl = document.getElementById("nameError");
  if (nameErrorEl) nameErrorEl.style.display = "none";
  if (!name) { nameInput?.classList.add("input-error"); return; }
  nameInput?.classList.remove("input-error");

  if (isGuestName(name)) {
    if (nameErrorEl) nameErrorEl.style.display = "";
    nameInput?.classList.add("input-error");
    return;
  }

  if (isEnabled()) {
    if (nameConfirmBtn) nameConfirmBtn.disabled = true;
    const available = await checkNameAvailable(name);
    if (nameConfirmBtn) nameConfirmBtn.disabled = false;
    if (!available) {
      if (nameErrorEl) nameErrorEl.style.display = "";
      nameInput?.classList.add("input-error");
      return;
    }
  }

  // Generate a fresh ECDSA keypair and register it under this callsign.
  // A new keypair is always generated when a name is set or changed so that
  // each callsign is tied to a unique device identity.
  if (isEnabled()) {
    if (nameConfirmBtn) nameConfirmBtn.disabled = true;
    try {
      const pubJwk = await generateIdentity();
      const result = await registerPublicKey(name, pubJwk);
      if (result?.reason === "name_taken") {
        if (nameConfirmBtn) nameConfirmBtn.disabled = false;
        if (nameErrorEl) nameErrorEl.style.display = "";
        nameInput?.classList.add("input-error");
        return;
      }
    } catch { /* non-blocking — player can still play via legacy path */ }
    if (nameConfirmBtn) nameConfirmBtn.disabled = false;
  }

  storeName(name);
  applyName(name);
  nameModal.classList.remove("show");
  loadLeaderboardAndShowOverlay();
}
```

(Only two changes from the original: the new `isGuestName(name)` early-return block, and `if (isEnabled() && name !== "Guest") {` → `if (isEnabled()) {` — the literal check is now unreachable dead code since guest-pattern names are rejected above, so it's dropped instead of left stale.)

- [ ] **Step 2: Verify**

Run: `node --check src/main.js`
Expected: no output, exit code 0.

- [ ] **Step 3: Manual verify**

With the local server still running, open the name modal (Preferences → Change Name if you already have a stored name, or clear `localStorage` and reload). Type `Guest_ab12` and submit. Confirm the "Name is taken by another player." error shows and the modal does not close.

- [ ] **Step 4: Commit**

```bash
git add src/main.js
git commit -m "fix: reject typed names that collide with the reserved Guest_XXXX pattern"
```

---

### Task 5: Change-name input should start blank for guests

**Files:**
- Modify: `src/main.js` — the `changeNameBtn` click handler (currently):
```js
document.getElementById("changeNameBtn")?.addEventListener("click", () => {
  els.prefsOverlay.classList.remove("show");
  if (nameInput) nameInput.value = state.playerName !== "Guest" ? state.playerName : "";
  nameModal.classList.add("show");
  setTimeout(() => nameInput?.focus(), 80);
});
```

- [ ] **Step 1: Swap the literal check for `isGuestName`**

Change:
```js
  if (nameInput) nameInput.value = state.playerName !== "Guest" ? state.playerName : "";
```
to:
```js
  if (nameInput) nameInput.value = isGuestName(state.playerName) ? "" : state.playerName;
```

- [ ] **Step 2: Verify**

Run: `node --check src/main.js`
Expected: no output, exit code 0.

- [ ] **Step 3: Commit**

```bash
git add src/main.js
git commit -m "fix: change-name input starts blank for guests, matching guest-pattern names"
```

---

### Task 6: Guests get a server-side session too, using the anonymous IP sentinel

**Files:**
- Modify: `src/main.js` — inside `resetGame()` (currently):
```js
  // Register a server-side session so the score submission can be validated.
  // Non-blocking: if this fails the score simply won't be accepted server-side.
  if (isEnabled() && state.playerName && state.playerName !== "Guest") {
    startSession(state.playerIP).then(id => { state.sessionId = id; }).catch(() => {});
  }
```

- [ ] **Step 1: Start a session for guests too, with `"anonymous"` instead of the real IP**

```js
  // Register a server-side session so the score submission can be validated.
  // Non-blocking: if this fails the score simply won't be accepted server-side.
  // Guests use the "anonymous" IP sentinel: start_session/submit_score already
  // treat it as exempt from rate-limiting and store it as-is instead of a
  // real IP — see docs/superpowers/specs/2026-08-01-guest-scoring-design.md.
  if (isEnabled() && state.playerName) {
    const sessionIp = isGuestName(state.playerName) ? "anonymous" : state.playerIP;
    startSession(sessionIp).then(id => { state.sessionId = id; }).catch(() => {});
  }
```

This is necessary, not cosmetic: the legacy `submit_score` RPC guests will hit in Task 7 requires a non-null `session_id` (`no_session` rejection otherwise), and previously guests never got one at all.

- [ ] **Step 2: Verify**

Run: `node --check src/main.js`
Expected: no output, exit code 0.

- [ ] **Step 3: Commit**

```bash
git add src/main.js
git commit -m "feat: start a game session for guests using the anonymous IP sentinel"
```

---

### Task 7: Gate guest score/siege submission on placing in the top 20; use anonymous IP

**Files:**
- Modify: `src/main.js` — add a helper before `endGame()`, and rewrite the submission tail inside `endGame()`.

- [ ] **Step 1: Add a `qualifiesForTopN` helper immediately before `function endGame(message) {`**

```js
// Guests only submit if their score/time would actually land in the visible
// top TOP_N — named players keep the existing personal-best-beats-server-
// side-check behavior regardless of rank (see the design doc).
function qualifiesForTopN(rows, value, key) {
  return rows.length < TOP_N || value > (rows[rows.length - 1]?.[key] ?? 0);
}
```

- [ ] **Step 2: Replace the `const ip = state.playerIP;` line**

Current (line 343):
```js
  const ip    = state.playerIP;
```
Replace with:
```js
  const guest = isGuestName(name);
  const ip    = guest ? "anonymous" : state.playerIP;
```

Note this must come after `const name  = state.playerName;` (line 342), which it already does — `guest` depends on `name`.

- [ ] **Step 3: Replace the submission block at the end of `endGame()`**

Current (lines 373–391):
```js
  if (isSiege && name && name !== "Guest") {
    _submitChain = submitSentinelScore(name, Math.floor(siegeTime), state.sessionId).then(result => {
      if (lbStatusEl && isEnabled()) {
        lbStatusEl.textContent = result?.inserted
          ? "Survival time saved to Wall of Sentinels."
          : result?.reason === "not_beaten"
            ? "Didn't beat your best siege time — not saved."
            : "Couldn't save siege time.";
      }
      return doFetch();
    });
  } else if (!isSiege && name && name !== "Guest" && score > 0) {
    _submitChain = submitScore(name, score, level, ip, accuracy, state.sessionId).then(result => {
      setLbStatus(result);
      return doFetch();
    });
  } else {
    _submitChain = doFetch();
  }
}
```

Replace with:
```js
  if (isSiege && name) {
    const attempt = guest
      ? fetchSentinels().then(rows => qualifiesForTopN(rows, Math.floor(siegeTime), "survival_seconds")
          ? submitSentinelScore(name, Math.floor(siegeTime), state.sessionId)
          : null)
      : submitSentinelScore(name, Math.floor(siegeTime), state.sessionId);
    _submitChain = attempt.then(result => {
      if (lbStatusEl && isEnabled() && result) {
        lbStatusEl.textContent = result.inserted
          ? "Survival time saved to Wall of Sentinels."
          : result.reason === "not_beaten"
            ? "Didn't beat your best siege time — not saved."
            : "Couldn't save siege time.";
      }
      return doFetch();
    });
  } else if (!isSiege && name && score > 0) {
    const attempt = guest
      ? fetchLeaderboard().then(rows => qualifiesForTopN(rows, score, "score")
          ? submitScore(name, score, level, ip, accuracy, state.sessionId)
          : null)
      : submitScore(name, score, level, ip, accuracy, state.sessionId);
    _submitChain = attempt.then(result => {
      if (result) setLbStatus(result);
      return doFetch();
    });
  } else {
    _submitChain = doFetch();
  }
}
```

(`result` is `null` when a guest's score/time didn't qualify for the top 20 — no network write happens, no status text is shown, and the board is still refreshed via `doFetch()`.)

- [ ] **Step 4: Verify — no syntax errors**

Run: `node --check src/main.js`
Expected: no output, exit code 0.

- [ ] **Step 5: Manual verify — non-qualifying guest score is not submitted**

With the local server running and the Supabase leaderboard enabled (check `src/config.js` has real values — it does in this repo), open browser devtools → Network tab, filter on `submit-score` / `submit_score`. Play as a guest, finish a run with a low score (or, if the board has fewer than 20 entries so everything currently qualifies, this step can be re-run once the board fills up — note it in the PR/commit instead of blocking on it). Confirm:
- No request to `submit-score` (Edge Function) or `rpc/submit_score` fires when the score doesn't beat the current #20 entry.
- The leaderboard panel still refreshes (a `GET .../leaderboard` request fires either way).

- [ ] **Step 6: Manual verify — qualifying guest score is submitted anonymously**

Play as a guest and get a score high enough to place in the top 20 (or clear/lower the bar by using a fresh, empty test project if you have one — otherwise reason about it from the Network tab request body). Confirm:
- A `submit_score` RPC request fires with `p_ip: "anonymous"` in the request body (visible in the Network tab's request payload).
- The score appears on the refreshed leaderboard under the `Guest_XXXX` name.

- [ ] **Step 7: Manual verify — named player behavior is unchanged**

Register a real name (not guest), play a round, confirm the existing personal-best messaging (`"Personal best saved to leaderboard."` / `"Score didn't beat your personal best — not saved."`) still appears exactly as before, regardless of overall rank.

- [ ] **Step 8: Commit**

```bash
git add src/main.js
git commit -m "feat: gate guest leaderboard submission on placing in the top 20, using anonymous IP"
```

---

### Task 8: Push to GitHub

- [ ] **Step 1: Review the full diff**

```bash
git log --oneline -8
git diff origin/main..HEAD
```
Confirm only `src/leaderboard.js` and `src/main.js` changed across the guest-scoring commits (plus whatever was already committed earlier in the session — check `git log` output against what's expected).

- [ ] **Step 2: Push**

```bash
git push origin main
```
