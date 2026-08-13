import { onCall } from "firebase-functions/v2/https";
import { sessions, FieldValue, Timestamp } from "../lib/db.js";

const MAX_SESSIONS_PER_HOUR = 10;
const SESSION_TTL_HOURS = 4;

export const startSession = onCall({ enforceAppCheck: true }, async (request) => {
  const uid = request.auth?.uid;
  if (!uid) return { sessionId: null, reason: "unauthenticated" };

  const oneHourAgo = Timestamp.fromMillis(Date.now() - 60 * 60 * 1000);
  const recent = await sessions()
    .where("uid", "==", uid)
    .where("startedAt", ">", oneHourAgo)
    .count()
    .get();

  if (recent.data().count >= MAX_SESSIONS_PER_HOUR) {
    return { sessionId: null, reason: "rate_limited" };
  }

  const ref = sessions().doc();
  await ref.set({
    uid,
    startedAt: FieldValue.serverTimestamp(),
    expiresAt: Timestamp.fromMillis(Date.now() + SESSION_TTL_HOURS * 60 * 60 * 1000),
    submitted: false,
  });

  return { sessionId: ref.id };
});
