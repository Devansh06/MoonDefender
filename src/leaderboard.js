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

// Retries a few times against the same availability check real names use, so
// two guests can't collide. Astronomically unlikely to exhaust every retry
// (62^4 ≈ 14.8M combinations) — the last attempt is returned regardless.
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

// Binds this device's keypair to an already-owned name. Used after signing in
// with Google on a new device, where the UID proves ownership but the local
// keypair is unknown to the server.
export async function rotateDeviceKey(name) {
  const { generateIdentity } = await import("./identity.js");
  const pubJwk = await generateIdentity();
  const res = await call("rotateKey", { name: name.trim(), publicKeyJwk: pubJwk });
  return res ?? { rotated: false, reason: "network_error" };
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
