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
