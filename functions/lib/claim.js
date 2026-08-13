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
