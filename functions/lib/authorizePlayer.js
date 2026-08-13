// Decides whether `uid` may submit under `name`, given the player doc.
// Returns { ok: true, createGuest } or { ok: false, reason }.

import { isGuestName } from "./names.js";
import { verifySignature } from "./signature.js";

export async function authorizePlayer({ playerSnap, name, uid, signature, payload }) {
  if (!playerSnap.exists) {
    // First submission from a guest creates their player doc.
    if (isGuestName(name)) return { ok: true, createGuest: true };
    return { ok: false, reason: "unregistered_player" };
  }

  const player = playerSnap.data();

  if (player.publicKey) {
    // A matching Auth UID is proof of ownership on its own. The UID comes from
    // a Google-signed ID token verified by the Functions runtime, so it cannot
    // be forged — and unlike the device keypair it survives a device change.
    // This is what makes Google account linking useful.
    if (player.uid && player.uid === uid) return { ok: true, createGuest: false };

    // Otherwise fall back to proving possession of the registered private key.
    // The signature is verified against the STORED key, so there is no separate
    // key-comparison step — a wrong key simply fails verification. This is why
    // the client no longer sends its public key on submission.
    if (!signature) return { ok: false, reason: "missing_signature" };
    const valid = await verifySignature({ payload, signatureB64url: signature, jwk: player.publicKey });
    if (!valid) return { ok: false, reason: "signature_invalid" };
    return { ok: true, createGuest: false };
  }

  // No keypair: either a signed-in guest, or an unclaimed imported name.
  if (player.guest) {
    if (player.uid !== uid) return { ok: false, reason: "name_taken" };
    return { ok: true, createGuest: false };
  }

  // Imported legacy name nobody has claimed yet — must go through registerKey.
  return { ok: false, reason: "unregistered_player" };
}
