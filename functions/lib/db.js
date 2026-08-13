import { initializeApp, getApps } from "firebase-admin/app";
import { getFirestore, FieldValue, Timestamp } from "firebase-admin/firestore";

if (getApps().length === 0) initializeApp();

export const db = getFirestore();
export { FieldValue, Timestamp };

export const players     = () => db.collection("players");
export const leaderboard = () => db.collection("leaderboard");
export const sentinels   = () => db.collection("sentinels");
export const sessions    = () => db.collection("sessions");
export const claims      = () => db.collection("claims");
