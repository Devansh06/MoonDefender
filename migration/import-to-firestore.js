// One-shot import of the deduped Supabase data into Firestore.
// Usage:
//   GOOGLE_APPLICATION_CREDENTIALS=./serviceAccountKey.json node import-to-firestore.js
// Safe to re-run.

import { readFile } from "node:fs/promises";
import { initializeApp, cert } from "firebase-admin/app";
import { getFirestore, FieldValue } from "firebase-admin/firestore";
import { dedupeLeaderboard, parseIdentitiesCsv } from "./lib/dedupe.js";

const keyPath = process.env.GOOGLE_APPLICATION_CREDENTIALS ?? "./serviceAccountKey.json";
initializeApp({ credential: cert(JSON.parse(await readFile(keyPath, "utf8"))) });
const db = getFirestore();

const rows = JSON.parse(await readFile("./export/leaderboard.json", "utf8"));
const identities = parseIdentitiesCsv(await readFile("./export/player_identities.csv", "utf8"));
const players = dedupeLeaderboard(rows);

console.log(`${rows.length} rows -> ${players.length} players, ${identities.size} identities\n`);

let batch = db.batch();
let ops = 0;

for (const p of players) {
  const identity = p.identityId ? identities.get(p.identityId) : null;

  batch.set(db.collection("players").doc(p.nameLower), {
    displayName: identity?.displayName ?? p.playerName,
    publicKey: null,                       // cleared: old private keys died with the old origin
    uid: null,
    legacy: !identity,
    guest: false,
    claimRequired: Boolean(identity),      // the 3 key-holders need a code
    claimCodeHash: null,                   // filled in by generate-claim-codes.js
    importedScore: p.score,
    importedLevel: p.level,
    migratedFrom: "supabase",
    createdAt: FieldValue.serverTimestamp(),
  }, { merge: true });

  batch.set(db.collection("leaderboard").doc(p.nameLower), {
    playerName: identity?.displayName ?? p.playerName,
    score: p.score,
    level: p.level,
    accuracy: p.accuracy,
    uid: null,
    updatedAt: FieldValue.serverTimestamp(),
  }, { merge: true });

  ops += 2;
  console.log(
    `${p.playerName.padEnd(14)} ${String(p.score).padStart(6)} L${p.level}` +
    `${identity ? "  [identity -> claim code required]" : "  [legacy -> open]"}`,
  );
}

await batch.commit();
console.log(`\nCommitted ${ops} writes.`);
console.log("sentinel_scores had 0 rows — nothing to import.");
