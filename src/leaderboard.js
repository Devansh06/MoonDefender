import { SUPABASE_URL, SUPABASE_ANON_KEY } from "./config.js";
import { signPayload } from "./identity.js";

const TABLE = "leaderboard";
export const TOP_N = 20;

export const isEnabled = () => Boolean(SUPABASE_URL && SUPABASE_ANON_KEY);

function apiHeaders() {
  return {
    "apikey":        SUPABASE_ANON_KEY,
    "Authorization": `Bearer ${SUPABASE_ANON_KEY}`,
    "Content-Type":  "application/json",
  };
}

// ── IP detection ──────────────────────────────────────────────────────────────
export async function getPlayerIP() {
  try {
    const res  = await fetch("https://api.ipify.org?format=json", { cache: "no-store" });
    const json = await res.json();
    return json.ip || "unknown";
  } catch {
    return "unknown";
  }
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

// ── Leaderboard fetch ─────────────────────────────────────────────────────────
export async function fetchLeaderboard() {
  if (!isEnabled()) return [];
  try {
    const url = `${SUPABASE_URL}/rest/v1/${TABLE}?select=player_name,score,level,accuracy&order=score.desc&limit=${TOP_N}`;
    const res = await fetch(url, { headers: apiHeaders() });
    return res.ok ? await res.json() : [];
  } catch {
    return [];
  }
}

// ── Name availability pre-check ───────────────────────────────────────────────
export async function checkNameAvailable(name) {
  if (!isEnabled()) return true;
  try {
    const res = await fetch(`${SUPABASE_URL}/rest/v1/rpc/check_name`, {
      method:  "POST",
      headers: apiHeaders(),
      body:    JSON.stringify({ p_name: name.trim() }),
    });
    if (!res.ok) return true;
    const json = await res.json();
    return json.available !== false;
  } catch {
    return true;
  }
}

// ── Guest names ────────────────────────────────────────────────────────────
// Guests get an auto-assigned "Guest_XXXX" name (4 alphanumeric chars) instead
// of typing a callsign. They never register an identity or send a real IP —
// see main.js for how isGuestName() routes submissions through the
// "anonymous" session/IP sentinel that start_session/submit_score already
// treat as exempt from rate-limiting and IP tracking.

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

// ── Identity registration ─────────────────────────────────────────────────────
// Called once when a player chooses a callsign for the first time.
// Sends the public key JWK to the Edge Function; the private key never leaves
// this browser (it's non-extractable in IndexedDB).

export async function registerPublicKey(name, pubJwk) {
  if (!isEnabled()) return { registered: false, reason: "disabled" };
  try {
    const res = await fetch(`${SUPABASE_URL}/functions/v1/register-key`, {
      method:  "POST",
      headers: { "Content-Type": "application/json", "apikey": SUPABASE_ANON_KEY },
      body:    JSON.stringify({ name: name.trim(), public_key_jwk: pubJwk }),
    });
    if (!res.ok) return { registered: false, reason: "server_error" };
    return await res.json();
  } catch {
    return { registered: false, reason: "network_error" };
  }
}

// ── Wall of Sentinels ─────────────────────────────────────────────────────────

export async function fetchSentinels() {
  if (!isEnabled()) return [];
  try {
    const url = `${SUPABASE_URL}/rest/v1/sentinel_scores?select=player_name,survival_seconds&order=survival_seconds.desc&limit=${TOP_N}`;
    const res = await fetch(url, { headers: apiHeaders() });
    return res.ok ? await res.json() : [];
  } catch {
    return [];
  }
}

export async function submitSentinelScore(name, survivalSeconds, sessionId = null) {
  if (!isEnabled() || !name || survivalSeconds < 1) return null;
  try {
    const payload = { name, session_id: sessionId, survival_seconds: survivalSeconds };
    const { signature, pubJwk } = await signPayload(payload);
    const res = await fetch(`${SUPABASE_URL}/functions/v1/submit-sentinel`, {
      method:  "POST",
      headers: { "Content-Type": "application/json", "apikey": SUPABASE_ANON_KEY },
      body:    JSON.stringify({ ...payload, signature, pub_key_jwk: pubJwk }),
    });
    if (!res.ok) return null;
    return await res.json();
  } catch (e) {
    console.warn("Sentinel submit failed:", e);
    return null;
  }
}

// ── Session management ────────────────────────────────────────────────────────
export async function startSession(ip) {
  if (!isEnabled()) return null;
  try {
    const res = await fetch(`${SUPABASE_URL}/rest/v1/rpc/start_session`, {
      method:  "POST",
      headers: apiHeaders(),
      body:    JSON.stringify({ p_ip: ip || "anonymous" }),
    });
    if (!res.ok) return null;
    const json = await res.json();
    return json?.session_id ?? null;
  } catch {
    return null;
  }
}

// ── Score submission ──────────────────────────────────────────────────────────
// Cryptographic path: signs the payload with the device's private key, then
// calls the Edge Function which verifies the signature server-side.
// Falls back to the legacy RPC only if no keypair is stored (guest players).

export async function submitScore(name, score, level, ip, accuracy = 100, sessionId = null) {
  if (!isEnabled() || !name || score <= 0) return null;

  // Attempt cryptographic path.
  try {
    const payload = { name, score, level, accuracy, session_id: sessionId };
    const { signature, pubJwk } = await signPayload(payload);
    const res = await fetch(`${SUPABASE_URL}/functions/v1/submit-score`, {
      method:  "POST",
      headers: { "Content-Type": "application/json", "apikey": SUPABASE_ANON_KEY },
      body:    JSON.stringify({ ...payload, signature, pub_key_jwk: pubJwk }),
    });
    if (!res.ok) return null;
    const json = await res.json();
    if (json?.inserted) recordLocalSub(name, score, level);
    return json;
  } catch (err) {
    // no_identity thrown from signPayload — fall through to legacy RPC.
    if (err?.message !== "no_identity") {
      console.warn("Score submit failed:", err);
      return null;
    }
  }

  // Legacy path for players who haven't registered a keypair (guests).
  if (!ip || ip === "unknown") return { inserted: false, reason: "no_ip" };
  try {
    const res = await fetch(`${SUPABASE_URL}/rest/v1/rpc/submit_score`, {
      method:  "POST",
      headers: apiHeaders(),
      body:    JSON.stringify({
        p_name:       name,
        p_ip:         ip,
        p_score:      score,
        p_level:      level,
        p_accuracy:   accuracy,
        p_session_id: sessionId,
      }),
    });
    if (!res.ok) return null;
    const json = await res.json();
    if (json?.inserted) recordLocalSub(name, score, level);
    return json;
  } catch (e) {
    console.warn("Score submit (legacy) failed:", e);
    return null;
  }
}
