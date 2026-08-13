# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

Moon Defender: a browser game (installable PWA) where the player deflects/blasts incoming rocks away from Earth using an orbiting Moon and satellite. Vanilla JS + HTML5 canvas, ES modules loaded directly by the browser — no framework, no build step, no bundler. The client has no `package.json`; `functions/`, `migration/` and `firestore-tests/` each have their own and deploy separately.

## Running it locally

Static site — serve the repo root with any static file server and open `index.html`, e.g.:

```
python -m http.server 8080
```

There's no build step — edit a file in `src/` and reload the page.

Backend, via the Firebase emulator suite:

```
firebase emulators:start
```

Tests:

```
cd functions        && npm test              # unit, no emulator needed
cd functions        && npm run test:integration
cd firestore-tests  && npm test              # security rules
cd migration        && npm test              # dedup logic
```

**Gotcha:** `sw.js` (the service worker) hardcodes a list of files to precache in its `ASSETS` array. If you add a new `src/*.js` module, add it there too or it won't be available offline/installed-PWA.

**Gotcha:** the emulator requires **JDK 21+**. `firebase-tools` refuses to start on older Java.

## Architecture

### Client (`src/*.js`)

- **`state.js`** — the single global `state` object (all mutable game state: rocks, projectiles, score, damage, weapons, etc.), plus `els` (cached DOM element refs) and shared `canvas`/`ctx`/`shell`. Every other module imports from here rather than owning private state. When adding a feature, add fields to `state` rather than introducing a new store.
- **`main.js`** — entry point. Wires up all button/DOM event listeners, runs the game loop (`frame()` → `update(dt)` / `draw()` / `updateHud()` via `requestAnimationFrame`), handles level/hazard scheduling, the end-game leaderboard-submission flow, the name modal, preferences, and Endless Siege. This is the largest file and the one most features touch.
- **`world.js`** — viewport resize/scaling (`resize()`), Earth/Moon/satellite geometry and orbits, Earth texture loading, and damage application (maps rock impacts to lat/lon so they can be attributed to a country for the post-game impact map).
- **`physics.js`** — two-body gravity (Earth + Moon) pulling on rocks, rock-rock collision resolution, and the line/segment-vs-circle geometry used for deflector/blaster targeting and line-of-sight checks.
- **`rocks.js`** — rock spawning (`normal`, `comet`, `armored`, `magnetic`, `healing`, `boss` types), splitting on hit, Starnet destroy/deflect resolution, and scoring when a rock is cleared.
- **`weapons.js`** — firing (`shoot()` auto-selects deflector vs. blaster based on whether the Moon blocks line-of-sight), blaster projectile homing, Starnet AOE activation, and auto-attack targeting modes (`auto`/`special`/`closest`/`damage`/`fastest`).
- **`hazards.js`** — timed hazard events (meteor shower, solar flare, rogue moon, gravity surge) that toggle multipliers on `state`.
- **`render.js`** — all canvas drawing; `draw()` is the single per-frame entry point.
- **`hud.js`** — syncs HUD text and weapon-button enabled/active state from `state`.
- **`tutorial.js`** — scripted, step-driven tutorial sequences (combat tutorial, rock-types tutorial), gated by `state.tutorialMode`.
- **`mission-control.js`** — the typewriter-effect dialogue bubble; supports a small `**bold**` / `{#color:text}` markup subset.
- **`identity.js`** — per-device ECDSA P-256 keypair stored in IndexedDB; signs score payloads for the leaderboard. The private key never leaves the browser.
- **`leaderboard.js`** — all backend calls: board fetches (direct Firestore reads) and the callable-backed name checks, session start, registration and score/sentinel submission.
- **`firebase.js`** — lazily loads the Firebase SDK and initializes App Check. See the gotcha under Backend before changing how it imports.
- **`auth.js`** — anonymous sign-in, plus Google account linking so a callsign survives a device change.
- **`config.js`** — Firebase web config + reCAPTCHA site key. Intentionally public (see below).
- **`constants.js`** / **`utils.js`** — tunable numbers and small math helpers (`clamp`, `rand`, `norm`, etc.).

`index.html` defines every screen (start menu, tutorials, name modal, preferences, exit-confirm dialog, end screen, Endless Siege choice, etc.) as a `display:none`-by-default `.overlay` div, shown/hidden by toggling a `show` class from `main.js`. There's no router or templating — just direct DOM class toggling.

### Backend (`functions/`, `firestore.rules`)

Firebase — Firestore (Standard edition, `asia-south1`) plus Cloud Functions v2, deployed with `firebase deploy`. Migrated from Supabase in August 2026; the old backend lives on the frozen `supabase-legacy` branch.

- **`firestore.rules`** — deny-all writes, public read on `leaderboard` and `sentinels` only. The client has **no** write path to the database; every write goes through a callable using the Admin SDK, which bypasses rules.
- **`functions/lib/`** — pure, unit-tested modules: name validation (including Firestore doc-ID safety), score caps, ECDSA verification, claim codes, and player authorization.
- **`functions/handlers/`** — six callables, all enforcing App Check: `checkName`, `startSession`, `registerKey`, `rotateKey`, `submitScore`, `submitSentinel`.
- **`migration/`** — one-shot scripts from the Supabase migration; kept for reference.

**Data model:** the document ID *is* the lowercased player name (`players/{nameLower}`, `leaderboard/{nameLower}`), which makes name uniqueness atomic and personal-best dedup structural rather than a cleanup job.

**Identity:** three layers. An anonymous Firebase Auth UID owns every session and identifies guests; a per-device ECDSA keypair signs submissions from registered players; App Check attests that the caller is a genuine app instance. `authorizePlayer` accepts *either* a matching owner UID or a valid signature — the UID path is what lets a Google-linked player submit from a new device where the keypair is absent.

**Anti-cheat:** per-level score caps, session timing (`(level-1)*60+30` seconds minimum), single-use sessions bound to the submitting UID, per-UID rate limiting, and transactional personal-best updates.

**Gotcha:** the Firebase SDK is loaded with a lazy dynamic `import()` in `src/firebase.js`, never a static import. `firebase-firestore.js` pulls `firebase-app.js` from an absolute gstatic URL, so it cannot be precached by the service worker — a static import would make the module graph fail offline and break the whole game, not just the leaderboard.

## Docs

- `docs/FIREBASE-SETUP.md` — the console steps the project owner must perform by hand.
- `docs/superpowers/specs/` — dated feature design docs written during brainstorming, before implementation.
- `docs/superpowers/plans/` — dated implementation plans for larger changes.

Check these before starting non-trivial work — there may already be a design or plan on file for it.

## Things worth knowing

- Mobile/tablet is a first-class target, not an afterthought: layout uses `dvh` units and `touch-action: none`, and `main.js` has deliberate anti-ghost-tap handling (every button requires press-and-release on the same element, single-finger only) and blocks multi-touch browser gestures (pinch-zoom, long-press context menu) during gameplay.
- The Firebase config in `config.js` is meant to be public — every web Firebase app ships it. The actual authorization boundary is server-side: Security Rules deny all client writes, and Cloud Functions hold the privilege via the Admin SDK. The service account key that *would* be dangerous is gitignored and never committed.
