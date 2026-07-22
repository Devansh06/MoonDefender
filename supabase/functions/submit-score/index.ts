// submit-score — Deno Edge Function
// Verifies a score submission cryptographically before writing to the leaderboard.
// All validation happens server-side; the anon key cannot write directly.

import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const SIGN_ALGO = { name: "ECDSA", hash: { name: "SHA-256" } };

const SCORE_CAPS: Record<number, number> = {
  1: 8000, 2: 18000, 3: 32000,  4: 50000,  5: 72000,
  6: 98000, 7: 130000, 8: 168000, 9: 214000, 10: 270000,
};

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  try {
    const { name, score, level, accuracy, session_id, signature, pub_key_jwk } =
      await req.json();

    // ── Gate 1: basic bounds ────────────────────────────────────────────────
    if (typeof level !== "number" || level < 1 || level > 10) {
      return json({ inserted: false, reason: "invalid_level" });
    }
    if (typeof accuracy !== "number" || accuracy < 0 || accuracy > 100) {
      return json({ inserted: false, reason: "invalid_accuracy" });
    }
    if (typeof score !== "number" || score <= 0) {
      return json({ inserted: false, reason: "invalid_score" });
    }

    // ── Gate 2: score cap ───────────────────────────────────────────────────
    if (score > SCORE_CAPS[level]) {
      return json({ inserted: false, reason: "score_implausible" });
    }

    // ── Gate 3: cryptographic signature ────────────────────────────────────
    if (!signature || !pub_key_jwk) {
      return json({ inserted: false, reason: "missing_signature" });
    }

    let cryptoKey: CryptoKey;
    try {
      cryptoKey = await crypto.subtle.importKey("jwk", pub_key_jwk, { name: "ECDSA", namedCurve: "P-256" }, true, ["verify"]);
    } catch {
      return json({ inserted: false, reason: "invalid_key" });
    }

    // Rebuild the canonical payload the client signed (sorted keys).
    const payload = sortedJson({ name, score, level, accuracy, session_id });
    const msgBytes = new TextEncoder().encode(payload);
    const sigBytes = base64urlToBytes(signature);

    const valid = await crypto.subtle.verify(SIGN_ALGO, cryptoKey, sigBytes, msgBytes);
    if (!valid) {
      return json({ inserted: false, reason: "signature_invalid" });
    }

    const supabase = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
    );

    // ── Gate 4: public key matches the registered name ──────────────────────
    const { data: identity } = await supabase
      .from("player_identities")
      .select("id, public_key")
      .ilike("display_name", name)
      .maybeSingle();

    if (!identity) {
      return json({ inserted: false, reason: "unregistered_player" });
    }

    // Compare the submitted key against the registered key.
    if (JSON.stringify(sortKeys(identity.public_key)) !== JSON.stringify(sortKeys(pub_key_jwk))) {
      return json({ inserted: false, reason: "key_mismatch" });
    }

    // ── Gate 5: session exists, unused, and timing is plausible ────────────
    if (!session_id) {
      return json({ inserted: false, reason: "no_session" });
    }

    const { data: session } = await supabase
      .from("game_sessions")
      .select("started_at, submitted")
      .eq("session_id", session_id)
      .maybeSingle();

    if (!session) {
      return json({ inserted: false, reason: "invalid_session" });
    }
    if (session.submitted) {
      return json({ inserted: false, reason: "session_used" });
    }

    const elapsedSecs = (Date.now() - new Date(session.started_at).getTime()) / 1000;
    const minSecs = (level - 1) * 60 + 30;
    if (elapsedSecs < minSecs) {
      return json({ inserted: false, reason: "too_fast" });
    }

    // All gates passed — mark session used and write the score.
    await supabase
      .from("game_sessions")
      .update({ submitted: true })
      .eq("session_id", session_id);

    // Keep only best score per player (upsert via delete+insert).
    const { data: existing } = await supabase
      .from("leaderboard")
      .select("score")
      .eq("player_identity_id", identity.id)
      .maybeSingle();

    if (existing && existing.score >= score) {
      return json({ inserted: false, reason: "not_beaten" });
    }

    if (existing) {
      await supabase.from("leaderboard").delete().eq("player_identity_id", identity.id);
    }

    const { error } = await supabase.from("leaderboard").insert({
      player_name:        name,
      ip_address:         "n/a",
      score,
      level,
      accuracy,
      player_identity_id: identity.id,
    });

    if (error) return json({ inserted: false, reason: "db_error" });

    return json({ inserted: true });
  } catch {
    return json({ inserted: false, reason: "server_error" });
  }
});

// ── Helpers ──────────────────────────────────────────────────────────────────

function sortKeys(obj: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.keys(obj).sort().map(k => [k, obj[k]]));
}

function sortedJson(obj: Record<string, unknown>): string {
  return JSON.stringify(sortKeys(obj));
}

function base64urlToBytes(b64url: string): Uint8Array {
  const b64 = b64url.replace(/-/g, "+").replace(/_/g, "/");
  const bin = atob(b64.padEnd(b64.length + (4 - b64.length % 4) % 4, "="));
  return Uint8Array.from(bin, c => c.charCodeAt(0));
}

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}
