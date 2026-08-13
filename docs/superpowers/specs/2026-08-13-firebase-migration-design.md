# Supabase → Firebase Migration — Design

**Date:** 2026-08-13
**Status:** Approved, ready for implementation planning

## Why

Supabase free-tier projects **pause after 7 days of inactivity**. Data is retained, but the project does not wake on request — the owner must click "Restore" in the dashboard, which takes minutes. For a public game this means every quiet week silently breaks the leaderboard until manually revived. Firebase has no idle timer.

Secondary goal: the game is headed for the Play Store as a TWA. Firebase Hosting gives a root-controlled origin for `/.well-known/assetlinks.json` and unlocks Play Integrity attestation, neither of which Supabase can offer.

## Decisions

| Decision | Choice |
|---|---|
| Billing plan | Blaze, with a $1 budget alert |
| Database | Firestore (not Realtime DB) |
| Functions | Cloud Functions v2, **callable** (not HTTP) |
| Region | `asia-south1` (Mumbai) — existing players are in India |
| Hosting | Firebase Hosting, retire GitHub Pages |
| Domain | `moon-defender.web.app` **permanently** — no custom domain |
| Google Analytics | Enabled at project creation, SDK wired up later |
| Identity | Existing ECDSA keypair **+** App Check **+** Anonymous Auth |
| Legacy dedup | Best score per name, case-insensitive (18 rows → 12 players) |
| Name reclaim | Legacy names open first-come; claim codes for the 3 key-holders |

## Data being migrated

| Table | Rows | Disposition |
|---|---|---|
| `leaderboard` | 18 | Dedup to 12, drop `ip_address` |
| `player_identities` | 3 | Migrate public keys intact (CSV supplied) |
| `sentinel_scores` | 0 | Nothing to migrate |
| `game_sessions` | ephemeral | Not migrated |

The 3 registered identities are `sam`, `Gaivurshi`, `Arkorrider11`. The other 9 players are legacy (no keypair).

**Post-dedup board (12 players):**

```
 1  kilimanner     34610  L10          7  shubhda         7170  L5
 2  Leech          19485  L8           8  Arkorrider11    5535  L4  *
 3  kili           17860  L8           9  Ace             5445  L5
 4  sam            12230  L7  *       10  Kill ill        5435  L5
 5  Maverick       11915  L7          11  Gaivurshi       4880  L4  *
 6  QueenP          9750  L6          12  Englando        4395  L4

* = has ECDSA identity
```

`kili` absorbs `Kili` (1860) under case-insensitive dedup. `Maverick` collapses 3 rows, `QueenP` 3, `shubhda` 2.

**Privacy:** `ip_address` values are real player IPs. They are dropped at import (the new model rate-limits per Auth UID) and the export folder is gitignored so they never enter git history.

## Architecture

### Firestore data model

```
players/{nameLower}
  displayName     string    original casing
  publicKey       map|null  ECDSA P-256 JWK; null = unclaimed
  uid             string|null   Firebase Auth UID of the owner
  legacy          bool      imported from a pre-identity leaderboard row
  claimRequired   bool      true only for the 3 migrated key-holders
  claimCodeHash   string|null   SHA-256 of the claim code
  guest           bool      auto-assigned Guest_XXXX name
  createdAt       timestamp

leaderboard/{nameLower}
  playerName      string
  score, level, accuracy   number
  uid             string|null
  updatedAt       timestamp

sentinels/{nameLower}
  playerName      string
  survivalSeconds number
  uid             string|null
  updatedAt       timestamp

sessions/{sessionId}
  uid             string
  startedAt       timestamp   serverTimestamp
  expiresAt       timestamp   startedAt + 4h, drives the TTL policy
  submitted       bool

claims/{autoId}                 append-only audit log
  nameLower, uid, method ("legacy_open" | "code"), scoreInherited, at
```

**Document ID = lowercased name.** This makes name uniqueness atomic: `create` fails if the document exists. The current `check_name`-then-`insert` sequence is a check-then-act race where two players can claim one name simultaneously; keying on the ID removes it for free.

**One document per player per board.** Personal-best becomes a compare inside a transaction rather than delete-then-insert, and the dedup is structural instead of a cleanup job.

### Security Rules

```
leaderboard, sentinels   read: true    write: false
players, sessions, claims read: false  write: false
```

Every write goes through Cloud Functions using the Admin SDK, which bypasses rules. The client has **no** write path to the database, even holding the entire public config. This is stronger than the Supabase setup, where the public anon key could invoke the `submit_score` RPC directly.

Board reads go straight to Firestore from the client SDK — no function hop, so the leaderboard stays fast and cheap. Both queries are single-field sorts, which Firestore indexes automatically; **no composite indexes required**.

### Cloud Functions (all callable, all `enforceAppCheck: true`)

| Function | Replaces | Signature |
|---|---|---|
| `registerKey` | `register-key` + reclaim | `(name, publicKeyJwk, code?) → {registered, reason?, inheritedScore?}` |
| `checkName` | `check_name` RPC | `(name) → {available, claimable?}` |
| `startSession` | `start_session` RPC | `() → {sessionId}` |
| `submitScore` | `submit-score` | `(name, score, level, accuracy, sessionId, signature?) → {inserted, reason?}` |
| `submitSentinel` | `submit-sentinel` | `(name, survivalSeconds, sessionId, signature?) → {inserted, reason?}` |

`signature` is required when the player's `players` doc has a `publicKey`, and omitted for guests, who are authenticated by Auth UID + App Check instead. The canonical signed payload format is unchanged — `JSON.stringify` of sorted keys — so [src/identity.js](../../../src/identity.js) needs no modification.

**Guests never call `registerKey`.** A `Guest_XXXX` player's `players` doc is created lazily by `submitScore`/`submitSentinel` on first submission, with `guest: true`, `publicKey: null`, and the submitting UID. Subsequent submissions under that name must come from the same UID, which is what lets a guest beat their own personal best. Score caps, session checks, and the client-side top-20 gate all apply to guests unchanged.

`sessions.expiresAt` is computed server-side inside `startSession` as `now + 4h` — it is a concrete `Timestamp`, not a `serverTimestamp` sentinel, because TTL policies require a materialized value.

## Anti-cheat

### Ported 1:1

| Check | Today | Lands in |
|---|---|---|
| level 1–10, accuracy 0–100, score > 0 | submit-score gate 1 | `submitScore` |
| per-level score cap (8k → 270k) | submit-score gate 2 | `submitScore`, same table |
| ECDSA P-256 signature verify | submit-score gate 3 | same, Node `crypto.subtle` |
| submitted key == registered key | submit-score gate 4 | `players/{nameLower}.publicKey` |
| session exists / unused / `(level-1)*60+30` | submit-score gate 5 | `sessions/{id}`, same formula |
| personal-best only | delete + insert | **transaction** |
| name 1–20 chars, valid P-256 key | register-key | `registerKey` |
| name taken, including legacy rows | register-key + check_name | doc-ID create, atomic |
| 10 sessions/hour rate limit | start_session, per IP | `startSession`, **per UID** |
| 4-hour session purge | start_session | Firestore TTL policy |
| sentinel bounds, sig, session, best-only | submit-sentinel | `submitSentinel` |

### Fixed in transit

- **Lost-score race.** [supabase/functions/submit-score/index.ts:128-139](../../../supabase/functions/submit-score/index.ts#L128-L139) deletes the old row then inserts the new one. If the insert fails, the player's score is gone. A Firestore transaction makes it atomic.
- **CGNAT false positives.** Per-IP rate limiting punishes legitimate players — Indian mobile carriers share one IP across many users. Per-UID is stricter against attackers and kinder to real players.

### New — no Supabase equivalent

1. **App Check.** Today anyone can `curl` the Edge Functions with the public anon key. With `enforceAppCheck: true`, requests without a valid attestation token are rejected before function code runs. reCAPTCHA Enterprise on web; **Play Integrity** once the TWA ships, which attests the app binary is unmodified.
2. **Session↔UID binding.** The session must belong to the same authenticated UID that submits. Supabase only compared IP, and only on the legacy path.
3. **Server timestamps.** `startedAt` is written by Google's clock — a client cannot backdate a session to fake elapsed time.
4. **App Check replay protection.** Optional `consume: true` on the submit callables makes attestation tokens single-use.
5. **The legacy IP path disappears.** Guests currently fall back to the IP-based `submit_score` RPC. Guests now get an anonymous Auth UID, so there is no weaker path at all. `Guest_XXXX` naming and the client-side top-20 gate are unchanged.

**Known limitation:** none of this stops a player editing the JS in their own browser and submitting a plausible-but-fake score slowly. App Check attests the app *instance*, not client code integrity, on web. The Play Store TWA build will be genuinely harder to cheat.

## Identity continuity

### The problem

Browser storage is origin-scoped. Moving from `devansh06.github.io` to `moon-defender.web.app` means every returning player arrives with no `localStorage` name and no IndexedDB keypair.

This cannot be solved by copying data. [src/identity.js:70](../../../src/identity.js#L70) generates the keypair with `extractable: false` — the private key can never be exported by anyone, including the player. It stays on the old origin and dies there.

Server-side identity is unaffected: `players/sam` will hold sam's exact public key from the CSV. Only the client's proof-of-ownership is lost.

### Resolution

- **9 legacy names — open, first-come-first-served.** They have no cryptographic owner, so the first player to register one takes it. **The name carries its score.** The reclaim UI must display what is being claimed (`Claiming kilimanner — 34610, Level 10`) so it is never silent, and every claim is written to `claims/` for audit and manual reversal.
- **3 key-holder names — claim code required.** A generator script writes `claimCodeHash` onto those three `players` docs and prints the plaintext codes once, for the owner to distribute out-of-band. `registerKey` accepts an optional `code`; the name binds to the player's new keypair and UID on redemption.

`registerKey` resolution order against an existing `players/{nameLower}`:

1. `publicKey != null` → `name_taken`
2. `claimRequired == true` → valid `code` required, else `claim_code_required`
3. otherwise (legacy, open) → claim freely

Codes are stored hashed so a Firestore read leak does not reveal them. Format: 8 characters, Crockford base32, ambiguous characters excluded.

**Accepted risk:** an impersonator could claim `kilimanner` and inherit the #1 score of 34610. Raised and accepted; the `claims/` audit log is the mitigation.

### Long term

Anonymous Auth can be **upgraded** to a Google account without changing the UID. Once linked, identity survives reinstalls, new devices, and cleared storage — something the keypair design fundamentally cannot do. Not in this migration; it is the recommended immediate follow-up, and it is what makes any future origin change harmless.

## Firebase Console setup

1. **Create project** — name `moon-defender`, **Google Analytics ON**.
2. **Upgrade to Blaze** — ⚙️ → Usage and billing → Modify plan. **Set a $1 budget alert.**
3. **Firestore** — Build → Firestore Database → Create → **Standard edition** → **Production mode** → location **`asia-south1`**. ⚠️ Location is **permanent**.

   Standard, not Enterprise: Standard carries the no-cost daily quota (50k reads / 20k writes / 1 GiB) this plan depends on, and auto-creates the single-field indexes both board queries need. Enterprise creates **no** automatic indexes, bills on byte-tranche units with no confirmed free allowance, and charges separately for real-time updates. Its advantages — MongoDB compatibility, Pipeline operations, 5× throughput — are irrelevant to twelve documents and two sorted queries. Standard → Enterprise is a documented migration path, so this is also the reversible choice.
4. **Authentication** — Build → Authentication → Sign-in method → **Anonymous** → Enable.
5. **Register Web app** — Add app → Web → nickname "Moon Defender Web" → tick "Also set up Firebase Hosting". Copy `firebaseConfig` into [src/config.js](../../../src/config.js).
6. **App Check** — register the Web app with **reCAPTCHA Enterprise**. Create the key in Google Cloud Console → reCAPTCHA Enterprise → Create key → *Website* → domains `moon-defender.web.app` **and** `localhost`. Paste the site key into App Check. **Leave enforcement OFF** until real traffic is verified passing.
7. **Session TTL** — Firestore → TTL policies → collection `sessions`, field `expiresAt`.
8. **Service account key** — ⚙️ → Project settings → Service accounts → Generate new private key. Used locally by the import script. Gitignored, never committed.

## Migration procedure

**Export.** `leaderboard` and `sentinel_scores` are pulled over the public REST API to `migration/export/*.json`. `player_identities.csv` is supplied by the owner (already received). Folder is gitignored.

**Import.** `migration/import-to-firestore.js`, run once with `firebase-admin`:

- dedup 18 → 12, case-insensitive, best score per name
- 3 crypto players → `players` doc with their public key, `claimRequired: true`
- 9 legacy players → `players` doc, `legacy: true`, `publicKey: null`
- `leaderboard` docs for all 12, IPs dropped
- idempotent — safe to re-run

**Claim codes.** `migration/generate-claim-codes.js` writes `claimCodeHash` to the 3 docs and prints plaintext codes once.

**Cutover.** Because `main` and `supabase-legacy` are separate branches serving separate hosts, there is no risky in-place flip: `main` is the Firebase version from its first commit, and nothing reaches live players until they are pointed at the new URL. Sequence is deploy rules + functions + hosting → import → smoke-test a real game on `.web.app` and verify the document lands → then share the new URL. App Check moves to enforce mode after a week of clean monitoring.

### Branch strategy

**Verified 2026-08-13:** GitHub Pages serves the repo **root of `main`**. `origin` had exactly one branch, there are no Actions workflows, and the live site returns the Supabase `config.js` byte-for-byte. Any Firebase code merged to `main` would therefore reach live players immediately.

The two hosts are decoupled by branch, and this must happen **before** the first Firebase commit lands on `main`:

| Branch | Serves | Backend |
|---|---|---|
| `supabase-legacy` | GitHub Pages (`devansh06.github.io/MoonDefender/`) | Supabase, frozen |
| `main` | Firebase Hosting (`moon-defender.web.app`) | Firebase |

**Step 0 (done):** `supabase-legacy` created from `origin/main` at `30ed6f5` — the exact live commit.

**Step 1 (owner, manual):** Repo → Settings → Pages → Source: *Deploy from a branch* → Branch `supabase-legacy` / `(root)` → Save. Content is identical, so a successful switch is visually indistinguishable.

`supabase-legacy` is then frozen — no further commits. It keeps existing players running on Supabase until that project pauses, giving an unlimited-length rollback window rather than a two-week one.

**Retiring it.** Once the Firebase version is proven and players have moved, `supabase-legacy`'s `index.html` is replaced with a redirect to `https://moon-defender.web.app`. It is not deleted: deleting strands returning players on a dead URL with no signpost, and leaving it *playable* is worse still, since scores written there go to an abandoned database and are silently lost. A redirect is the only safe end state.

**Rollback.** The old URL keeps working the entire time — `supabase-legacy` on GitHub Pages is never modified. Rolling back means simply continuing to point players at `devansh06.github.io/MoonDefender/` instead of the new URL. No revert, no redeploy, no data risk. This holds until `supabase-legacy` is converted to a redirect, which is the point of no return; do it only once the Firebase version is proven.

## Repo changes

| File | Change |
|---|---|
| [src/config.js](../../../src/config.js) | Supabase URL/key → `firebaseConfig` |
| [src/leaderboard.js](../../../src/leaderboard.js) | Rewritten against Firebase SDK; **all exported signatures unchanged** |
| `src/auth.js` | New — anonymous sign-in, App Check init |
| [src/identity.js](../../../src/identity.js) | Unchanged |
| [src/main.js](../../../src/main.js) | Await auth ready before `startSession`; reclaim UI in the name modal |
| [index.html](../../../index.html) | Claim-code field + "claiming X — score" confirmation in the name modal |
| [sw.js](../../../sw.js) | Add `src/auth.js` to `ASSETS` |
| `functions/` | New — 5 callables, own `package.json` |
| `firestore.rules`, `firebase.json`, `.firebaserc` | New |
| `migration/` | New; `migration/export/` and service-account key gitignored |
| `supabase/` | Deleted from `main` — preserved on `supabase-legacy` |
| `supabase-legacy` branch | Created and frozen; Pages source switched to it. Later becomes a redirect |
| [CLAUDE.md](../../../CLAUDE.md) | Backend section rewritten |

**No build step is introduced.** Firebase ships ESM builds on gstatic, so client modules keep using bare `import` statements. `package.json` exists only inside `functions/`, which deploys separately.

## Out of scope

- Google account linking (recommended next)
- Analytics SDK wiring and custom events
- Play Store TWA packaging and `assetlinks.json`
- Play Integrity App Check provider (needs the Android app to exist first)
- Self-hosting the Firebase SDK for full offline PWA parity

## Open risks

| Risk | Mitigation |
|---|---|
| Legacy name impersonation | Accepted by owner; `claims/` audit log allows reversal |
| Firestore region is permanent | Explicitly called out in step 3 |
| App Check enforced too early locks out real players | Ship unenforced, monitor a week, then enforce |
| Blaze surprise bill | $1 budget alert; usage is far inside free tier |
| Firebase SDK loaded from gstatic is not precached | Leaderboard already fails gracefully offline; game itself stays playable |
