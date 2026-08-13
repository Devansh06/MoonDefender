import { onCall } from "firebase-functions/v2/https";
import { db, players, claims, FieldValue } from "../lib/db.js";
import { isValidName, nameKey } from "../lib/names.js";
import { isValidPublicKeyJwk } from "../lib/signature.js";

export const rotateKey = onCall({ enforceAppCheck: true }, async (request) => {
  const uid = request.auth?.uid;
  if (!uid) return { rotated: false, reason: "unauthenticated" };

  const { name, publicKeyJwk } = request.data ?? {};
  if (!isValidName(name)) return { rotated: false, reason: "invalid_name" };
  if (!(await isValidPublicKeyJwk(publicKeyJwk))) return { rotated: false, reason: "invalid_key" };

  const key = nameKey(name);
  const ref = players().doc(key);

  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) return { rotated: false, reason: "unregistered_player" };

    const player = snap.data();
    // Only the owning UID may rotate. This is why linking Google matters —
    // without it a new device has a new UID and cannot pass this check.
    if (!player.uid || player.uid !== uid) return { rotated: false, reason: "not_owner" };

    tx.update(ref, { publicKey: publicKeyJwk, rotatedAt: FieldValue.serverTimestamp() });
    tx.set(claims().doc(), {
      nameLower: key, uid, method: "key_rotation",
      at: FieldValue.serverTimestamp(),
    });

    return { rotated: true };
  });
});
