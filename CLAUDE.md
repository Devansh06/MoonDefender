# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

Moon Defender: a browser game (installable PWA) where the player deflects/blasts incoming rocks away from Earth using an orbiting Moon and satellite. Vanilla JS + HTML5 canvas, ES modules loaded directly by the browser — no framework, no build step, no bundler, no test suite, no `package.json`.

## Running it locally

Static site — serve the repo root with any static file server and open `index.html`, e.g.:

```
python -m http.server 8080
```

There is no lint or test command. There's no build step either — edit a file in `src/` and reload the page.

**Gotcha:** `sw.js` (the service worker) hardcodes a list of files to precache in its `ASSETS` array. If you add a new `src/*.js` module, add it there too or it won't be available offline/installed-PWA.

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
- **`leaderboard.js`** — all Supabase calls: fetching boards, name-availability checks, session start, and score/sentinel submission.
- **`config.js`** — Supabase project URL + anon key. Intentionally public (see below).
- **`constants.js`** / **`utils.js`** — tunable numbers and small math helpers (`clamp`, `rand`, `norm`, etc.).

`index.html` defines every screen (start menu, tutorials, name modal, preferences, exit-confirm dialog, end screen, Endless Siege choice, etc.) as a `display:none`-by-default `.overlay` div, shown/hidden by toggling a `show` class from `main.js`. There's no router or templating — just direct DOM class toggling.

### Backend (`supabase/`)

Deployed separately (Supabase Postgres + Deno Edge Functions) — not run locally as part of this repo, but the source lives here:

- **`schema.sql`** — full schema plus Postgres RPC functions (`start_session`, `check_name`, and the legacy `submit_score`). Idempotent — safe to re-run in the Supabase SQL editor.
- **`functions/register-key`, `functions/submit-score`, `functions/submit-sentinel`** — Deno Edge Functions; the current write path. Each verifies an ECDSA signature server-side before writing, using the service role key (the client-side anon key has no direct table write access — RLS blocks it).

`leaderboard.js`'s `submitScore()` has two parallel paths: the cryptographic Edge Function path (used once a player has a registered identity) and a legacy Postgres-RPC fallback for players without one (triggered when `signPayload()` throws `no_identity`), which takes a raw IP address instead of a signature. Anti-cheat covers per-level score caps, session-timing checks (`game_sessions`: minimum elapsed time before a score at a given level is plausible), and one-row-per-identity personal-best dedup (a new submission only replaces the stored row if it beats it).

## Docs

- `docs/superpowers/specs/` — dated feature design docs written during brainstorming, before implementation.
- `docs/superpowers/plans/` — dated implementation plans for larger changes.

Check these before starting non-trivial work — there may already be a design or plan on file for it.

## Things worth knowing

- Mobile/tablet is a first-class target, not an afterthought: layout uses `dvh` units and `touch-action: none`, and `main.js` has deliberate anti-ghost-tap handling (every button requires press-and-release on the same element, single-finger only) and blocks multi-touch browser gestures (pinch-zoom, long-press context menu) during gameplay.
- The Supabase anon key in `config.js` is meant to be public — it's a publishable key with no write access on its own. The actual authorization boundary is server-side (Postgres RLS + Edge Functions holding the service role key, which lives only as a Supabase environment variable and is never checked into this repo).
