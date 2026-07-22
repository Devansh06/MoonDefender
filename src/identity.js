// Device identity via ECDSA P-256 keypair stored in IndexedDB.
// The private key never leaves the device. The public key is registered
// once with the server under the player's chosen name. Every score
// submission is signed so the server can prove it came from this device.

const DB_NAME    = "moondefender-id";
const DB_VERSION = 1;
const STORE      = "keypairs";
const SLOT       = "default"; // one active player per device for now

const GEN_ALGO  = { name: "ECDSA", namedCurve: "P-256" };
const SIGN_ALGO = { name: "ECDSA", hash: { name: "SHA-256" } };

// ── IndexedDB helpers ────────────────────────────────────────────────────────

let _db = null;

function openDb() {
  if (_db) return Promise.resolve(_db);
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = e => e.target.result.createObjectStore(STORE);
    req.onsuccess  = e => { _db = e.target.result; resolve(_db); };
    req.onerror    = () => reject(req.error);
  });
}

async function idbGet(key) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const req = db.transaction(STORE, "readonly").objectStore(STORE).get(key);
    req.onsuccess = () => resolve(req.result ?? null);
    req.onerror   = () => reject(req.error);
  });
}

async function idbPut(key, value) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const req = db.transaction(STORE, "readwrite").objectStore(STORE).put(value, key);
    req.onsuccess = () => resolve();
    req.onerror   = () => reject(req.error);
  });
}

async function idbDelete(key) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const req = db.transaction(STORE, "readwrite").objectStore(STORE).delete(key);
    req.onsuccess = () => resolve();
    req.onerror   = () => reject(req.error);
  });
}

// ── Public API ───────────────────────────────────────────────────────────────

// Returns the stored keypair record, or null if none exists.
export async function getStoredIdentity() {
  try { return await idbGet(SLOT); } catch { return null; }
}

export async function hasIdentity() {
  return (await getStoredIdentity()) !== null;
}

// Generate a new keypair, store it, and return the public key JWK.
// Call this once when the player first registers a name.
// The private key is non-extractable — it never leaves this browser.
export async function generateIdentity() {
  const pair = await crypto.subtle.generateKey(GEN_ALGO, false, ["sign", "verify"]);
  const pubJwk = await crypto.subtle.exportKey("jwk", pair.publicKey);
  await idbPut(SLOT, {
    privateKey: pair.privateKey,
    publicKey:  pair.publicKey,
    pubJwk,
  });
  return pubJwk;
}

// Wipe the stored keypair (e.g., when user wants a fresh start).
export async function clearIdentity() {
  try { await idbDelete(SLOT); } catch { /* ignore */ }
}

// Sign a canonical payload. Returns { signature (base64url), pubJwk }.
// Throws if no identity is stored.
export async function signPayload(payload) {
  const identity = await getStoredIdentity();
  if (!identity) throw new Error("no_identity");
  const canonical = JSON.stringify(sortKeys(payload));
  const bytes     = new TextEncoder().encode(canonical);
  const sigBuf    = await crypto.subtle.sign(SIGN_ALGO, identity.privateKey, bytes);
  return {
    signature: bufToBase64url(sigBuf),
    pubJwk:    identity.pubJwk,
  };
}

// ── Helpers ──────────────────────────────────────────────────────────────────

function sortKeys(obj) {
  return Object.fromEntries(Object.keys(obj).sort().map(k => [k, obj[k]]));
}

function bufToBase64url(buf) {
  const b64 = btoa(String.fromCharCode(...new Uint8Array(buf)));
  return b64.replace(/\+/g, "-").replace(/\//g, "_").replace(/=/g, "");
}
