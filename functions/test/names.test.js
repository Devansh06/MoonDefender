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
