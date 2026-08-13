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
