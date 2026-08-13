// Generates one-time claim codes for every player doc with claimRequired.
// Prints the plaintext codes ONCE — only the hash is stored.
// Usage: GOOGLE_APPLICATION_CREDENTIALS=./serviceAccountKey.json node generate-claim-codes.js

import { readFile } from "node:fs/promises";
import { initializeApp, cert } from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";
import { generateClaimCode, hashClaimCode } from "../functions/lib/claim.js";

const keyPath = process.env.GOOGLE_APPLICATION_CREDENTIALS ?? "./serviceAccountKey.json";
initializeApp({ credential: cert(JSON.parse(await readFile(keyPath, "utf8"))) });
const db = getFirestore();

const snap = await db.collection("players").where("claimRequired", "==", true).get();

if (snap.empty) {
  console.log("No players require a claim code.");
  process.exit(0);
}

console.log("Distribute these out-of-band. They are shown only once.\n");

for (const doc of snap.docs) {
  const code = generateClaimCode();
  await doc.ref.update({ claimCodeHash: hashClaimCode(code) });
  console.log(`  ${doc.data().displayName.padEnd(14)}  ${code.slice(0, 4)}-${code.slice(4)}`);
}

console.log("\nStored hashed. Re-running issues fresh codes and invalidates the old ones.");
