# Guest Scoring Design

**Goal:** Guests get an auto-assigned, unique `Guest_XXXX` name and can appear on the global leaderboard / Wall of Sentinels, without the app recording their IP address or creating a persistent server-side identity for them.

**Non-goals:** No change to how registered (named) players are tracked, verified, or gated. No Supabase schema or Edge Function changes.

---

## Background

Today, clicking "Play as Guest" sets `state.playerName = "Guest"` (a literal shared string) and every score-submission code path explicitly excludes players named exactly `"Guest"` — guests currently cannot appear on either leaderboard at all.

Named players go through a cryptographic identity system: `generateIdentity()` creates a device-bound ECDSA keypair, `registerPublicKey()` permanently links it to their chosen name in the `player_identities` table, and `submit-score`/`submit-sentinel` Edge Functions verify a signature before writing a row (storing `ip_address: "n/a"` — the crypto path already avoids IP tracking). If no identity is registered, `submitScore()` falls back to the legacy `submit_score` Postgres RPC, which requires a real IP and a `game_sessions` row, and stores that IP in `leaderboard.ip_address`.

Critically, `start_session`/`submit_score` already special-case the literal string `'anonymous'` for the IP parameter: it's exempt from the rate-limit and session/IP-mismatch checks, and gets stored as-is instead of a real IP. This sentinel is the mechanism this design reuses.

## Design

### 1. Guest name generation & uniqueness

`src/leaderboard.js` gains:

- `isGuestName(name)` — `/^Guest_[A-Za-z0-9]{4}$/.test(name)`.
- `generateGuestName()` — builds a random `Guest_XXXX` (4 chars from `A-Za-z0-9`) and checks it against the existing `checkNameAvailable()` RPC (already checks both `player_identities` and legacy `leaderboard` names), retrying a few times on collision before returning.
- `TOP_N` (currently a private `const = 20`) becomes exported, so the client can apply the same top-20 cutoff the UI already displays.

### 2. Persistence

"Play as Guest" calls `generateGuestName()` once, then `storeName()` — the same `localStorage` slot real names use. On reload, the existing `getStoredName()` path already picks up any stored name generically and skips the name modal — no new persistence code needed. The same device keeps its `Guest_XXXX` across sessions until they change it via Preferences → Change Name.

### 3. No IP / no identity tracking

- `resetGame()`'s `startSession(...)` call currently skips guests entirely. It now runs for guests too, passing `"anonymous"` instead of `state.playerIP`.
- Guests never call `generateIdentity()` / `registerPublicKey()` (unchanged) — `submitScore()`'s crypto path throws `no_identity` and falls back to the legacy RPC, which now receives `ip: "anonymous"` for guests.
- Net effect: guest rows land in the same `leaderboard` / `sentinel_scores` tables as everyone else, with `ip_address = 'anonymous'` and `player_identity_id = null`. Zero backend changes.

### 4. Top-20 gate (guests only)

Before calling `submitScore()` / `submitSentinelScore()` for a guest, fetch the current board and check:

```
rows.length < TOP_N || value > rows[rows.length - 1].score   // or .survival_seconds for siege
```

If it doesn't qualify, skip the network write and just refresh the displayed board (`doFetch()`). Named players are unaffected — unchanged personal-best-beats-server-side-check behavior.

### 5. Reserved pattern guard

`confirmName()` rejects a typed name matching `isGuestName()` (same error UI as "name taken"), so a human can't register a permanent identity under something that reads as an anonymous guest tag.

## Files touched

| File | Change |
|---|---|
| `src/leaderboard.js` | Add `isGuestName`, `generateGuestName`, export `TOP_N` |
| `src/main.js` | `nameSkipBtn` handler (generate + store + apply), `resetGame()` (anonymous session IP for guests), `endGame()` submission block (top-20 gate for guests, anonymous IP), `confirmName()` (reject reserved pattern), change-name button (use `isGuestName`) |

No changes to `supabase/schema.sql` or `supabase/functions/*`.

## Testing

No test framework in this project (static HTML/JS, no build step). Verification is manual:

- Fresh guest: click "Play as Guest" → confirm name shown is `Guest_XXXX`; reload page → same name persists, modal doesn't reappear.
- Play a low score as guest when the board already has 20 entries all higher → confirm no network POST to `submit-score`/`submit_score` fires (board unchanged).
- Play a high score as guest that would place in the top 20 → confirm it appears on the leaderboard with no real IP recorded (check `ip_address` column reads `'anonymous'` if DB access is available).
- Try typing `Guest_ab12` into the real name field → confirm it's rejected as reserved.
- Confirm registered/named player submission behavior (personal-best gating, identity registration) is unchanged.
