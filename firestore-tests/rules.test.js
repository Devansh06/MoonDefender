import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  initializeTestEnvironment,
  assertFails,
  assertSucceeds,
} from "@firebase/rules-unit-testing";
import { doc, getDoc, setDoc } from "firebase/firestore";

let testEnv;

before(async () => {
  testEnv = await initializeTestEnvironment({
    projectId: "demo-moondefender",
    firestore: { rules: readFileSync("../firestore.rules", "utf8") },
  });
});

after(async () => { await testEnv.cleanup(); });

test("anyone can read the leaderboard", async () => {
  const db = testEnv.unauthenticatedContext().firestore();
  await assertSucceeds(getDoc(doc(db, "leaderboard/sam")));
});

test("anyone can read the sentinel board", async () => {
  const db = testEnv.unauthenticatedContext().firestore();
  await assertSucceeds(getDoc(doc(db, "sentinels/sam")));
});

test("nobody can write the leaderboard, even signed in", async () => {
  const db = testEnv.authenticatedContext("uid-1").firestore();
  await assertFails(setDoc(doc(db, "leaderboard/sam"), { score: 999999 }));
});

test("nobody can write the sentinel board", async () => {
  const db = testEnv.authenticatedContext("uid-1").firestore();
  await assertFails(setDoc(doc(db, "sentinels/sam"), { survivalSeconds: 999999 }));
});

test("nobody can read player identities", async () => {
  const db = testEnv.authenticatedContext("uid-1").firestore();
  await assertFails(getDoc(doc(db, "players/sam")));
});

test("nobody can read or write sessions", async () => {
  const db = testEnv.authenticatedContext("uid-1").firestore();
  await assertFails(getDoc(doc(db, "sessions/abc")));
  await assertFails(setDoc(doc(db, "sessions/abc"), { submitted: false }));
});

test("nobody can write the claims audit log", async () => {
  const db = testEnv.authenticatedContext("uid-1").firestore();
  await assertFails(setDoc(doc(db, "claims/x"), { nameLower: "sam" }));
});

test("unlisted collections are denied", async () => {
  const db = testEnv.authenticatedContext("uid-1").firestore();
  await assertFails(getDoc(doc(db, "anything/else")));
});
