import { test } from "node:test";
import assert from "node:assert/strict";
import { dedupeLeaderboard, parseIdentitiesCsv } from "../lib/dedupe.js";

const ROWS = [
  { player_name: "kilimanner", score: 34610, level: 10, accuracy: 94, player_identity_id: null },
  { player_name: "Maverick",   score: 11915, level: 7,  accuracy: 84, player_identity_id: null },
  { player_name: "Maverick",   score: 9985,  level: 7,  accuracy: 88, player_identity_id: null },
  { player_name: "Maverick",   score: 9265,  level: 7,  accuracy: 88, player_identity_id: null },
  { player_name: "kili",       score: 17860, level: 8,  accuracy: 92, player_identity_id: null },
  { player_name: "Kili",       score: 1860,  level: 2,  accuracy: 94, player_identity_id: null },
  { player_name: "sam",        score: 12230, level: 7,  accuracy: 84, player_identity_id: "068ba432-1c42-479c-81c6-152f166dbf11" },
];

test("collapses duplicates to the best score per name", () => {
  const out = dedupeLeaderboard(ROWS);
  const mav = out.find((r) => r.nameLower === "maverick");
  assert.equal(mav.score, 11915);
  assert.equal(mav.level, 7);
  assert.equal(mav.accuracy, 84);
});

test("dedupes case-insensitively, keeping the higher score's casing", () => {
  const out = dedupeLeaderboard(ROWS);
  const kili = out.filter((r) => r.nameLower === "kili");
  assert.equal(kili.length, 1);
  assert.equal(kili[0].score, 17860);
  assert.equal(kili[0].playerName, "kili");
});

test("produces one row per distinct lowercased name", () => {
  const out = dedupeLeaderboard(ROWS);
  assert.equal(out.length, 4); // kilimanner, maverick, kili, sam
  assert.equal(new Set(out.map((r) => r.nameLower)).size, 4);
});

test("preserves the identity id so keys can be joined later", () => {
  const out = dedupeLeaderboard(ROWS);
  const sam = out.find((r) => r.nameLower === "sam");
  assert.equal(sam.identityId, "068ba432-1c42-479c-81c6-152f166dbf11");
  assert.equal(out.find((r) => r.nameLower === "maverick").identityId, null);
});

test("never carries the ip_address field through", () => {
  const withIp = [{ player_name: "x", score: 1, level: 1, accuracy: 1, ip_address: "1.2.3.4", player_identity_id: null }];
  const out = dedupeLeaderboard(withIp);
  assert.equal("ip_address" in out[0], false);
  assert.equal(JSON.stringify(out).includes("1.2.3.4"), false);
});

test("handles an empty table", () => {
  assert.deepEqual(dedupeLeaderboard([]), []);
});

test("parseIdentitiesCsv extracts names and quoted JSON public keys", () => {
  const csv = [
    "id,display_name,public_key,created_at",
    '068ba432-1c42-479c-81c6-152f166dbf11,sam,"{""x"":""AAA"",""y"":""BBB"",""crv"":""P-256"",""kty"":""EC""}",2026-08-04 09:48:56+00',
  ].join("\n");
  const map = parseIdentitiesCsv(csv);
  const entry = map.get("068ba432-1c42-479c-81c6-152f166dbf11");
  assert.equal(entry.displayName, "sam");
  assert.equal(entry.publicKey.x, "AAA");
  assert.equal(entry.publicKey.crv, "P-256");
});
