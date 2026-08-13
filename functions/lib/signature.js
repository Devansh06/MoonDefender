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
