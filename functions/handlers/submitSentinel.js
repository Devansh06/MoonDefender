import { onCall } from "firebase-functions/v2/https";
import { db, players, sentinels, sessions, FieldValue } from "../lib/db.js";
import { isValidName, nameKey, normalizeName } from "../lib/names.js";
import { authorizePlayer } from "../lib/authorizePlayer.js";

export const submitSentinel = onCall({ enforceAppCheck: true }, async (request) => {
  const uid = request.auth?.uid;
  if (!uid) return { inserted: false, reason: "unauthenticated" };

  const { name, survivalSeconds, sessionId, signature } = request.data ?? {};
  if (!isValidName(name)) return { inserted: false, reason: "invalid_name" };
  if (!Number.isFinite(survivalSeconds) || survivalSeconds < 1) {
    return { inserted: false, reason: "invalid_time" };
  }
  if (!sessionId) return { inserted: false, reason: "no_session" };

  const key = nameKey(name);
  const payload = { name, sessionId, survivalSeconds };

  return db.runTransaction(async (tx) => {
    const playerRef  = players().doc(key);
    const sessionRef = sessions().doc(sessionId);
    const boardRef   = sentinels().doc(key);

    const [playerSnap, sessionSnap, boardSnap] = await Promise.all([
      tx.get(playerRef), tx.get(sessionRef), tx.get(boardRef),
    ]);

    const auth = await authorizePlayer({ playerSnap, name, uid, signature, payload });
    if (!auth.ok) return { inserted: false, reason: auth.reason };

    if (!sessionSnap.exists) return { inserted: false, reason: "invalid_session" };
    const session = sessionSnap.data();
    if (session.submitted) return { inserted: false, reason: "session_used" };
    if (session.uid !== uid) return { inserted: false, reason: "session_owner_mismatch" };

    if (boardSnap.exists && boardSnap.data().survivalSeconds >= survivalSeconds) {
      tx.update(sessionRef, { submitted: true });
      return { inserted: false, reason: "not_beaten" };
    }

    tx.update(sessionRef, { submitted: true });

    if (auth.createGuest) {
      tx.set(playerRef, {
        displayName: normalizeName(name),
        publicKey: null, uid,
        legacy: false, guest: true,
        claimRequired: false, claimCodeHash: null,
        createdAt: FieldValue.serverTimestamp(),
      });
    }

    tx.set(boardRef, {
      playerName: normalizeName(name),
      survivalSeconds, uid,
      updatedAt: FieldValue.serverTimestamp(),
    });

    return { inserted: true };
  });
});
