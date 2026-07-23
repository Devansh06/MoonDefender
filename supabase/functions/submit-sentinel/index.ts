// submit-sentinel — Deno Edge Function
// Records a Wall of Sentinels entry (survival time) after Endless Siege ends.
// Requires a valid ECDSA signature and an unused game session.

import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const SIGN_ALGO = { name: "ECDSA", hash: { name: "SHA-256" } };

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });

  try {
    const { name, survival_seconds, session_id, signature, pub_key_jwk } = await req.json();

    // ── Gate 1: basic bounds ────────────────────────────────────────────────
    if (!name || typeof name !== "string") return json({ inserted: false, reason: "invalid_name" });
    if (typeof survival_seconds !== "number" || survival_seconds < 1) {
      return json({ inserted: false, reason: "invalid_time" });
    }

    // ── Gate 2: signature verification ─────────────────────────────────────
    if (!signature || !pub_key_jwk) return json({ inserted: false, reason: "missing_signature" });

    let cryptoKey: CryptoKey;
    try {
      cryptoKey = await crypto.subtle.importKey(
        "jwk", pub_key_jwk, { name: "ECDSA", namedCurve: "P-256" }, true, ["verify"],
      );
    } catch { return json({ inserted: false, reason: "invalid_key" }); }

    const payload  = sortedJson({ name, session_id, survival_seconds });
    const msgBytes = new TextEncoder().encode(payload);
    const sigBytes = base64urlToBytes(signature);
    const valid    = await crypto.subtle.verify(SIGN_ALGO, cryptoKey, sigBytes, msgBytes);
    if (!valid) return json({ inserted: false, reason: "signature_invalid" });

    const supabase = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
    );

    // ── Gate 3: key matches registered name ─────────────────────────────────
    const { data: identity } = await supabase
      .from("player_identities")
      .select("id, public_key")
      .ilike("display_name", name)
      .maybeSingle();

    if (!identity) return json({ inserted: false, reason: "unregistered_player" });
    if (JSON.stringify(sortKeys(identity.public_key)) !== JSON.stringify(sortKeys(pub_key_jwk))) {
      return json({ inserted: false, reason: "key_mismatch" });
    }

    // ── Gate 4: session unused ──────────────────────────────────────────────
    if (!session_id) return json({ inserted: false, reason: "no_session" });

    const { data: session } = await supabase
      .from("game_sessions")
      .select("started_at, submitted")
      .eq("session_id", session_id)
      .maybeSingle();

    if (!session)           return json({ inserted: false, reason: "invalid_session" });
    if (session.submitted)  return json({ inserted: false, reason: "session_used" });

    await supabase.from("game_sessions").update({ submitted: true }).eq("session_id", session_id);

    // Keep only the best (longest) time per player.
    const { data: existing } = await supabase
      .from("sentinel_scores")
      .select("survival_seconds")
      .eq("player_identity_id", identity.id)
      .maybeSingle();

    if (existing && existing.survival_seconds >= survival_seconds) {
      return json({ inserted: false, reason: "not_beaten" });
    }
    if (existing) {
      await supabase.from("sentinel_scores").delete().eq("player_identity_id", identity.id);
    }

    const { error } = await supabase.from("sentinel_scores").insert({
      player_name:        name,
      survival_seconds,
      player_identity_id: identity.id,
    });

    if (error) return json({ inserted: false, reason: "db_error" });
    return json({ inserted: true });
  } catch {
    return json({ inserted: false, reason: "server_error" });
  }
});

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
