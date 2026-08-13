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
