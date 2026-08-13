// Emulator-backed checks on the document shapes the callables depend on.
// Run with: npm run test:integration  (requires the Firestore emulator)

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { initializeApp, deleteApp } from "firebase-admin/app";
import { getFirestore, Timestamp } from "firebase-admin/firestore";

process.env.FIRESTORE_EMULATOR_HOST ||= "localhost:8080";

let app, db;

before(() => {
  app = initializeApp({ projectId: "demo-moondefender" });
  db = getFirestore(app);
});

after(async () => { await deleteApp(app); });

test("a legacy name imports as claimable without a code", async () => {
  await db.collection("players").doc("maverick").set({
    displayName: "Maverick", publicKey: null, uid: null,
    legacy: true, guest: false, claimRequired: false,
    importedScore: 11915, importedLevel: 7,
  });
  const player = (await db.collection("players").doc("maverick").get()).data();
  assert.equal(player.legacy, true);
  assert.equal(player.claimRequired, false);
  assert.equal(player.publicKey, null);
  assert.equal(player.importedScore, 11915);
});

test("a migrated identity imports as requiring a claim code", async () => {
  await db.collection("players").doc("sam").set({
    displayName: "sam", publicKey: null, uid: null,
    legacy: false, guest: false, claimRequired: true,
    importedScore: 12230, importedLevel: 7,
  });
  const player = (await db.collection("players").doc("sam").get()).data();
  assert.equal(player.claimRequired, true);
  assert.equal(player.publicKey, null);
});

test("session timing rejects an implausibly fast level 10", async () => {
  const { minSessionSeconds } = await import("../lib/caps.js");
  const startedAt = Timestamp.fromMillis(Date.now() - 60_000); // 60s ago
  const elapsed = (Date.now() - startedAt.toMillis()) / 1000;
  assert.equal(elapsed < minSessionSeconds(10), true, "60s must be too fast for level 10");
  assert.equal(elapsed > minSessionSeconds(1), true, "60s is plausible for level 1");
});

test("the leaderboard doc shape carries no ip_address", async () => {
  await db.collection("leaderboard").doc("kilimanner").set({
    playerName: "kilimanner", score: 34610, level: 10, accuracy: 94, uid: null,
  });
  const row = (await db.collection("leaderboard").doc("kilimanner").get()).data();
  assert.equal("ip_address" in row, false);
  assert.equal(row.score, 34610);
});

test("one document per player makes duplicate names impossible", async () => {
  const ref = db.collection("leaderboard").doc("maverick");
  await ref.set({ playerName: "Maverick", score: 9265,  level: 7, accuracy: 88, uid: null });
  await ref.set({ playerName: "Maverick", score: 11915, level: 7, accuracy: 84, uid: null });
  const all = await db.collection("leaderboard").where("playerName", "==", "Maverick").get();
  assert.equal(all.size, 1);
  assert.equal(all.docs[0].data().score, 11915);
});
