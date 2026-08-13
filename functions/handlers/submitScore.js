import { onCall } from "firebase-functions/v2/https";
import { db, players, leaderboard, sessions, FieldValue } from "../lib/db.js";
import { isValidName, nameKey, normalizeName } from "../lib/names.js";
import { validateBounds, minSessionSeconds } from "../lib/caps.js";
import { authorizePlayer } from "../lib/authorizePlayer.js";

export const submitScore = onCall({ enforceAppCheck: true }, async (request) => {
  const uid = request.auth?.uid;
  if (!uid) return { inserted: false, reason: "unauthenticated" };

  const { name, score, level, accuracy, sessionId, signature } = request.data ?? {};
  if (!isValidName(name)) return { inserted: false, reason: "invalid_name" };

  const bounds = validateBounds({ score, level, accuracy });
  if (!bounds.ok) return { inserted: false, reason: bounds.reason };
  if (!sessionId) return { inserted: false, reason: "no_session" };

  const key = nameKey(name);
  // Must match exactly what the client signed in src/leaderboard.js.
  const payload = { accuracy, level, name, score, sessionId };

  return db.runTransaction(async (tx) => {
    // ---- all reads first ----
    const playerRef  = players().doc(key);
    const sessionRef = sessions().doc(sessionId);
    const boardRef   = leaderboard().doc(key);

    const [playerSnap, sessionSnap, boardSnap] = await Promise.all([
      tx.get(playerRef), tx.get(sessionRef), tx.get(boardRef),
    ]);

    const auth = await authorizePlayer({ playerSnap, name, uid, signature, payload });
    if (!auth.ok) return { inserted: false, reason: auth.reason };

    if (!sessionSnap.exists) return { inserted: false, reason: "invalid_session" };
    const session = sessionSnap.data();
    if (session.submitted) return { inserted: false, reason: "session_used" };
    if (session.uid !== uid) return { inserted: false, reason: "session_owner_mismatch" };

    const startedMs = session.startedAt?.toMillis?.();
    if (!startedMs) return { inserted: false, reason: "invalid_session" };
    const elapsed = (Date.now() - startedMs) / 1000;
    if (elapsed < minSessionSeconds(level)) return { inserted: false, reason: "too_fast" };

    if (boardSnap.exists && boardSnap.data().score >= score) {
      // Session is still consumed so it cannot be reused for another attempt.
      tx.update(sessionRef, { submitted: true });
      return { inserted: false, reason: "not_beaten" };
    }

    // ---- writes ----
    tx.update(sessionRef, { submitted: true });

    if (auth.createGuest) {
      tx.set(playerRef, {
        displayName: normalizeName(name),
        publicKey: null,
        uid,
        legacy: false,
        guest: true,
        claimRequired: false,
        claimCodeHash: null,
        createdAt: FieldValue.serverTimestamp(),
      });
    }

    tx.set(boardRef, {
      playerName: normalizeName(name),
      score, level, accuracy, uid,
      updatedAt: FieldValue.serverTimestamp(),
    });

    return { inserted: true };
  });
});
