import { onCall } from "firebase-functions/v2/https";
import { db, players, claims, FieldValue } from "../lib/db.js";
import { isValidName, nameKey, normalizeName } from "../lib/names.js";
import { isValidPublicKeyJwk } from "../lib/signature.js";
import { verifyClaimCode } from "../lib/claim.js";

export const registerKey = onCall({ enforceAppCheck: true }, async (request) => {
  const uid = request.auth?.uid;
  if (!uid) return { registered: false, reason: "unauthenticated" };

  const { name, publicKeyJwk, code } = request.data ?? {};
  if (!isValidName(name)) return { registered: false, reason: "invalid_name" };
  if (!(await isValidPublicKeyJwk(publicKeyJwk))) return { registered: false, reason: "invalid_key" };

  const key = nameKey(name);
  const ref = players().doc(key);

  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);

    // Fresh name — claim it. The transaction makes this atomic, so two
    // players racing for the same name cannot both succeed.
    if (!snap.exists) {
      tx.set(ref, {
        displayName: normalizeName(name),
        publicKey: publicKeyJwk,
        uid,
        legacy: false,
        guest: false,
        claimRequired: false,
        claimCodeHash: null,
        createdAt: FieldValue.serverTimestamp(),
      });
      return { registered: true, inheritedScore: null };
    }

    const player = snap.data();
    if (player.publicKey || player.uid) return { registered: false, reason: "name_taken" };

    if (player.claimRequired) {
      if (!code) return { registered: false, reason: "claim_code_required" };
      if (!verifyClaimCode(code, player.claimCodeHash)) {
        return { registered: false, reason: "invalid_code" };
      }
    }

    tx.update(ref, {
      publicKey: publicKeyJwk,
      uid,
      claimRequired: false,
      claimCodeHash: null,
      claimedAt: FieldValue.serverTimestamp(),
    });

    tx.set(claims().doc(), {
      nameLower: key,
      displayName: player.displayName ?? normalizeName(name),
      uid,
      method: player.claimRequired ? "code" : "legacy_open",
      scoreInherited: player.importedScore ?? null,
      at: FieldValue.serverTimestamp(),
    });

    return { registered: true, inheritedScore: player.importedScore ?? null };
  });
});
