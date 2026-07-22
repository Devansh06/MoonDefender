// register-key — Deno Edge Function
// Registers a player's ECDSA P-256 public key under their chosen display name.
// Must be called once when a player first picks a callsign.

import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  try {
    const { name, public_key_jwk } = await req.json();

    if (!name || typeof name !== "string" || name.trim().length < 1 || name.trim().length > 20) {
      return json({ registered: false, reason: "invalid_name" });
    }
    if (!public_key_jwk || typeof public_key_jwk !== "object") {
      return json({ registered: false, reason: "invalid_key" });
    }

    // Validate the JWK is a genuine ECDSA P-256 public key by importing it.
    let cryptoKey: CryptoKey;
    try {
      cryptoKey = await crypto.subtle.importKey(
        "jwk",
        public_key_jwk,
        { name: "ECDSA", namedCurve: "P-256" },
        true,
        ["verify"],
      );
    } catch {
      return json({ registered: false, reason: "invalid_key" });
    }
    if (cryptoKey.type !== "public") {
      return json({ registered: false, reason: "invalid_key" });
    }

    const supabase = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
    );

    const cleanName = name.trim();

    // Check name availability (case-insensitive) in both tables.
    const { data: existing } = await supabase
      .from("player_identities")
      .select("id")
      .ilike("display_name", cleanName)
      .maybeSingle();

    if (existing) {
      return json({ registered: false, reason: "name_taken" });
    }

    // Check legacy leaderboard names that predate the identity system.
    const { data: legacyRow } = await supabase
      .from("leaderboard")
      .select("id")
      .ilike("player_name", cleanName)
      .is("player_identity_id", null)
      .maybeSingle();

    if (legacyRow) {
      return json({ registered: false, reason: "name_taken" });
    }

    const { data: inserted, error } = await supabase
      .from("player_identities")
      .insert({ display_name: cleanName, public_key: public_key_jwk })
      .select("id")
      .single();

    if (error) {
      if (error.code === "23505") return json({ registered: false, reason: "name_taken" });
      return json({ registered: false, reason: "db_error" });
    }

    return json({ registered: true, player_id: inserted.id });
  } catch (e) {
    return json({ registered: false, reason: "server_error" });
  }
});

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}
