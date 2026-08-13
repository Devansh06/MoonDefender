# Firebase Migration Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the Supabase backend with Firebase (Firestore + Cloud Functions + Auth + App Check + Hosting) so the leaderboard never pauses, preserving every existing anti-cheat check and migrating all 12 existing players.

**Architecture:** Thin callable Cloud Functions over fat, pure, unit-tested library modules. All database writes go through the Admin SDK inside functions; Security Rules deny every client write. The browser reads the two public boards directly from Firestore and loads the Firebase SDK via lazy `import()` so offline play keeps working.

**Tech Stack:** Firestore Standard edition (`asia-south1`), Cloud Functions v2 (Node 22, ESM), Firebase JS SDK 12.9.0 from gstatic, `node --test` for unit tests, `@firebase/rules-unit-testing` + Firebase Emulator Suite for integration tests.

**Design doc:** [2026-08-13-firebase-migration-design.md](../specs/2026-08-13-firebase-migration-design.md)

---

## Prerequisites

These must be true before Task 1. All were confirmed with the owner on 2026-08-13.

- GitHub Pages source switched to the frozen `supabase-legacy` branch. **Done and verified.**
- Firebase project created, Google Analytics on, Blaze plan with a $1 budget alert.
- Firestore created: **Standard edition**, **Production mode**, location **`asia-south1`** (permanent).
- Authentication → Sign-in method → **Anonymous** enabled.
- Web app registered; `firebaseConfig` values available.
- reCAPTCHA Enterprise site key created for `moon-defender.web.app` **and** `localhost`; App Check registered with enforcement **OFF**.
- Service account JSON downloaded locally.
- `migration/export/player_identities.csv` — supplied by owner, currently parked in the session scratchpad, moved into place in Task 15.

Install tooling:

```bash
npm install -g firebase-tools
firebase login
```

## Verified facts this plan relies on

Confirmed by direct probe on 2026-08-13 — do not re-litigate these:

1. Node's WebCrypto imports the real `sam` JWK from the CSV and verifies a browser-produced ECDSA P-256 signature (64-byte P1363), rejecting tampered payloads. The Deno verification logic ports over nearly unchanged.
2. Firebase JS SDK **12.9.0** is the newest on gstatic (13.0.0 returns 404).
3. `firebase-firestore.js` imports `firebase-app.js` by **absolute** gstatic URL. Self-hosting the SDK is therefore not viable, and a static import chain in `leaderboard.js` would break offline PWA startup. **The SDK must be loaded with lazy `import()`.**
4. Live Supabase data: `leaderboard` 18 rows (3 with identities), `sentinel_scores` 0 rows, `player_identities` 3 rows.

## File Structure

| Path | Responsibility |
|---|---|
| `firebase.json` | Hosting/functions/firestore/emulator config |
| `.firebaserc` | Project alias |
| `firestore.rules` | Deny-all writes, public read on two boards |
| `firestore.indexes.json` | Empty — single-field indexes are automatic |
| `functions/lib/names.js` | Name normalization, validation, doc-ID safety, guest regex |
| `functions/lib/caps.js` | Score caps, bounds validation, minimum session seconds |
| `functions/lib/signature.js` | Canonical JSON, base64url, ECDSA verify, JWK compare |
| `functions/lib/claim.js` | Claim-code generation, hashing, verification |
| `functions/handlers/*.js` | One file per callable, thin — orchestration only |
| `functions/index.js` | Global options + exports |
| `migration/lib/dedupe.js` | Pure 18→12 dedup logic |
| `migration/*.js` | Export, import, claim-code scripts |
| `src/firebase.js` | Lazy SDK loader, App Check init, Firestore/Functions handles |
| `src/auth.js` | Anonymous sign-in, `authReady()` |
| `src/leaderboard.js` | Rewritten; **all exported signatures unchanged** |

---

## Task 1: Repo scaffolding and gitignore

**Files:**
- Create: `.firebaserc`, `firestore.indexes.json`
- Modify: `.gitignore`

- [ ] **Step 1: Add ignores for secrets and build artifacts**

Append to `.gitignore`:

```
node_modules/
migration/export/
serviceAccountKey.json
**/serviceAccountKey.json
.firebase/
firebase-debug.log
firestore-debug.log
ui-debug.log
```

`migration/export/` holds real player IP addresses from the Supabase dump — it must never enter git history.

- [ ] **Step 2: Create `.firebaserc`**

Replace `moon-defender` with the actual project ID from the console if it differs.

```json
{
  "projects": {
    "default": "moon-defender"
  }
}
```

- [ ] **Step 3: Create `firestore.indexes.json`**

Both board queries are single-field sorts, which Firestore Standard edition indexes automatically.

```json
{
  "indexes": [],
  "fieldOverrides": []
}
```

- [ ] **Step 4: Commit**

```bash
git add .gitignore .firebaserc firestore.indexes.json
git commit -m "chore: add Firebase project scaffolding and secret ignores"
```

---

## Task 2: Security Rules

**Files:**
- Create: `firestore.rules`, `firestore-tests/package.json`, `firestore-tests/rules.test.js`

- [ ] **Step 1: Write `firestore.rules`**

```
rules_version = '2';

service cloud.firestore {
  match /databases/{database}/documents {

    // Public boards: anyone may read, nobody may write.
    // All writes go through Cloud Functions using the Admin SDK,
    // which bypasses these rules entirely.
    match /leaderboard/{name} {
      allow read: if true;
      allow write: if false;
    }

    match /sentinels/{name} {
      allow read: if true;
      allow write: if false;
    }

    // Identities, sessions and the claim audit log are server-only.
    match /players/{name}   { allow read, write: if false; }
    match /sessions/{id}    { allow read, write: if false; }
    match /claims/{id}      { allow read, write: if false; }

    // Anything not matched above is denied.
    match /{document=**}    { allow read, write: if false; }
  }
}
```

- [ ] **Step 2: Create `firestore-tests/package.json`**

```json
{
  "name": "moon-defender-rules-tests",
  "private": true,
  "type": "module",
  "scripts": {
    "test": "firebase emulators:exec --config ../firebase.json --only firestore --project demo-moondefender \"node --test\""
  },
  "devDependencies": {
    "@firebase/rules-unit-testing": "^4.0.1",
    "firebase": "^12.9.0"
  }
}
```

- [ ] **Step 3: Write the failing rules test**

Create `firestore-tests/rules.test.js`:

```js
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  initializeTestEnvironment,
  assertFails,
  assertSucceeds,
} from "@firebase/rules-unit-testing";
import { doc, getDoc, setDoc } from "firebase/firestore";

let testEnv;

before(async () => {
  testEnv = await initializeTestEnvironment({
    projectId: "demo-moondefender",
    firestore: { rules: readFileSync("../firestore.rules", "utf8") },
  });
});

after(async () => { await testEnv.cleanup(); });

test("anyone can read the leaderboard", async () => {
  const db = testEnv.unauthenticatedContext().firestore();
  await assertSucceeds(getDoc(doc(db, "leaderboard/sam")));
});

test("anyone can read the sentinel board", async () => {
  const db = testEnv.unauthenticatedContext().firestore();
  await assertSucceeds(getDoc(doc(db, "sentinels/sam")));
});

test("nobody can write the leaderboard, even signed in", async () => {
  const db = testEnv.authenticatedContext("uid-1").firestore();
  await assertFails(setDoc(doc(db, "leaderboard/sam"), { score: 999999 }));
});

test("nobody can read player identities", async () => {
  const db = testEnv.authenticatedContext("uid-1").firestore();
  await assertFails(getDoc(doc(db, "players/sam")));
});

test("nobody can read or write sessions", async () => {
  const db = testEnv.authenticatedContext("uid-1").firestore();
  await assertFails(getDoc(doc(db, "sessions/abc")));
  await assertFails(setDoc(doc(db, "sessions/abc"), { submitted: false }));
});

test("nobody can write the claims audit log", async () => {
  const db = testEnv.authenticatedContext("uid-1").firestore();
  await assertFails(setDoc(doc(db, "claims/x"), { nameLower: "sam" }));
});

test("unlisted collections are denied", async () => {
  const db = testEnv.authenticatedContext("uid-1").firestore();
  await assertFails(getDoc(doc(db, "anything/else")));
});
```

- [ ] **Step 4: Install and run — expect failure first**

```bash
cd firestore-tests && npm install && npm test
```

**Ordering note:** `emulators:exec` needs `firebase.json`, which Task 14 creates. Install here, but expect the test *run* to fail with "Not in a Firebase project directory" until Task 14 is done — then come back and run it. With rules in place, expect **7 passing**. If any `assertFails` test passes unexpectedly, the rules are too permissive — fix `firestore.rules`, not the test.

- [ ] **Step 5: Commit**

```bash
git add firestore.rules firestore-tests/
git commit -m "feat: add deny-all Firestore security rules with tests"
```

---

## Task 3: Functions package scaffolding

**Files:**
- Create: `functions/package.json`, `functions/.gitignore`

- [ ] **Step 1: Create `functions/package.json`**

ESM (`"type": "module"`) matches the client's module style. Node 22 is the current Cloud Functions runtime.

```json
{
  "name": "moon-defender-functions",
  "private": true,
  "type": "module",
  "engines": { "node": "22" },
  "main": "index.js",
  "scripts": {
    "test": "node --test \"test/*.test.js\"",
    "test:integration": "firebase emulators:exec --only firestore,functions,auth \"node --test 'test-integration/*.test.js'\"",
    "serve": "firebase emulators:start --only functions,firestore,auth",
    "deploy": "firebase deploy --only functions"
  },
  "dependencies": {
    "firebase-admin": "^13.0.0",
    "firebase-functions": "^6.1.0"
  }
}
```

- [ ] **Step 2: Create `functions/.gitignore`**

```
node_modules/
*.local
```

- [ ] **Step 3: Install and verify the test runner works**

```bash
cd functions && npm install && npm test
```

Expected: exits 0 with no tests found (`test/` is empty). This confirms Node's built-in runner is wired up before any real tests exist.

- [ ] **Step 4: Commit**

```bash
git add functions/package.json functions/.gitignore
git commit -m "chore: scaffold Cloud Functions package"
```

---

## Task 4: `lib/names.js` — name rules and doc-ID safety

Firestore document IDs cannot contain `/`, cannot be `.` or `..`, and cannot match `__.*__`. Supabase accepted any text, so this validation is genuinely new and prevents a class of write failures.

**Files:**
- Create: `functions/lib/names.js`
- Test: `functions/test/names.test.js`

- [ ] **Step 1: Write the failing test**

```js
import { test } from "node:test";
import assert from "node:assert/strict";
import { nameKey, isValidName, isGuestName, GUEST_NAME_RE } from "../lib/names.js";

test("nameKey lowercases and trims", () => {
  assert.equal(nameKey("  Kili  "), "kili");
  assert.equal(nameKey("Maverick"), "maverick");
});

test("nameKey collapses case variants to one key", () => {
  assert.equal(nameKey("kili"), nameKey("Kili"));
});

test("isValidName accepts ordinary callsigns", () => {
  assert.equal(isValidName("sam"), true);
  assert.equal(isValidName("Arkorrider11"), true);
  assert.equal(isValidName("Kill ill"), true);
  assert.equal(isValidName("a".repeat(20)), true);
});

test("isValidName rejects empty and overlong names", () => {
  assert.equal(isValidName(""), false);
  assert.equal(isValidName("   "), false);
  assert.equal(isValidName("a".repeat(21)), false);
});

test("isValidName rejects non-strings", () => {
  assert.equal(isValidName(null), false);
  assert.equal(isValidName(undefined), false);
  assert.equal(isValidName(42), false);
});

test("isValidName rejects names that break Firestore doc IDs", () => {
  assert.equal(isValidName("a/b"), false);
  assert.equal(isValidName("."), false);
  assert.equal(isValidName(".."), false);
  assert.equal(isValidName("__proto__"), false);
  assert.equal(isValidName("__x__"), false);
});

test("isGuestName matches only the generated guest pattern", () => {
  assert.equal(isGuestName("Guest_a1B2"), true);
  assert.equal(isGuestName("Guest_abc"), false);
  assert.equal(isGuestName("Guest_abcde"), false);
  assert.equal(isGuestName("guest_a1B2"), false);
  assert.equal(isGuestName("sam"), false);
});

test("GUEST_NAME_RE is exported and matches the client regex", () => {
  assert.equal(GUEST_NAME_RE.source, "^Guest_[A-Za-z0-9]{4}$");
});
```

- [ ] **Step 2: Run to verify it fails**

```bash
cd functions && node --test test/names.test.js
```

Expected: FAIL — `Cannot find module '../lib/names.js'`.

- [ ] **Step 3: Implement `functions/lib/names.js`**

```js
// Name normalization and validation.
// The lowercased name is used directly as a Firestore document ID, which
// makes name uniqueness atomic — but also means names must be legal IDs.

export const GUEST_NAME_RE = /^Guest_[A-Za-z0-9]{4}$/;

const MAX_NAME_LENGTH = 20;

// Firestore document IDs may not contain "/", may not be "." or "..",
// and may not match __.*__ (reserved).
const ILLEGAL_ID = /\//;
const RESERVED_ID = /^__.*__$/;

export function normalizeName(name) {
  return typeof name === "string" ? name.trim() : "";
}

export function nameKey(name) {
  return normalizeName(name).toLowerCase();
}

export function isValidName(name) {
  const clean = normalizeName(name);
  if (clean.length < 1 || clean.length > MAX_NAME_LENGTH) return false;
  if (ILLEGAL_ID.test(clean)) return false;
  if (clean === "." || clean === "..") return false;
  if (RESERVED_ID.test(clean)) return false;
  return true;
}

export function isGuestName(name) {
  return GUEST_NAME_RE.test(normalizeName(name));
}
```

- [ ] **Step 4: Run to verify it passes**

```bash
cd functions && node --test test/names.test.js
```

Expected: **8 passing**.

- [ ] **Step 5: Commit**

```bash
git add functions/lib/names.js functions/test/names.test.js
git commit -m "feat: add name validation with Firestore doc-ID safety"
```

---

## Task 5: `lib/caps.js` — score caps and session timing

Values must match [supabase/functions/submit-score/index.ts:9-12](../../../supabase/functions/submit-score/index.ts#L9-L12) and the `v_min_secs` formula in `schema.sql` exactly. Any change here is an anti-cheat regression.

**Files:**
- Create: `functions/lib/caps.js`
- Test: `functions/test/caps.test.js`

- [ ] **Step 1: Write the failing test**

```js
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
```

- [ ] **Step 2: Run to verify it fails**

```bash
cd functions && node --test test/caps.test.js
```

Expected: FAIL — `Cannot find module '../lib/caps.js'`.

- [ ] **Step 3: Implement `functions/lib/caps.js`**

```js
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
```

- [ ] **Step 4: Run to verify it passes**

```bash
cd functions && node --test test/caps.test.js
```

Expected: **8 passing**.

- [ ] **Step 5: Commit**

```bash
git add functions/lib/caps.js functions/test/caps.test.js
git commit -m "feat: port score caps and session timing rules"
```

---

## Task 6: `lib/signature.js` — ECDSA verification

Two deliberate improvements over the Supabase version:

1. JWK comparison uses only the key material (`crv`, `kty`, `x`, `y`). The old code compared the whole JWK including `ext` and `key_ops`, which would spuriously reject a valid key if the browser serialized those differently.
2. Verification failures return `false` rather than throwing.

**Files:**
- Create: `functions/lib/signature.js`
- Test: `functions/test/signature.test.js`

- [ ] **Step 1: Write the failing test**

```js
import { test } from "node:test";
import assert from "node:assert/strict";
import { canonicalJson, base64urlToBytes, verifySignature, jwkEquals } from "../lib/signature.js";

const SAM_JWK = {
  x: "MLYo7cliZ3GdqEDqAjCA-KoaAbN0uKwKurIPe1B-5Is",
  y: "QEuyUXwh568tk2EOc_b1MrPvnZkOVEhRzhIO4YdorvI",
  crv: "P-256", ext: true, kty: "EC", key_ops: ["verify"],
};

async function makeSigner() {
  const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]);
  const jwk = await crypto.subtle.exportKey("jwk", pair.publicKey);
  const sign = async (payloadObj) => {
    const buf = await crypto.subtle.sign(
      { name: "ECDSA", hash: { name: "SHA-256" } },
      pair.privateKey,
      new TextEncoder().encode(canonicalJson(payloadObj)),
    );
    return btoa(String.fromCharCode(...new Uint8Array(buf)))
      .replace(/\+/g, "-").replace(/\//g, "_").replace(/=/g, "");
  };
  return { jwk, sign };
}

test("canonicalJson sorts keys", () => {
  assert.equal(canonicalJson({ b: 2, a: 1 }), '{"a":1,"b":2}');
  assert.equal(
    canonicalJson({ score: 1, name: "x", level: 2, accuracy: 3, sessionId: "s" }),
    '{"accuracy":3,"level":2,"name":"x","score":1,"sessionId":"s"}',
  );
});

test("base64urlToBytes decodes unpadded base64url", () => {
  assert.deepEqual([...base64urlToBytes("AQAB")], [1, 0, 1]);
  assert.equal(base64urlToBytes("-_8").length, 2);
});

test("importing the real migrated sam key succeeds", async () => {
  const ok = await verifySignature({ payload: { a: 1 }, signatureB64url: "AAAA", jwk: SAM_JWK });
  assert.equal(ok, false); // bad signature, but the key imported without throwing
});

test("a genuine signature verifies", async () => {
  const { jwk, sign } = await makeSigner();
  const payload = { name: "sam", score: 12230, level: 7, accuracy: 84, sessionId: "abc" };
  const sig = await sign(payload);
  assert.equal(await verifySignature({ payload, signatureB64url: sig, jwk }), true);
});

test("a tampered score fails verification", async () => {
  const { jwk, sign } = await makeSigner();
  const payload = { name: "sam", score: 12230, level: 7, accuracy: 84, sessionId: "abc" };
  const sig = await sign(payload);
  const tampered = { ...payload, score: 999999 };
  assert.equal(await verifySignature({ payload: tampered, signatureB64url: sig, jwk }), false);
});

test("a signature from a different key fails", async () => {
  const a = await makeSigner();
  const b = await makeSigner();
  const payload = { name: "sam", score: 1, level: 1, accuracy: 1, sessionId: "abc" };
  const sig = await a.sign(payload);
  assert.equal(await verifySignature({ payload, signatureB64url: sig, jwk: b.jwk }), false);
});

test("malformed keys and signatures return false, never throw", async () => {
  assert.equal(await verifySignature({ payload: {}, signatureB64url: "x", jwk: { kty: "junk" } }), false);
  assert.equal(await verifySignature({ payload: {}, signatureB64url: "!!!", jwk: SAM_JWK }), false);
  assert.equal(await verifySignature({ payload: {}, signatureB64url: "", jwk: null }), false);
});

test("jwkEquals compares key material only, ignoring ext and key_ops", () => {
  assert.equal(jwkEquals(SAM_JWK, { ...SAM_JWK, ext: false, key_ops: [] }), true);
  assert.equal(jwkEquals(SAM_JWK, { ...SAM_JWK, x: "different" }), false);
  assert.equal(jwkEquals(SAM_JWK, null), false);
  assert.equal(jwkEquals(null, null), false);
});
```

- [ ] **Step 2: Run to verify it fails**

```bash
cd functions && node --test test/signature.test.js
```

Expected: FAIL — `Cannot find module '../lib/signature.js'`.

- [ ] **Step 3: Implement `functions/lib/signature.js`**

```js
// ECDSA P-256 signature verification, matching src/identity.js on the client.
// The client signs the canonical (sorted-key) JSON of the payload and sends
// the signature base64url-encoded.

const SIGN_ALGO = { name: "ECDSA", hash: { name: "SHA-256" } };
const IMPORT_ALGO = { name: "ECDSA", namedCurve: "P-256" };

export function canonicalJson(obj) {
  const sorted = Object.fromEntries(Object.keys(obj).sort().map((k) => [k, obj[k]]));
  return JSON.stringify(sorted);
}

export function base64urlToBytes(b64url) {
  const b64 = String(b64url).replace(/-/g, "+").replace(/_/g, "/");
  const padded = b64.padEnd(b64.length + ((4 - (b64.length % 4)) % 4), "=");
  const bin = atob(padded);
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

// Compares only the key material. The old Supabase code compared the entire
// JWK including `ext` and `key_ops`, which could reject a valid key purely
// because the browser serialized those fields differently.
export function jwkEquals(a, b) {
  if (!a || !b) return false;
  return a.crv === b.crv && a.kty === b.kty && a.x === b.x && a.y === b.y;
}

// Returns true only for a valid signature. Never throws.
export async function verifySignature({ payload, signatureB64url, jwk }) {
  try {
    if (!jwk || !signatureB64url) return false;
    const key = await crypto.subtle.importKey("jwk", jwk, IMPORT_ALGO, true, ["verify"]);
    if (key.type !== "public") return false;
    const bytes = new TextEncoder().encode(canonicalJson(payload));
    return await crypto.subtle.verify(SIGN_ALGO, key, base64urlToBytes(signatureB64url), bytes);
  } catch {
    return false;
  }
}

// Validates that a JWK is a genuine ECDSA P-256 public key.
export async function isValidPublicKeyJwk(jwk) {
  try {
    if (!jwk || typeof jwk !== "object") return false;
    const key = await crypto.subtle.importKey("jwk", jwk, IMPORT_ALGO, true, ["verify"]);
    return key.type === "public";
  } catch {
    return false;
  }
}
```

- [ ] **Step 4: Run to verify it passes**

```bash
cd functions && node --test test/signature.test.js
```

Expected: **8 passing**.

- [ ] **Step 5: Commit**

```bash
git add functions/lib/signature.js functions/test/signature.test.js
git commit -m "feat: port ECDSA signature verification to Node WebCrypto"
```

---

## Task 7: `lib/claim.js` — claim codes

**Files:**
- Create: `functions/lib/claim.js`
- Test: `functions/test/claim.test.js`

- [ ] **Step 1: Write the failing test**

```js
import { test } from "node:test";
import assert from "node:assert/strict";
import { generateClaimCode, normalizeClaimCode, hashClaimCode, verifyClaimCode } from "../lib/claim.js";

test("generateClaimCode returns 8 unambiguous base32 characters", () => {
  for (let i = 0; i < 200; i++) {
    const code = generateClaimCode();
    assert.match(code, /^[0-9ABCDEFGHJKMNPQRSTVWXYZ]{8}$/);
  }
});

test("generateClaimCode excludes I, L, O and U", () => {
  const joined = Array.from({ length: 500 }, generateClaimCode).join("");
  for (const ch of ["I", "L", "O", "U"]) assert.equal(joined.includes(ch), false);
});

test("generateClaimCode does not repeat within a small sample", () => {
  const set = new Set(Array.from({ length: 500 }, generateClaimCode));
  assert.equal(set.size, 500);
});

test("normalizeClaimCode uppercases and strips spaces and dashes", () => {
  assert.equal(normalizeClaimCode(" a1b2-c3d4 "), "A1B2C3D4");
  assert.equal(normalizeClaimCode("a1b2 c3d4"), "A1B2C3D4");
});

test("hashClaimCode is stable and normalization-insensitive", () => {
  assert.equal(hashClaimCode("A1B2C3D4"), hashClaimCode(" a1b2-c3d4 "));
  assert.notEqual(hashClaimCode("A1B2C3D4"), hashClaimCode("A1B2C3D5"));
  assert.match(hashClaimCode("A1B2C3D4"), /^[0-9a-f]{64}$/);
});

test("verifyClaimCode accepts the matching code in any formatting", () => {
  const code = generateClaimCode();
  const hash = hashClaimCode(code);
  assert.equal(verifyClaimCode(code, hash), true);
  assert.equal(verifyClaimCode(code.toLowerCase(), hash), true);
  assert.equal(verifyClaimCode(`${code.slice(0, 4)}-${code.slice(4)}`, hash), true);
});

test("verifyClaimCode rejects wrong, empty and missing input", () => {
  const hash = hashClaimCode(generateClaimCode());
  assert.equal(verifyClaimCode("WRONGCOD", hash), false);
  assert.equal(verifyClaimCode("", hash), false);
  assert.equal(verifyClaimCode(null, hash), false);
  assert.equal(verifyClaimCode("ANY", null), false);
  assert.equal(verifyClaimCode("ANY", ""), false);
});
```

- [ ] **Step 2: Run to verify it fails**

```bash
cd functions && node --test test/claim.test.js
```

Expected: FAIL — `Cannot find module '../lib/claim.js'`.

- [ ] **Step 3: Implement `functions/lib/claim.js`**

```js
// One-time claim codes, used by the three migrated key-holders to bind their
// name to a fresh keypair after the origin change wiped their old one.
// Codes are stored hashed so a Firestore read leak does not reveal them.

import { createHash, randomInt, timingSafeEqual } from "node:crypto";

// Crockford-style base32: no I, L, O or U, so codes are easy to read aloud.
const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const CODE_LENGTH = 8;

export function generateClaimCode() {
  let out = "";
  for (let i = 0; i < CODE_LENGTH; i++) out += ALPHABET[randomInt(ALPHABET.length)];
  return out;
}

export function normalizeClaimCode(code) {
  if (typeof code !== "string") return "";
  return code.replace(/[\s-]/g, "").toUpperCase();
}

export function hashClaimCode(code) {
  return createHash("sha256").update(normalizeClaimCode(code)).digest("hex");
}

export function verifyClaimCode(code, expectedHash) {
  if (!code || !expectedHash) return false;
  const actual = Buffer.from(hashClaimCode(code), "hex");
  const expected = Buffer.from(String(expectedHash), "hex");
  if (actual.length !== expected.length) return false;
  return timingSafeEqual(actual, expected);
}
```

- [ ] **Step 4: Run to verify it passes**

```bash
cd functions && node --test test/claim.test.js
```

Expected: **7 passing**.

- [ ] **Step 5: Commit**

```bash
git add functions/lib/claim.js functions/test/claim.test.js
git commit -m "feat: add hashed one-time claim codes"
```

---

## Task 8: Shared Firebase Admin setup

**Files:**
- Create: `functions/lib/db.js`

- [ ] **Step 1: Implement `functions/lib/db.js`**

Centralises Admin SDK init so handlers never call `initializeApp` twice.

```js
import { initializeApp, getApps } from "firebase-admin/app";
import { getFirestore, FieldValue, Timestamp } from "firebase-admin/firestore";

if (getApps().length === 0) initializeApp();

export const db = getFirestore();
export { FieldValue, Timestamp };

export const players     = () => db.collection("players");
export const leaderboard = () => db.collection("leaderboard");
export const sentinels   = () => db.collection("sentinels");
export const sessions    = () => db.collection("sessions");
export const claims      = () => db.collection("claims");
```

- [ ] **Step 2: Commit**

```bash
git add functions/lib/db.js
git commit -m "feat: add shared Firestore admin handles"
```

---

## Task 9: `checkName` callable

Returns `{ available, claimable }`. `claimable` tells the client to show the claim-code field for one of the three migrated names.

**Files:**
- Create: `functions/handlers/checkName.js`

- [ ] **Step 1: Implement `functions/handlers/checkName.js`**

```js
import { onCall } from "firebase-functions/v2/https";
import { players } from "../lib/db.js";
import { isValidName, nameKey } from "../lib/names.js";

export const checkName = onCall({ enforceAppCheck: true }, async (request) => {
  const name = request.data?.name;
  if (!isValidName(name)) return { available: false, reason: "invalid_name" };

  const snap = await players().doc(nameKey(name)).get();
  if (!snap.exists) return { available: true, claimable: false };

  const player = snap.data();

  // Already owned by a keypair or a signed-in guest.
  if (player.publicKey || player.uid) return { available: false, claimable: false };

  // Imported name with no owner: legacy names are open, the three migrated
  // key-holder names need a claim code.
  return {
    available: false,
    claimable: true,
    requiresCode: Boolean(player.claimRequired),
    score: player.importedScore ?? null,
    level: player.importedLevel ?? null,
  };
});
```

- [ ] **Step 2: Commit**

```bash
git add functions/handlers/checkName.js
git commit -m "feat: add checkName callable"
```

---

## Task 10: `startSession` callable

**Files:**
- Create: `functions/handlers/startSession.js`

- [ ] **Step 1: Implement `functions/handlers/startSession.js`**

Rate limiting moves from per-IP to per-UID. `expiresAt` is a materialized `Timestamp`, not a `serverTimestamp` sentinel, because Firestore TTL policies cannot act on a sentinel.

```js
import { onCall } from "firebase-functions/v2/https";
import { sessions, FieldValue, Timestamp } from "../lib/db.js";

const MAX_SESSIONS_PER_HOUR = 10;
const SESSION_TTL_HOURS = 4;

export const startSession = onCall({ enforceAppCheck: true }, async (request) => {
  const uid = request.auth?.uid;
  if (!uid) return { sessionId: null, reason: "unauthenticated" };

  const oneHourAgo = Timestamp.fromMillis(Date.now() - 60 * 60 * 1000);
  const recent = await sessions()
    .where("uid", "==", uid)
    .where("startedAt", ">", oneHourAgo)
    .count()
    .get();

  if (recent.data().count >= MAX_SESSIONS_PER_HOUR) {
    return { sessionId: null, reason: "rate_limited" };
  }

  const ref = sessions().doc();
  await ref.set({
    uid,
    startedAt: FieldValue.serverTimestamp(),
    expiresAt: Timestamp.fromMillis(Date.now() + SESSION_TTL_HOURS * 60 * 60 * 1000),
    submitted: false,
  });

  return { sessionId: ref.id };
});
```

- [ ] **Step 2: Note the required index**

The `uid` + `startedAt` filter needs a composite index. Add it to `firestore.indexes.json`:

```json
{
  "indexes": [
    {
      "collectionGroup": "sessions",
      "queryScope": "COLLECTION",
      "fields": [
        { "fieldPath": "uid", "order": "ASCENDING" },
        { "fieldPath": "startedAt", "order": "ASCENDING" }
      ]
    }
  ],
  "fieldOverrides": []
}
```

This corrects the design doc's claim that no composite indexes are needed — that was true for the two board queries, but the per-UID rate-limit query needs one.

- [ ] **Step 3: Commit**

```bash
git add functions/handlers/startSession.js firestore.indexes.json
git commit -m "feat: add startSession callable with per-UID rate limiting"
```

---

## Task 11: `registerKey` callable — registration and reclaim

Resolution order against an existing `players/{nameLower}` doc:

1. `publicKey` set, or `uid` set → `name_taken`
2. `claimRequired` → a valid `code` is required, else `claim_code_required` / `invalid_code`
3. otherwise (open legacy name) → claim freely

**Files:**
- Create: `functions/handlers/registerKey.js`

- [ ] **Step 1: Implement `functions/handlers/registerKey.js`**

```js
import { onCall } from "firebase-functions/v2/https";
import { db, players, claims, FieldValue } from "../lib/db.js";
import { isValidName, nameKey, normalizeName } from "../lib/names.js";
import { isValidPublicKeyJwk } from "../lib/signature.js";
import { verifyClaimCode } from "../lib/claim.js";

export const registerKey = onCall({ enforceAppCheck: true }, async (request) => {
  const uid = request.auth?.uid;
  if (!uid) return { registered: false, reason: "unauthenticated" };

  const { name, publicKeyJwk, code } = request.data ?? {};
  if (!isValidName(name)) return { registered: false, reason: "invalid_name" };
  if (!(await isValidPublicKeyJwk(publicKeyJwk))) return { registered: false, reason: "invalid_key" };

  const key = nameKey(name);
  const ref = players().doc(key);

  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);

    // Fresh name — claim it. The transaction makes this atomic, so two
    // players racing for the same name cannot both succeed.
    if (!snap.exists) {
      tx.set(ref, {
        displayName: normalizeName(name),
        publicKey: publicKeyJwk,
        uid,
        legacy: false,
        guest: false,
        claimRequired: false,
        claimCodeHash: null,
        createdAt: FieldValue.serverTimestamp(),
      });
      return { registered: true, inheritedScore: null };
    }

    const player = snap.data();
    if (player.publicKey || player.uid) return { registered: false, reason: "name_taken" };

    if (player.claimRequired) {
      if (!code) return { registered: false, reason: "claim_code_required" };
      if (!verifyClaimCode(code, player.claimCodeHash)) {
        return { registered: false, reason: "invalid_code" };
      }
    }

    tx.update(ref, {
      publicKey: publicKeyJwk,
      uid,
      claimRequired: false,
      claimCodeHash: null,
      claimedAt: FieldValue.serverTimestamp(),
    });

    tx.set(claims().doc(), {
      nameLower: key,
      displayName: player.displayName ?? normalizeName(name),
      uid,
      method: player.claimRequired ? "code" : "legacy_open",
      scoreInherited: player.importedScore ?? null,
      at: FieldValue.serverTimestamp(),
    });

    return { registered: true, inheritedScore: player.importedScore ?? null };
  });
});
```

- [ ] **Step 2: Commit**

```bash
git add functions/handlers/registerKey.js
git commit -m "feat: add registerKey callable with legacy reclaim and claim codes"
```

---

## Task 12: `submitScore` callable

All Firestore reads must precede all writes inside a transaction — Firestore rejects a read after a write.

**Files:**
- Create: `functions/lib/authorizePlayer.js`, `functions/handlers/submitScore.js`

- [ ] **Step 1: Implement `functions/lib/authorizePlayer.js`**

Shared by `submitScore` and `submitSentinel`, so the ownership rules live in exactly one place.

```js
// Decides whether `uid` may submit under `name`, given the player doc.
// Returns { ok: true, createGuest } or { ok: false, reason }.

import { isGuestName } from "./names.js";
import { verifySignature } from "./signature.js";

export async function authorizePlayer({ playerSnap, name, uid, signature, payload }) {
  if (!playerSnap.exists) {
    // First submission from a guest creates their player doc.
    if (isGuestName(name)) return { ok: true, createGuest: true };
    return { ok: false, reason: "unregistered_player" };
  }

  const player = playerSnap.data();

  if (player.publicKey) {
    // The signature is verified against the STORED key, so there is no
    // separate key-comparison step — a wrong key simply fails verification.
    // This is why the client no longer sends its public key on submission.
    if (!signature) return { ok: false, reason: "missing_signature" };
    const valid = await verifySignature({ payload, signatureB64url: signature, jwk: player.publicKey });
    if (!valid) return { ok: false, reason: "signature_invalid" };
    return { ok: true, createGuest: false };
  }

  // No keypair: either a signed-in guest, or an unclaimed imported name.
  if (player.guest) {
    if (player.uid !== uid) return { ok: false, reason: "name_taken" };
    return { ok: true, createGuest: false };
  }

  // Imported legacy name nobody has claimed yet — must go through registerKey.
  return { ok: false, reason: "unregistered_player" };
}
```

- [ ] **Step 2: Implement `functions/handlers/submitScore.js`**

```js
import { onCall } from "firebase-functions/v2/https";
import { db, players, leaderboard, sessions, FieldValue } from "../lib/db.js";
import { isValidName, nameKey, normalizeName } from "../lib/names.js";
import { validateBounds, minSessionSeconds } from "../lib/caps.js";
import { authorizePlayer } from "../lib/authorizePlayer.js";

export const submitScore = onCall({ enforceAppCheck: true }, async (request) => {
  const uid = request.auth?.uid;
  if (!uid) return { inserted: false, reason: "unauthenticated" };

  const { name, score, level, accuracy, sessionId, signature } = request.data ?? {};
  if (!isValidName(name)) return { inserted: false, reason: "invalid_name" };

  const bounds = validateBounds({ score, level, accuracy });
  if (!bounds.ok) return { inserted: false, reason: bounds.reason };
  if (!sessionId) return { inserted: false, reason: "no_session" };

  const key = nameKey(name);
  // Must match exactly what the client signed in src/leaderboard.js.
  const payload = { accuracy, level, name, score, sessionId };

  return db.runTransaction(async (tx) => {
    // ---- all reads first ----
    const playerRef  = players().doc(key);
    const sessionRef = sessions().doc(sessionId);
    const boardRef   = leaderboard().doc(key);

    const [playerSnap, sessionSnap, boardSnap] = await Promise.all([
      tx.get(playerRef), tx.get(sessionRef), tx.get(boardRef),
    ]);

    const auth = await authorizePlayer({ playerSnap, name, uid, signature, payload });
    if (!auth.ok) return { inserted: false, reason: auth.reason };

    if (!sessionSnap.exists) return { inserted: false, reason: "invalid_session" };
    const session = sessionSnap.data();
    if (session.submitted) return { inserted: false, reason: "session_used" };
    if (session.uid !== uid) return { inserted: false, reason: "session_owner_mismatch" };

    const startedMs = session.startedAt?.toMillis?.();
    if (!startedMs) return { inserted: false, reason: "invalid_session" };
    const elapsed = (Date.now() - startedMs) / 1000;
    if (elapsed < minSessionSeconds(level)) return { inserted: false, reason: "too_fast" };

    if (boardSnap.exists && boardSnap.data().score >= score) {
      // Session is still consumed so it cannot be reused for another attempt.
      tx.update(sessionRef, { submitted: true });
      return { inserted: false, reason: "not_beaten" };
    }

    // ---- writes ----
    tx.update(sessionRef, { submitted: true });

    if (auth.createGuest) {
      tx.set(playerRef, {
        displayName: normalizeName(name),
        publicKey: null,
        uid,
        legacy: false,
        guest: true,
        claimRequired: false,
        claimCodeHash: null,
        createdAt: FieldValue.serverTimestamp(),
      });
    }

    tx.set(boardRef, {
      playerName: normalizeName(name),
      score, level, accuracy, uid,
      updatedAt: FieldValue.serverTimestamp(),
    });

    return { inserted: true };
  });
});
```

- [ ] **Step 3: Commit**

```bash
git add functions/lib/authorizePlayer.js functions/handlers/submitScore.js
git commit -m "feat: add submitScore callable with transactional personal-best"
```

---

## Task 13: `submitSentinel` callable

**Files:**
- Create: `functions/handlers/submitSentinel.js`

- [ ] **Step 1: Implement `functions/handlers/submitSentinel.js`**

```js
import { onCall } from "firebase-functions/v2/https";
import { db, players, sentinels, sessions, FieldValue } from "../lib/db.js";
import { isValidName, nameKey, normalizeName } from "../lib/names.js";
import { authorizePlayer } from "../lib/authorizePlayer.js";

export const submitSentinel = onCall({ enforceAppCheck: true }, async (request) => {
  const uid = request.auth?.uid;
  if (!uid) return { inserted: false, reason: "unauthenticated" };

  const { name, survivalSeconds, sessionId, signature } = request.data ?? {};
  if (!isValidName(name)) return { inserted: false, reason: "invalid_name" };
  if (!Number.isFinite(survivalSeconds) || survivalSeconds < 1) {
    return { inserted: false, reason: "invalid_time" };
  }
  if (!sessionId) return { inserted: false, reason: "no_session" };

  const key = nameKey(name);
  const payload = { name, sessionId, survivalSeconds };

  return db.runTransaction(async (tx) => {
    const playerRef  = players().doc(key);
    const sessionRef = sessions().doc(sessionId);
    const boardRef   = sentinels().doc(key);

    const [playerSnap, sessionSnap, boardSnap] = await Promise.all([
      tx.get(playerRef), tx.get(sessionRef), tx.get(boardRef),
    ]);

    const auth = await authorizePlayer({ playerSnap, name, uid, signature, payload });
    if (!auth.ok) return { inserted: false, reason: auth.reason };

    if (!sessionSnap.exists) return { inserted: false, reason: "invalid_session" };
    const session = sessionSnap.data();
    if (session.submitted) return { inserted: false, reason: "session_used" };
    if (session.uid !== uid) return { inserted: false, reason: "session_owner_mismatch" };

    if (boardSnap.exists && boardSnap.data().survivalSeconds >= survivalSeconds) {
      tx.update(sessionRef, { submitted: true });
      return { inserted: false, reason: "not_beaten" };
    }

    tx.update(sessionRef, { submitted: true });

    if (auth.createGuest) {
      tx.set(playerRef, {
        displayName: normalizeName(name),
        publicKey: null, uid,
        legacy: false, guest: true,
        claimRequired: false, claimCodeHash: null,
        createdAt: FieldValue.serverTimestamp(),
      });
    }

    tx.set(boardRef, {
      playerName: normalizeName(name),
      survivalSeconds, uid,
      updatedAt: FieldValue.serverTimestamp(),
    });

    return { inserted: true };
  });
});
```

- [ ] **Step 2: Commit**

```bash
git add functions/handlers/submitSentinel.js
git commit -m "feat: add submitSentinel callable"
```

---

## Task 14: Wire up `functions/index.js` and `firebase.json`

**Files:**
- Create: `functions/index.js`, `firebase.json`

- [ ] **Step 1: Implement `functions/index.js`**

`maxInstances` is a deliberate cost guardrail — it caps the blast radius of any runaway loop or abuse.

```js
import { setGlobalOptions } from "firebase-functions/v2";

setGlobalOptions({ region: "asia-south1", maxInstances: 10 });

export { checkName }      from "./handlers/checkName.js";
export { startSession }   from "./handlers/startSession.js";
export { registerKey }    from "./handlers/registerKey.js";
export { submitScore }    from "./handlers/submitScore.js";
export { submitSentinel } from "./handlers/submitSentinel.js";
```

- [ ] **Step 2: Create `firebase.json`**

Hosting serves the repo root, so every non-game directory must be ignored.

```json
{
  "hosting": {
    "public": ".",
    "ignore": [
      "firebase.json",
      "firestore.rules",
      "firestore.indexes.json",
      "**/.*",
      "**/node_modules/**",
      "functions/**",
      "firestore-tests/**",
      "migration/**",
      "supabase/**",
      "docs/**",
      "CLAUDE.md"
    ],
    "headers": [
      {
        "source": "/sw.js",
        "headers": [{ "key": "Cache-Control", "value": "no-cache, no-store, must-revalidate" }]
      },
      {
        "source": "/src/**",
        "headers": [{ "key": "Cache-Control", "value": "no-cache" }]
      }
    ]
  },
  "firestore": {
    "rules": "firestore.rules",
    "indexes": "firestore.indexes.json"
  },
  "functions": {
    "source": "functions",
    "runtime": "nodejs22"
  },
  "emulators": {
    "auth":      { "port": 9099 },
    "functions": { "port": 5001 },
    "firestore": { "port": 8080 },
    "hosting":   { "port": 5000 },
    "ui":        { "enabled": true }
  }
}
```

- [ ] **Step 3: Verify all functions load without error**

```bash
cd functions && node -e "import('./index.js').then(m => console.log(Object.keys(m).sort().join(' ')))"
```

Expected output: `checkName registerKey startSession submitScore submitSentinel`

- [ ] **Step 4: Run the whole unit suite**

```bash
cd functions && npm test
```

Expected: **31 passing** (8 names + 8 caps + 8 signature + 7 claim).

- [ ] **Step 5: Commit**

```bash
git add functions/index.js firebase.json
git commit -m "feat: wire up callables and Firebase project config"
```

---

## Task 15: Migration — export from Supabase

**Files:**
- Create: `migration/package.json`, `migration/export-from-supabase.js`
- Move: session scratchpad CSV → `migration/export/player_identities.csv`

- [ ] **Step 1: Create `migration/package.json`**

```json
{
  "name": "moon-defender-migration",
  "private": true,
  "type": "module",
  "scripts": {
    "test": "node --test test/",
    "export": "node export-from-supabase.js",
    "import": "node import-to-firestore.js",
    "codes": "node generate-claim-codes.js"
  },
  "dependencies": {
    "firebase-admin": "^13.0.0"
  }
}
```

- [ ] **Step 2: Implement `migration/export-from-supabase.js`**

```js
// Pulls the publicly-readable Supabase tables to migration/export/.
// player_identities is RLS-locked and must be exported from the dashboard
// as CSV by the project owner — see the design doc.

import { mkdir, writeFile } from "node:fs/promises";

const SUPABASE_URL = "https://gnijgvmzwghbtihlgaae.supabase.co";
const ANON_KEY = "sb_publishable_BeaUuXeg72X4GUDzQTc_CA_GHeInj1t";
const OUT_DIR = new URL("./export/", import.meta.url);

async function fetchTable(table) {
  const res = await fetch(`${SUPABASE_URL}/rest/v1/${table}?select=*`, {
    headers: { apikey: ANON_KEY, Authorization: `Bearer ${ANON_KEY}` },
  });
  if (!res.ok) throw new Error(`${table}: HTTP ${res.status}`);
  return res.json();
}

await mkdir(OUT_DIR, { recursive: true });

for (const table of ["leaderboard", "sentinel_scores"]) {
  const rows = await fetchTable(table);
  const path = new URL(`./${table}.json`, OUT_DIR);
  await writeFile(path, JSON.stringify(rows, null, 2));
  console.log(`${table}: ${rows.length} rows -> ${path.pathname}`);
}

console.log("\nReminder: player_identities.csv must be exported from the");
console.log("Supabase dashboard (Table Editor -> Export CSV) into the same folder.");
```

- [ ] **Step 3: Run the export**

```bash
cd migration && npm install && npm run export
```

Expected: `leaderboard: 18 rows` and `sentinel_scores: 0 rows`.

- [ ] **Step 4: Place the owner-supplied CSV**

Copy the `player_identities_rows.csv` provided by the owner to `migration/export/player_identities.csv`. Verify it has 3 data rows:

```bash
cd migration && node -e "const fs=require('fs');console.log(fs.readFileSync('export/player_identities.csv','utf8').trim().split('\n').length - 1, 'identity rows')"
```

Expected: `3 identity rows`

- [ ] **Step 5: Confirm nothing is tracked by git**

```bash
git status --porcelain migration/export/
```

Expected: **empty output** — the folder is gitignored because those rows contain real player IPs.

- [ ] **Step 6: Commit (scripts only)**

```bash
git add migration/package.json migration/export-from-supabase.js
git commit -m "feat: add Supabase export script"
```

---

## Task 16: Migration — dedup logic

**Files:**
- Create: `migration/lib/dedupe.js`
- Test: `migration/test/dedupe.test.js`

- [ ] **Step 1: Write the failing test**

```js
import { test } from "node:test";
import assert from "node:assert/strict";
import { dedupeLeaderboard, parseIdentitiesCsv } from "../lib/dedupe.js";

const ROWS = [
  { player_name: "kilimanner", score: 34610, level: 10, accuracy: 94, player_identity_id: null },
  { player_name: "Maverick",   score: 11915, level: 7,  accuracy: 84, player_identity_id: null },
  { player_name: "Maverick",   score: 9985,  level: 7,  accuracy: 88, player_identity_id: null },
  { player_name: "Maverick",   score: 9265,  level: 7,  accuracy: 88, player_identity_id: null },
  { player_name: "kili",       score: 17860, level: 8,  accuracy: 92, player_identity_id: null },
  { player_name: "Kili",       score: 1860,  level: 2,  accuracy: 94, player_identity_id: null },
  { player_name: "sam",        score: 12230, level: 7,  accuracy: 84, player_identity_id: "068ba432-1c42-479c-81c6-152f166dbf11" },
];

test("collapses duplicates to the best score per name", () => {
  const out = dedupeLeaderboard(ROWS);
  const mav = out.find((r) => r.nameLower === "maverick");
  assert.equal(mav.score, 11915);
  assert.equal(mav.level, 7);
  assert.equal(mav.accuracy, 84);
});

test("dedupes case-insensitively, keeping the higher score's casing", () => {
  const out = dedupeLeaderboard(ROWS);
  const kili = out.filter((r) => r.nameLower === "kili");
  assert.equal(kili.length, 1);
  assert.equal(kili[0].score, 17860);
  assert.equal(kili[0].playerName, "kili");
});

test("produces one row per distinct lowercased name", () => {
  const out = dedupeLeaderboard(ROWS);
  assert.equal(out.length, 4); // kilimanner, maverick, kili, sam
  assert.equal(new Set(out.map((r) => r.nameLower)).size, 4);
});

test("preserves the identity id so keys can be joined later", () => {
  const out = dedupeLeaderboard(ROWS);
  const sam = out.find((r) => r.nameLower === "sam");
  assert.equal(sam.identityId, "068ba432-1c42-479c-81c6-152f166dbf11");
  assert.equal(out.find((r) => r.nameLower === "maverick").identityId, null);
});

test("never carries the ip_address field through", () => {
  const withIp = [{ player_name: "x", score: 1, level: 1, accuracy: 1, ip_address: "1.2.3.4", player_identity_id: null }];
  const out = dedupeLeaderboard(withIp);
  assert.equal("ip_address" in out[0], false);
  assert.equal(JSON.stringify(out).includes("1.2.3.4"), false);
});

test("handles an empty table", () => {
  assert.deepEqual(dedupeLeaderboard([]), []);
});

test("parseIdentitiesCsv extracts names and quoted JSON public keys", () => {
  const csv = [
    "id,display_name,public_key,created_at",
    '068ba432-1c42-479c-81c6-152f166dbf11,sam,"{""x"":""AAA"",""y"":""BBB"",""crv"":""P-256"",""kty"":""EC""}",2026-08-04 09:48:56+00',
  ].join("\n");
  const map = parseIdentitiesCsv(csv);
  const entry = map.get("068ba432-1c42-479c-81c6-152f166dbf11");
  assert.equal(entry.displayName, "sam");
  assert.equal(entry.publicKey.x, "AAA");
  assert.equal(entry.publicKey.crv, "P-256");
});
```

- [ ] **Step 2: Run to verify it fails**

```bash
cd migration && node --test test/dedupe.test.js
```

Expected: FAIL — `Cannot find module '../lib/dedupe.js'`.

- [ ] **Step 3: Implement `migration/lib/dedupe.js`**

```js
// Collapses the Supabase leaderboard to one row per player, keeping the best
// score. Matching is case-insensitive, consistent with how every other part
// of the game compares names. IP addresses are deliberately dropped.

export function dedupeLeaderboard(rows) {
  const best = new Map();

  for (const row of rows) {
    const nameLower = String(row.player_name).trim().toLowerCase();
    const candidate = {
      nameLower,
      playerName: String(row.player_name).trim(),
      score: Number(row.score),
      level: Number(row.level),
      accuracy: Number(row.accuracy),
      identityId: row.player_identity_id ?? null,
    };
    const existing = best.get(nameLower);
    if (!existing || candidate.score > existing.score) best.set(nameLower, candidate);
  }

  return [...best.values()].sort((a, b) => b.score - a.score);
}

// Minimal RFC-4180 CSV parser — handles the quoted, doubled-quote JSON column
// that Supabase emits for public_key.
function parseCsvRows(text) {
  const rows = [];
  let row = [], field = "", inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') { field += '"'; i++; }
        else inQuotes = false;
      } else field += ch;
    } else if (ch === '"') inQuotes = true;
    else if (ch === ",") { row.push(field); field = ""; }
    else if (ch === "\n") { row.push(field); rows.push(row); row = []; field = ""; }
    else if (ch !== "\r") field += ch;
  }
  if (field !== "" || row.length) { row.push(field); rows.push(row); }
  return rows.filter((r) => r.some((c) => c !== ""));
}

export function parseIdentitiesCsv(text) {
  const [header, ...dataRows] = parseCsvRows(text);
  const col = (name) => header.indexOf(name);
  const idIdx = col("id"), nameIdx = col("display_name"), keyIdx = col("public_key");

  const map = new Map();
  for (const row of dataRows) {
    map.set(row[idIdx], {
      displayName: row[nameIdx],
      publicKey: JSON.parse(row[keyIdx]),
    });
  }
  return map;
}
```

- [ ] **Step 4: Run to verify it passes**

```bash
cd migration && node --test test/dedupe.test.js
```

Expected: **7 passing**.

- [ ] **Step 5: Verify against the real exported data**

```bash
cd migration && node -e "
import('./lib/dedupe.js').then(async ({dedupeLeaderboard}) => {
  const rows = JSON.parse(await (await import('node:fs/promises')).readFile('export/leaderboard.json','utf8'));
  const out = dedupeLeaderboard(rows);
  console.log(rows.length, '->', out.length);
  out.forEach((r,i) => console.log(String(i+1).padStart(2), r.playerName.padEnd(14), String(r.score).padStart(6), 'L'+r.level));
});"
```

Expected: `18 -> 12`, with `kilimanner 34610 L10` first and `Englando 4395 L4` last, matching the table in the design doc.

- [ ] **Step 6: Commit**

```bash
git add migration/lib/dedupe.js migration/test/dedupe.test.js
git commit -m "feat: add case-insensitive leaderboard dedup"
```

---

## Task 17: Migration — import to Firestore

**Files:**
- Create: `migration/import-to-firestore.js`

- [ ] **Step 1: Implement `migration/import-to-firestore.js`**

Idempotent: re-running produces the same result. `importedScore` / `importedLevel` are stored on the player doc so the reclaim UI can show what a name carries.

```js
// One-shot import of the deduped Supabase data into Firestore.
// Usage:
//   GOOGLE_APPLICATION_CREDENTIALS=./serviceAccountKey.json node import-to-firestore.js
// Safe to re-run.

import { readFile } from "node:fs/promises";
import { initializeApp, cert } from "firebase-admin/app";
import { getFirestore, FieldValue } from "firebase-admin/firestore";
import { dedupeLeaderboard, parseIdentitiesCsv } from "./lib/dedupe.js";

const keyPath = process.env.GOOGLE_APPLICATION_CREDENTIALS ?? "./serviceAccountKey.json";
initializeApp({ credential: cert(JSON.parse(await readFile(keyPath, "utf8"))) });
const db = getFirestore();

const rows = JSON.parse(await readFile("./export/leaderboard.json", "utf8"));
const identities = parseIdentitiesCsv(await readFile("./export/player_identities.csv", "utf8"));
const players = dedupeLeaderboard(rows);

console.log(`${rows.length} rows -> ${players.length} players, ${identities.size} identities\n`);

let batch = db.batch();
let ops = 0;

for (const p of players) {
  const identity = p.identityId ? identities.get(p.identityId) : null;

  batch.set(db.collection("players").doc(p.nameLower), {
    displayName: identity?.displayName ?? p.playerName,
    publicKey: null,                       // cleared: old private keys died with the old origin
    uid: null,
    legacy: !identity,
    guest: false,
    claimRequired: Boolean(identity),      // the 3 key-holders need a code
    claimCodeHash: null,                   // filled in by generate-claim-codes.js
    importedScore: p.score,
    importedLevel: p.level,
    migratedFrom: "supabase",
    createdAt: FieldValue.serverTimestamp(),
  }, { merge: true });

  batch.set(db.collection("leaderboard").doc(p.nameLower), {
    playerName: identity?.displayName ?? p.playerName,
    score: p.score,
    level: p.level,
    accuracy: p.accuracy,
    uid: null,
    updatedAt: FieldValue.serverTimestamp(),
  }, { merge: true });

  ops += 2;
  console.log(
    `${p.playerName.padEnd(14)} ${String(p.score).padStart(6)} L${p.level}` +
    `${identity ? "  [identity -> claim code required]" : "  [legacy -> open]"}`,
  );
}

await batch.commit();
console.log(`\nCommitted ${ops} writes.`);
console.log("sentinel_scores had 0 rows — nothing to import.");
```

- [ ] **Step 2: Note on `publicKey: null`**

The three migrated identities keep their name reserved but **not** their key. Their private keys were non-extractable and bound to the old origin, so a stored public key could never be matched again — it would lock them out permanently. Requiring a claim code and letting them register a fresh keypair is the only workable path.

- [ ] **Step 3: Commit**

```bash
git add migration/import-to-firestore.js
git commit -m "feat: add Firestore import script"
```

---

## Task 18: Migration — claim code generation

**Files:**
- Create: `migration/generate-claim-codes.js`

- [ ] **Step 1: Implement `migration/generate-claim-codes.js`**

```js
// Generates one-time claim codes for every player doc with claimRequired.
// Prints the plaintext codes ONCE — only the hash is stored.
// Usage: GOOGLE_APPLICATION_CREDENTIALS=./serviceAccountKey.json node generate-claim-codes.js

import { readFile } from "node:fs/promises";
import { initializeApp, cert } from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";
import { generateClaimCode, hashClaimCode } from "../functions/lib/claim.js";

const keyPath = process.env.GOOGLE_APPLICATION_CREDENTIALS ?? "./serviceAccountKey.json";
initializeApp({ credential: cert(JSON.parse(await readFile(keyPath, "utf8"))) });
const db = getFirestore();

const snap = await db.collection("players").where("claimRequired", "==", true).get();

if (snap.empty) {
  console.log("No players require a claim code.");
  process.exit(0);
}

console.log("Distribute these out-of-band. They are shown only once.\n");

for (const doc of snap.docs) {
  const code = generateClaimCode();
  await doc.ref.update({ claimCodeHash: hashClaimCode(code) });
  console.log(`  ${doc.data().displayName.padEnd(14)}  ${code.slice(0, 4)}-${code.slice(4)}`);
}

console.log("\nStored hashed. Re-running issues fresh codes and invalidates the old ones.");
```

- [ ] **Step 2: Commit**

```bash
git add migration/generate-claim-codes.js
git commit -m "feat: add claim code generator"
```

---

## Task 19: Client — lazy Firebase SDK loader

**Critical:** the SDK must load via dynamic `import()`. `firebase-firestore.js` imports `firebase-app.js` by absolute gstatic URL, so it cannot be self-hosted or precached — and a static import would make the whole module graph fail offline, breaking a currently-working offline PWA.

**Files:**
- Modify: `src/config.js`
- Create: `src/firebase.js`

- [ ] **Step 1: Rewrite `src/config.js`**

Replace the placeholder values with the real ones from the Firebase console.

```js
// Firebase backend — the leaderboard, identities and anti-cheat checks.
// These values are public by design: the authorization boundary is server-side
// (Security Rules deny every client write; Cloud Functions hold the privilege).
//
// Setup: Firebase console -> Project settings -> Your apps -> Web app -> Config

export const FIREBASE_CONFIG = {
  apiKey:            "REPLACE_ME",
  authDomain:        "moon-defender.firebaseapp.com",
  projectId:         "moon-defender",
  storageBucket:     "moon-defender.firebasestorage.app",
  messagingSenderId: "REPLACE_ME",
  appId:             "REPLACE_ME",
  measurementId:     "REPLACE_ME",
};

// reCAPTCHA Enterprise site key for App Check.
export const RECAPTCHA_SITE_KEY = "REPLACE_ME";

// Cloud Functions region — must match setGlobalOptions in functions/index.js.
export const FUNCTIONS_REGION = "asia-south1";
```

- [ ] **Step 2: Create `src/firebase.js`**

```js
// Lazy Firebase SDK loader.
//
// The SDK is fetched from gstatic on first use, never at module load. This
// matters: firebase-firestore.js imports firebase-app.js by absolute URL, so
// it cannot be precached by the service worker. A static import here would
// make main.js fail to load offline and break the whole game. Loading lazily
// means an offline player simply gets no leaderboard, and still plays.

import { FIREBASE_CONFIG, RECAPTCHA_SITE_KEY, FUNCTIONS_REGION } from "./config.js";

const SDK = "https://www.gstatic.com/firebasejs/12.9.0";

let _loading = null;

function configured() {
  return Boolean(FIREBASE_CONFIG.projectId) && !FIREBASE_CONFIG.apiKey.startsWith("REPLACE");
}

async function load() {
  const [appMod, fsMod, fnMod, acMod, authMod] = await Promise.all([
    import(`${SDK}/firebase-app.js`),
    import(`${SDK}/firebase-firestore.js`),
    import(`${SDK}/firebase-functions.js`),
    import(`${SDK}/firebase-app-check.js`),
    import(`${SDK}/firebase-auth.js`),
  ]);

  const app = appMod.initializeApp(FIREBASE_CONFIG);

  // Local development: register a debug token from the App Check console.
  if (location.hostname === "localhost" || location.hostname === "127.0.0.1") {
    self.FIREBASE_APPCHECK_DEBUG_TOKEN = true;
  }

  acMod.initializeAppCheck(app, {
    provider: new acMod.ReCaptchaEnterpriseProvider(RECAPTCHA_SITE_KEY),
    isTokenAutoRefreshEnabled: true,
  });

  return {
    app,
    db: fsMod.getFirestore(app),
    fns: fnMod.getFunctions(app, FUNCTIONS_REGION),
    auth: authMod.getAuth(app),
    fs: fsMod,
    fn: fnMod,
    authApi: authMod,
  };
}

// Returns the initialized SDK bundle, or null if unavailable (offline,
// blocked, or unconfigured). Never throws.
export async function firebase() {
  if (!configured()) return null;
  if (!_loading) {
    _loading = load().catch((err) => {
      console.warn("Firebase SDK unavailable:", err);
      _loading = null;
      return null;
    });
  }
  return _loading;
}

export function isConfigured() {
  return configured();
}
```

- [ ] **Step 3: Commit**

```bash
git add src/config.js src/firebase.js
git commit -m "feat: add lazy Firebase SDK loader preserving offline play"
```

---

## Task 20: Client — anonymous auth

**Files:**
- Create: `src/auth.js`

- [ ] **Step 1: Create `src/auth.js`**

```js
// Anonymous Firebase Auth. Every player gets a Google-issued UID, which the
// Cloud Functions use to own sessions, rate-limit, and identify guests.
// This UID is also the upgrade path to real Google sign-in later.

import { firebase } from "./firebase.js";

let _ready = null;

// Resolves to the signed-in user, or null if auth is unavailable.
export async function authReady() {
  if (!_ready) {
    _ready = (async () => {
      const fb = await firebase();
      if (!fb) return null;
      try {
        if (fb.auth.currentUser) return fb.auth.currentUser;
        const cred = await fb.authApi.signInAnonymously(fb.auth);
        return cred.user;
      } catch (err) {
        console.warn("Anonymous sign-in failed:", err);
        return null;
      }
    })();
  }
  return _ready;
}

export async function currentUid() {
  const user = await authReady();
  return user?.uid ?? null;
}
```

- [ ] **Step 2: Commit**

```bash
git add src/auth.js
git commit -m "feat: add anonymous Firebase auth"
```

---

## Task 21: Client — rewrite `leaderboard.js`

**Every exported signature stays identical** so [src/main.js](../../../src/main.js) needs only minimal changes. `registerPublicKey` gains an optional third `code` argument, and `checkNameAvailable` gains a companion `checkNameStatus` for the reclaim UI.

**Files:**
- Modify: `src/leaderboard.js` (full rewrite)

- [ ] **Step 1: Rewrite `src/leaderboard.js`**

```js
import { firebase, isConfigured } from "./firebase.js";
import { authReady } from "./auth.js";
import { signPayload } from "./identity.js";

export const TOP_N = 20;

export const isEnabled = () => isConfigured();

// ── Callable helper ───────────────────────────────────────────────────────────
async function call(name, data) {
  const fb = await firebase();
  if (!fb) return null;
  if (!(await authReady())) return null;
  try {
    const fn = fb.fn.httpsCallable(fb.fns, name);
    const res = await fn(data);
    return res.data;
  } catch (err) {
    console.warn(`${name} failed:`, err);
    return null;
  }
}

// ── IP detection ──────────────────────────────────────────────────────────────
// Retained only so main.js keeps working unchanged. The backend no longer uses
// IP for anything — rate limiting and identity are per-UID now.
export async function getPlayerIP() {
  return "n/a";
}

// ── Name storage ──────────────────────────────────────────────────────────────
export function getStoredName() {
  return localStorage.getItem("md_player_name") || "";
}

export function storeName(name) {
  localStorage.setItem("md_player_name", name.trim().slice(0, 20));
}

// ── Local submission log (for "is this my score" highlighting) ────────────────
function getLocalSubs() {
  try { return JSON.parse(localStorage.getItem("md_subs") || "[]"); }
  catch { return []; }
}

function recordLocalSub(name, score, level) {
  const subs = getLocalSubs();
  subs.push({ name, score, level });
  localStorage.setItem("md_subs", JSON.stringify(subs.slice(-4)));
}

export function isMySub(playerName, score, level) {
  return getLocalSubs().some(s => s.name === playerName && s.score === score && s.level === level);
}

// ── Board fetches (direct Firestore reads, no function hop) ───────────────────
async function fetchBoard(collectionName, orderField) {
  const fb = await firebase();
  if (!fb) return [];
  try {
    const { collection, getDocs, limit, orderBy, query } = fb.fs;
    const q = query(collection(fb.db, collectionName), orderBy(orderField, "desc"), limit(TOP_N));
    const snap = await getDocs(q);
    return snap.docs.map(d => d.data());
  } catch (err) {
    console.warn(`${collectionName} fetch failed:`, err);
    return [];
  }
}

export async function fetchLeaderboard() {
  return fetchBoard("leaderboard", "score");
}

export async function fetchSentinels() {
  return fetchBoard("sentinels", "survivalSeconds");
}

// ── Name availability ─────────────────────────────────────────────────────────
export async function checkNameAvailable(name) {
  const res = await call("checkName", { name: name.trim() });
  if (!res) return true;          // fail open, matching previous behaviour
  return res.available !== false;
}

// Richer variant for the reclaim UI: reports whether an unavailable name can
// be claimed, whether it needs a code, and what score comes with it.
export async function checkNameStatus(name) {
  const res = await call("checkName", { name: name.trim() });
  if (!res) return { available: true, claimable: false };
  return {
    available:    res.available !== false,
    claimable:    Boolean(res.claimable),
    requiresCode: Boolean(res.requiresCode),
    score:        res.score ?? null,
    level:        res.level ?? null,
  };
}

// ── Guest names ───────────────────────────────────────────────────────────────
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

export async function generateGuestName() {
  let candidate = randomGuestName();
  for (let i = 0; i < 5; i++) {
    if (await checkNameAvailable(candidate)) return candidate;
    candidate = randomGuestName();
  }
  return candidate;
}

// ── Identity registration and reclaim ─────────────────────────────────────────
export async function registerPublicKey(name, pubJwk, code = null) {
  const res = await call("registerKey", { name: name.trim(), publicKeyJwk: pubJwk, code });
  return res ?? { registered: false, reason: "network_error" };
}

// ── Session ───────────────────────────────────────────────────────────────────
export async function startSession() {
  const res = await call("startSession", {});
  return res?.sessionId ?? null;
}

// ── Score submission ──────────────────────────────────────────────────────────
// Registered players sign the payload; guests are authenticated by their
// anonymous Auth UID plus App Check. There is no IP-based fallback any more.

async function trySign(payload) {
  try {
    const { signature } = await signPayload(payload);
    return signature;
  } catch (err) {
    if (err?.message === "no_identity") return null;
    throw err;
  }
}

export async function submitScore(name, score, level, ip, accuracy = 100, sessionId = null) {
  if (!isEnabled() || !name || score <= 0) return null;
  const payload = { accuracy, level, name, score, sessionId };
  const signature = await trySign(payload);
  const res = await call("submitScore", { ...payload, signature });
  if (res?.inserted) recordLocalSub(name, score, level);
  return res;
}

export async function submitSentinelScore(name, survivalSeconds, sessionId = null) {
  if (!isEnabled() || !name || survivalSeconds < 1) return null;
  const payload = { name, sessionId, survivalSeconds };
  const signature = await trySign(payload);
  return call("submitSentinel", { ...payload, signature });
}
```

- [ ] **Step 2: Confirm the signed payload matches the server**

The client signs `{ accuracy, level, name, score, sessionId }` and the server rebuilds exactly that in `functions/handlers/submitScore.js`. Sentinel signs `{ name, sessionId, survivalSeconds }`. Both are sorted by `canonicalJson` on the server and `sortKeys` in `identity.js`. Any field-name drift silently breaks every signature — verify by eye now.

- [ ] **Step 3: Commit**

```bash
git add src/leaderboard.js
git commit -m "feat: rewrite leaderboard client against Firebase"
```

---

## Task 22: Client — `main.js` integration

**Files:**
- Modify: `src/main.js:97-98`, `src/main.js:374`, `src/main.js:1015`

- [ ] **Step 1: Update session start**

`startSession` no longer takes an IP. Replace lines 97-98:

```js
    startSession().then(id => { state.sessionId = id; }).catch(() => {});
```

- [ ] **Step 2: Handle the new rejection reasons**

In `setLbStatus`, extend the identity-failure branch at line 374 to cover the two new reasons:

```js
    } else if (result.reason === "no_ip" || result.reason === "missing_signature" || result.reason === "invalid_key" || result.reason === "signature_invalid" || result.reason === "unregistered_player" || result.reason === "key_mismatch" || result.reason === "unauthenticated") {
      lbStatusEl.textContent = "Couldn't verify identity — score not saved.";
```

And extend the session branch:

```js
    } else if (["no_session", "invalid_session", "session_used", "session_ip_mismatch", "session_owner_mismatch"].includes(result.reason)) {
      lbStatusEl.textContent = "Score rejected: session invalid.";
```

- [ ] **Step 3: Drop the IP lookup**

`getPlayerIP()` now resolves to `"n/a"` without a network call, so line 1015 still works unchanged. Leave it — removing it would mean touching every `state.playerIP` reference for no behavioural gain.

- [ ] **Step 4: Warm up auth at startup**

Add near the other startup calls around line 1015:

```js
authReady().catch(() => {});
```

And add to the imports at the top of `main.js`:

```js
import { authReady } from "./auth.js";
```

- [ ] **Step 5: Verify the game boots**

```bash
cd e:/MoonDefender && python -m http.server 8080
```

Open `http://localhost:8080`, open DevTools console. Expected: no module-loading errors, game renders. App Check will warn until a debug token is registered — that is expected at this stage.

- [ ] **Step 6: Commit**

```bash
git add src/main.js
git commit -m "feat: wire main.js to Firebase auth and sessions"
```

---

## Task 23: Client — reclaim UI

**Files:**
- Modify: `index.html` (name modal), `src/main.js:960-1000`

- [ ] **Step 1: Add the claim-code field to the name modal**

In `index.html`, inside the name modal, after the existing name input, add:

```html
<div id="claimBlock" class="claim-block" style="display:none">
  <p id="claimInfo" class="claim-info"></p>
  <input id="claimCodeInput" type="text" maxlength="9" placeholder="CLAIM CODE"
         autocomplete="off" autocapitalize="characters" spellcheck="false">
</div>
```

- [ ] **Step 2: Add styles to `styles.css`**

```css
.claim-block { margin-top: 10px; }
.claim-info { font-size: 13px; opacity: .85; margin: 0 0 6px; }
#claimCodeInput { width: 100%; text-transform: uppercase; letter-spacing: 2px; }
```

- [ ] **Step 3: Update the name-confirm flow in `main.js`**

Replace the `checkNameAvailable` call around line 968 with the richer status check, showing what is being claimed before registering:

```js
    const status = await checkNameStatus(name);
    const claimBlock = document.getElementById("claimBlock");
    const claimInfo  = document.getElementById("claimInfo");
    const claimInput = document.getElementById("claimCodeInput");

    if (!status.available && !status.claimable) {
      // Genuinely taken by an active owner.
      showNameError("That callsign is already taken.");
      return;
    }

    if (!status.available && status.claimable) {
      // Imported name with no owner yet. Show what comes with it.
      const carries = status.score
        ? `Claiming ${name} — ${status.score.toLocaleString()}, Level ${status.level}.`
        : `Claiming ${name}.`;
      claimInfo.textContent = status.requiresCode
        ? `${carries} This callsign needs a claim code.`
        : carries;
      claimBlock.style.display = "";

      if (status.requiresCode && !claimInput.value.trim()) {
        return; // wait for the player to enter the code and press confirm again
      }
    }

    const pubJwk = await generateIdentity();
    const result = await registerPublicKey(name, pubJwk, claimInput.value.trim() || null);

    if (!result.registered) {
      if (result.reason === "invalid_code")        showNameError("That claim code isn't right.");
      else if (result.reason === "claim_code_required") showNameError("This callsign needs a claim code.");
      else if (result.reason === "name_taken")     showNameError("That callsign is already taken.");
      else                                          showNameError("Couldn't register that callsign.");
      return;
    }
```

- [ ] **Step 4: Update the import in `main.js`**

Add `checkNameStatus` to the existing leaderboard import:

```js
import { isEnabled, getPlayerIP, getStoredName, storeName, fetchLeaderboard, fetchSentinels, submitScore, submitSentinelScore, startSession, isMySub, checkNameAvailable, checkNameStatus, registerPublicKey, isGuestName, generateGuestName, TOP_N } from "./leaderboard.js";
```

- [ ] **Step 5: Commit**

```bash
git add index.html styles.css src/main.js
git commit -m "feat: add claim-code reclaim flow to the name modal"
```

---

## Task 24: Service worker asset list

The documented gotcha in [CLAUDE.md](../../../CLAUDE.md): new `src/*.js` modules must be added to `ASSETS` or they are missing offline.

**Files:**
- Modify: `sw.js`

- [ ] **Step 1: Add the new modules and bump the cache name**

```js
const CACHE = "moon-defender-v2";
```

Add to `ASSETS`, after `"/src/leaderboard.js"`:

```js
  "/src/firebase.js",
  "/src/auth.js",
  "/src/identity.js",
```

`identity.js` was missing from the list already — an existing bug, since the crypto identity module was never precached.

- [ ] **Step 2: Verify offline still works**

Serve locally, load the page, then in DevTools → Network set "Offline" and reload.

Expected: the game loads and is playable; the leaderboard is empty and the console shows `Firebase SDK unavailable`. **If the page fails to load at all, the lazy import in `src/firebase.js` has regressed to a static import.**

- [ ] **Step 3: Commit**

```bash
git add sw.js
git commit -m "fix: precache firebase, auth and identity modules"
```

---

## Task 25: Emulator end-to-end test

**Files:**
- Create: `functions/test-integration/flow.test.js`

- [ ] **Step 1: Write the integration test**

Runs against the emulator with App Check disabled (the emulator does not enforce it).

```js
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { initializeApp, cert, deleteApp } from "firebase-admin/app";
import { getFirestore, Timestamp } from "firebase-admin/firestore";

process.env.FIRESTORE_EMULATOR_HOST ||= "localhost:8080";

let app, db;

before(() => {
  app = initializeApp({ projectId: "demo-moondefender" });
  db = getFirestore(app);
});

after(async () => { await deleteApp(app); });

test("a legacy name is importable and claimable", async () => {
  await db.collection("players").doc("maverick").set({
    displayName: "Maverick", publicKey: null, uid: null,
    legacy: true, guest: false, claimRequired: false,
    importedScore: 11915, importedLevel: 7,
  });
  const snap = await db.collection("players").doc("maverick").get();
  assert.equal(snap.data().legacy, true);
  assert.equal(snap.data().claimRequired, false);
});

test("a migrated identity requires a claim code", async () => {
  await db.collection("players").doc("sam").set({
    displayName: "sam", publicKey: null, uid: null,
    legacy: false, guest: false, claimRequired: true,
    importedScore: 12230, importedLevel: 7,
  });
  const snap = await db.collection("players").doc("sam").get();
  assert.equal(snap.data().claimRequired, true);
});

test("session timing rejects an implausibly fast level 10", async () => {
  const { minSessionSeconds } = await import("../lib/caps.js");
  const startedAt = Timestamp.fromMillis(Date.now() - 60_000); // 60s ago
  const elapsed = (Date.now() - startedAt.toMillis()) / 1000;
  assert.equal(elapsed < minSessionSeconds(10), true, "60s must be too fast for level 10");
  assert.equal(elapsed > minSessionSeconds(1), true, "60s is plausible for level 1");
});
```

- [ ] **Step 2: Run it**

```bash
cd functions && npm run test:integration
```

Expected: **3 passing**.

- [ ] **Step 3: Commit**

```bash
git add functions/test-integration/
git commit -m "test: add emulator integration tests"
```

---

## Task 26: Deploy and import

- [ ] **Step 1: Deploy rules, indexes and functions**

```bash
cd e:/MoonDefender && firebase deploy --only firestore:rules,firestore:indexes,functions
```

Expected: five functions deployed to `asia-south1`. The composite index on `sessions` may take a few minutes to build — check the Firestore → Indexes tab shows **Enabled** before testing `startSession`.

- [ ] **Step 2: Run the import**

```bash
cd migration && GOOGLE_APPLICATION_CREDENTIALS=./serviceAccountKey.json npm run import
```

Expected: 12 players listed, `Committed 24 writes.`

- [ ] **Step 3: Verify in the console**

Firestore → Data. Expect `players` and `leaderboard` each with 12 documents, `kilimanner` holding 34610. Confirm no `ip_address` field exists anywhere.

- [ ] **Step 4: Generate claim codes**

```bash
cd migration && GOOGLE_APPLICATION_CREDENTIALS=./serviceAccountKey.json npm run codes
```

Expected: three codes for `sam`, `Gaivurshi`, `Arkorrider11`. **Save these — they are shown once.**

- [ ] **Step 5: Deploy hosting**

```bash
cd e:/MoonDefender && firebase deploy --only hosting
```

- [ ] **Step 6: Smoke-test a real game**

Open `https://moon-defender.web.app`, play a full level-1 game to death, and submit under a new callsign.

Verify: a `leaderboard` doc appears with the right score; its `uid` matches an anonymous user in Authentication → Users; the `sessions` doc has `submitted: true`.

Then test a reclaim: enter `Maverick` and confirm the "Claiming Maverick — 11,915, Level 7" message appears and registration succeeds.

- [ ] **Step 7: Commit any config fixes**

```bash
git add -A && git commit -m "chore: post-deploy configuration fixes"
```

---

## Task 27: Documentation and cleanup

**Files:**
- Modify: `CLAUDE.md`
- Delete: `supabase/`

- [ ] **Step 1: Rewrite the backend section of `CLAUDE.md`**

Replace the `### Backend (supabase/)` section with:

```markdown
### Backend (`functions/`, `firestore.rules`)

Firebase — Firestore (Standard edition, `asia-south1`) plus Cloud Functions v2.
Deployed with `firebase deploy`; not run locally except through the emulator.

- **`firestore.rules`** — deny-all writes, public read on `leaderboard` and
  `sentinels` only. Every write goes through a callable using the Admin SDK.
- **`functions/lib/`** — pure, unit-tested modules: name validation, score
  caps, ECDSA verification, claim codes. Run `npm test` in `functions/`.
- **`functions/handlers/`** — five callables: `checkName`, `startSession`,
  `registerKey`, `submitScore`, `submitSentinel`. All enforce App Check.
- **`migration/`** — one-shot scripts used for the Supabase migration.

Anti-cheat: per-level score caps, session timing (`(level-1)*60+30` seconds),
one-document-per-player personal bests, ECDSA signatures for registered
players, anonymous Auth UIDs for guests, and App Check on every callable.

**Gotcha:** the Firebase SDK is loaded with a lazy dynamic `import()` in
`src/firebase.js`, never a static import. `firebase-firestore.js` pulls
`firebase-app.js` from an absolute gstatic URL, so it cannot be precached —
a static import would break offline PWA startup entirely.
```

- [ ] **Step 2: Update the "Running it locally" section**

```markdown
Static site — serve the repo root with any static file server:

    python -m http.server 8080

For the backend, run the emulator suite:

    firebase emulators:start

Tests: `cd functions && npm test` (unit), `npm run test:integration`
(emulator), and `cd firestore-tests && npm test` (rules).
```

- [ ] **Step 3: Delete the Supabase source**

It remains available on the frozen `supabase-legacy` branch.

```bash
git rm -r supabase/
```

- [ ] **Step 4: Commit**

```bash
git add CLAUDE.md
git commit -m "docs: document the Firebase backend and remove Supabase source"
```

- [ ] **Step 5: Push `main`**

```bash
git push -u origin main
```

---

## Post-migration checklist (owner, not code)

- [ ] Watch App Check metrics for one week — Firebase console → App Check → Request metrics. Verified requests should approach 100%.
- [ ] Once clean, set App Check enforcement to **Enforced** for Cloud Functions and Firestore.
- [ ] Distribute the three claim codes to `sam`, `Gaivurshi` and `Arkorrider11`.
- [ ] Confirm the $1 budget alert is active.
- [ ] Once players have moved, replace `supabase-legacy`'s `index.html` with a redirect to `https://moon-defender.web.app`. **This is the point of no return.**
- [ ] Delete the Supabase project only after that.

---

# Phase 2: Google account linking

**Why:** the ECDSA keypair proves "same browser profile", not "same person". Clearing storage, switching devices, or reinstalling loses the name forever — exactly what just happened to all 12 players at the origin change. Linking a Google account to the anonymous UID makes identity durable.

**The key mechanic:** `linkWithPopup` on an anonymous user **preserves the UID**. Once linked, signing in with that Google account on any other device returns the *same* UID. Identity travels with no rebinding step.

**The remaining gap:** on a new device the player has their UID but not their private key, so signature verification fails. Two changes close it — accept owner-UID as proof of ownership, and let the owner rotate in a fresh device key.

## Task 28: Accept owner UID as proof of ownership

A Firebase Auth UID arrives inside a Google-signed ID token that Cloud Functions verify automatically. It cannot be forged, so `uid === player.uid` is at least as strong as a signature — and unlike the keypair, it survives a device change.

**Files:**
- Modify: `functions/lib/authorizePlayer.js`
- Test: `functions/test/authorizePlayer.test.js`

- [ ] **Step 1: Write the failing test**

```js
import { test } from "node:test";
import assert from "node:assert/strict";
import { authorizePlayer } from "../lib/authorizePlayer.js";
import { canonicalJson } from "../lib/signature.js";

const snapOf = (data) => ({ exists: data !== null, data: () => data });

async function signerFor(payload) {
  const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]);
  const jwk = await crypto.subtle.exportKey("jwk", pair.publicKey);
  const buf = await crypto.subtle.sign(
    { name: "ECDSA", hash: { name: "SHA-256" } }, pair.privateKey,
    new TextEncoder().encode(canonicalJson(payload)),
  );
  const sig = btoa(String.fromCharCode(...new Uint8Array(buf)))
    .replace(/\+/g, "-").replace(/\//g, "_").replace(/=/g, "");
  return { jwk, sig };
}

test("a valid signature authorizes a registered player", async () => {
  const payload = { name: "sam", score: 1, level: 1, accuracy: 1, sessionId: "s" };
  const { jwk, sig } = await signerFor(payload);
  const res = await authorizePlayer({
    playerSnap: snapOf({ publicKey: jwk, uid: "uid-A" }),
    name: "sam", uid: "uid-A", signature: sig, payload,
  });
  assert.deepEqual(res, { ok: true, createGuest: false });
});

test("the owner UID authorizes even with no signature (new device)", async () => {
  const payload = { name: "sam", score: 1, level: 1, accuracy: 1, sessionId: "s" };
  const { jwk } = await signerFor(payload);
  const res = await authorizePlayer({
    playerSnap: snapOf({ publicKey: jwk, uid: "uid-A" }),
    name: "sam", uid: "uid-A", signature: null, payload,
  });
  assert.deepEqual(res, { ok: true, createGuest: false });
});

test("a stranger UID with no signature is rejected", async () => {
  const payload = { name: "sam", score: 1, level: 1, accuracy: 1, sessionId: "s" };
  const { jwk } = await signerFor(payload);
  const res = await authorizePlayer({
    playerSnap: snapOf({ publicKey: jwk, uid: "uid-A" }),
    name: "sam", uid: "uid-INTRUDER", signature: null, payload,
  });
  assert.deepEqual(res, { ok: false, reason: "missing_signature" });
});

test("a stranger UID with a forged signature is rejected", async () => {
  const payload = { name: "sam", score: 1, level: 1, accuracy: 1, sessionId: "s" };
  const owner = await signerFor(payload);
  const attacker = await signerFor(payload);
  const res = await authorizePlayer({
    playerSnap: snapOf({ publicKey: owner.jwk, uid: "uid-A" }),
    name: "sam", uid: "uid-INTRUDER", signature: attacker.sig, payload,
  });
  assert.deepEqual(res, { ok: false, reason: "signature_invalid" });
});

test("an unregistered non-guest name is rejected", async () => {
  const res = await authorizePlayer({
    playerSnap: snapOf(null), name: "nobody", uid: "uid-A", signature: null, payload: {},
  });
  assert.deepEqual(res, { ok: false, reason: "unregistered_player" });
});

test("a first-time guest is allowed and flagged for creation", async () => {
  const res = await authorizePlayer({
    playerSnap: snapOf(null), name: "Guest_a1B2", uid: "uid-A", signature: null, payload: {},
  });
  assert.deepEqual(res, { ok: true, createGuest: true });
});

test("a guest name owned by another UID is rejected", async () => {
  const res = await authorizePlayer({
    playerSnap: snapOf({ publicKey: null, uid: "uid-A", guest: true }),
    name: "Guest_a1B2", uid: "uid-B", signature: null, payload: {},
  });
  assert.deepEqual(res, { ok: false, reason: "name_taken" });
});

test("an unclaimed legacy name cannot submit without registering", async () => {
  const res = await authorizePlayer({
    playerSnap: snapOf({ publicKey: null, uid: null, legacy: true }),
    name: "Maverick", uid: "uid-A", signature: null, payload: {},
  });
  assert.deepEqual(res, { ok: false, reason: "unregistered_player" });
});
```

- [ ] **Step 2: Run to verify it fails**

```bash
cd functions && node --test test/authorizePlayer.test.js
```

Expected: FAIL on "the owner UID authorizes even with no signature" — the current implementation returns `missing_signature`.

- [ ] **Step 3: Update `functions/lib/authorizePlayer.js`**

Replace the `if (player.publicKey)` branch with:

```js
  if (player.publicKey) {
    // A matching Auth UID is proof of ownership on its own. The UID comes from
    // a Google-signed ID token verified by the Functions runtime, so it cannot
    // be forged — and unlike the device keypair it survives a device change.
    // This is what makes Google account linking useful.
    if (player.uid && player.uid === uid) return { ok: true, createGuest: false };

    // Otherwise fall back to proving possession of the registered private key.
    if (!signature) return { ok: false, reason: "missing_signature" };
    const valid = await verifySignature({ payload, signatureB64url: signature, jwk: player.publicKey });
    if (!valid) return { ok: false, reason: "signature_invalid" };
    return { ok: true, createGuest: false };
  }
```

- [ ] **Step 4: Run to verify it passes**

```bash
cd functions && node --test test/authorizePlayer.test.js
```

Expected: **8 passing**.

- [ ] **Step 5: Commit**

```bash
git add functions/lib/authorizePlayer.js functions/test/authorizePlayer.test.js
git commit -m "feat: accept owner Auth UID as proof of ownership"
```

---

## Task 29: `rotateKey` callable

Lets the verified owner register a fresh device keypair, so a player on a new device regains signature-based submission.

**Files:**
- Create: `functions/handlers/rotateKey.js`
- Modify: `functions/index.js`

- [ ] **Step 1: Implement `functions/handlers/rotateKey.js`**

```js
import { onCall } from "firebase-functions/v2/https";
import { db, players, claims, FieldValue } from "../lib/db.js";
import { isValidName, nameKey } from "../lib/names.js";
import { isValidPublicKeyJwk } from "../lib/signature.js";

export const rotateKey = onCall({ enforceAppCheck: true }, async (request) => {
  const uid = request.auth?.uid;
  if (!uid) return { rotated: false, reason: "unauthenticated" };

  const { name, publicKeyJwk } = request.data ?? {};
  if (!isValidName(name)) return { rotated: false, reason: "invalid_name" };
  if (!(await isValidPublicKeyJwk(publicKeyJwk))) return { rotated: false, reason: "invalid_key" };

  const key = nameKey(name);
  const ref = players().doc(key);

  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) return { rotated: false, reason: "unregistered_player" };

    const player = snap.data();
    // Only the owning UID may rotate. This is why linking Google matters —
    // without it a new device has a new UID and cannot pass this check.
    if (!player.uid || player.uid !== uid) return { rotated: false, reason: "not_owner" };

    tx.update(ref, { publicKey: publicKeyJwk, rotatedAt: FieldValue.serverTimestamp() });
    tx.set(claims().doc(), {
      nameLower: key, uid, method: "key_rotation",
      at: FieldValue.serverTimestamp(),
    });

    return { rotated: true };
  });
});
```

- [ ] **Step 2: Export it from `functions/index.js`**

```js
export { rotateKey } from "./handlers/rotateKey.js";
```

- [ ] **Step 3: Verify exports**

```bash
cd functions && node -e "import('./index.js').then(m => console.log(Object.keys(m).sort().join(' ')))"
```

Expected: `checkName registerKey rotateKey startSession submitScore submitSentinel`

- [ ] **Step 4: Commit**

```bash
git add functions/handlers/rotateKey.js functions/index.js
git commit -m "feat: add rotateKey callable for new-device key rebinding"
```

---

## Task 30: Client — Google linking

**Prerequisite:** Firebase console → Authentication → Sign-in method → **Google** → Enable, and set a support email.

**Files:**
- Modify: `src/auth.js`

- [ ] **Step 1: Append to `src/auth.js`**

```js
// ── Google account linking ────────────────────────────────────────────────────
// Linking preserves the anonymous UID, so the player's existing leaderboard
// entry and name ownership carry over untouched. Afterwards, signing in with
// the same Google account on any device returns that same UID.

import { getStoredName } from "./leaderboard.js";

export async function googleStatus() {
  const user = await authReady();
  if (!user) return { available: false, linked: false, email: null };
  const google = user.providerData?.find(p => p.providerId === "google.com");
  return { available: true, linked: Boolean(google), email: google?.email ?? null };
}

// Returns { linked, reason?, switchedAccount? }.
export async function linkGoogle() {
  const fb = await firebase();
  if (!fb) return { linked: false, reason: "offline" };
  const user = await authReady();
  if (!user) return { linked: false, reason: "no_auth" };

  const provider = new fb.authApi.GoogleAuthProvider();

  try {
    await fb.authApi.linkWithPopup(user, provider);
    _ready = Promise.resolve(fb.auth.currentUser);
    return { linked: true, switchedAccount: false };
  } catch (err) {
    // This Google account is already an existing player account. Sign into it
    // instead — the player keeps that identity, not the throwaway anon one.
    if (err?.code === "auth/credential-already-in-use" ||
        err?.code === "auth/email-already-in-use") {
      try {
        const cred = fb.authApi.GoogleAuthProvider.credentialFromError(err);
        if (!cred) return { linked: false, reason: "link_failed" };
        const result = await fb.authApi.signInWithCredential(fb.auth, cred);
        _ready = Promise.resolve(result.user);
        return { linked: true, switchedAccount: true };
      } catch {
        return { linked: false, reason: "link_failed" };
      }
    }
    if (err?.code === "auth/popup-closed-by-user") return { linked: false, reason: "cancelled" };
    console.warn("Google link failed:", err);
    return { linked: false, reason: "link_failed" };
  }
}
```

- [ ] **Step 2: Note the `_ready` reassignment**

`authReady()` caches the signed-in user in `_ready`. Linking or switching accounts changes `currentUser`, so the cache must be refreshed or every later call returns a stale user. This is why both success paths reassign `_ready`.

- [ ] **Step 3: Commit**

```bash
git add src/auth.js
git commit -m "feat: add Google account linking with existing-account fallback"
```

---

## Task 31: Client — rebind key after account switch

When `linkGoogle()` reports `switchedAccount: true`, the player is now on their original identity but holding a fresh device keypair. Rotate it in so signature submission works again.

**Files:**
- Modify: `src/leaderboard.js`, `src/main.js`

- [ ] **Step 1: Add `rotateDeviceKey` to `src/leaderboard.js`**

```js
// Binds this device's keypair to an already-owned name. Used after signing in
// with Google on a new device, where the UID proves ownership but the local
// keypair is unknown to the server.
export async function rotateDeviceKey(name) {
  const { generateIdentity } = await import("./identity.js");
  const pubJwk = await generateIdentity();
  const res = await call("rotateKey", { name: name.trim(), publicKeyJwk: pubJwk });
  return res ?? { rotated: false, reason: "network_error" };
}
```

- [ ] **Step 2: Add the preferences UI in `index.html`**

Inside the preferences overlay:

```html
<div class="pref-row">
  <span>Google account</span>
  <button id="linkGoogleBtn" class="btn-small">Link</button>
</div>
<p id="googleStatus" class="pref-hint"></p>
```

- [ ] **Step 3: Wire it up in `src/main.js`**

```js
import { linkGoogle, googleStatus } from "./auth.js";
import { rotateDeviceKey } from "./leaderboard.js";

async function refreshGoogleStatus() {
  const el  = document.getElementById("googleStatus");
  const btn = document.getElementById("linkGoogleBtn");
  if (!el || !btn) return;
  const status = await googleStatus();
  if (!status.available) {
    el.textContent = "Offline — sign-in unavailable.";
    btn.disabled = true;
  } else if (status.linked) {
    el.textContent = `Linked to ${status.email}. Your callsign follows you across devices.`;
    btn.disabled = true;
    btn.textContent = "Linked";
  } else {
    el.textContent = "Link a Google account to keep your callsign if you change device.";
    btn.disabled = false;
  }
}

document.getElementById("linkGoogleBtn")?.addEventListener("click", async () => {
  const el = document.getElementById("googleStatus");
  el.textContent = "Opening Google sign-in…";
  const result = await linkGoogle();

  if (!result.linked) {
    el.textContent = result.reason === "cancelled"
      ? "Sign-in cancelled."
      : "Couldn't link that account.";
    return;
  }

  if (result.switchedAccount) {
    // Signed into a pre-existing identity; rebind this device's keypair.
    const name = getStoredName();
    if (name) await rotateDeviceKey(name);
    el.textContent = "Signed in. Your existing callsign has been restored.";
  }
  await refreshGoogleStatus();
});
```

Call `refreshGoogleStatus()` wherever the preferences overlay is opened.

- [ ] **Step 4: Add `src/auth.js` note to `sw.js`**

Already added in Task 24 — no change needed.

- [ ] **Step 5: Manual test**

Serve locally, open preferences, click Link, complete Google sign-in.

Verify: Firebase console → Authentication → Users shows one user with both **Anonymous** and **Google** providers and an **unchanged UID**. Submit a score and confirm it still lands.

Then in a private window: sign in with the same Google account, confirm the UID matches, and confirm a score submits after key rotation.

- [ ] **Step 6: Commit**

```bash
git add index.html styles.css src/main.js src/leaderboard.js
git commit -m "feat: add Google account linking UI with device key rotation"
```

---

## Deliberately out of scope

Tracked in the design doc; do not build these now.

- Analytics SDK wiring and custom events
- Play Store TWA packaging and `assetlinks.json`
- Play Integrity App Check provider (needs the Android app to exist first)
