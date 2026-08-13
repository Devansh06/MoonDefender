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
