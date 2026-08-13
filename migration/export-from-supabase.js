// Pulls the publicly-readable Supabase tables to migration/export/.
// player_identities is RLS-locked and must be exported from the dashboard
// as CSV by the project owner — see the design doc.

import { mkdir, writeFile } from "node:fs/promises";

const SUPABASE_URL = "https://gnijgvmzwghbtihlgaae.supabase.co";
const ANON_KEY = "sb_publishable_BeaUuXeg72X4GUDzQTc_CA_GHeInj1t";
const OUT_DIR = new URL("./export/", import.meta.url);

async function fetchTable(table) {
  const res = await fetch(`${SUPABASE_URL}/rest/v1/${table}?select=*`, {
    headers: { apikey: ANON_KEY, Authorization: `Bearer ${ANON_KEY}` },
  });
  if (!res.ok) throw new Error(`${table}: HTTP ${res.status}`);
  return res.json();
}

await mkdir(OUT_DIR, { recursive: true });

for (const table of ["leaderboard", "sentinel_scores"]) {
  const rows = await fetchTable(table);
  const path = new URL(`./${table}.json`, OUT_DIR);
  await writeFile(path, JSON.stringify(rows, null, 2));
  console.log(`${table}: ${rows.length} rows -> ${path.pathname}`);
}

console.log("\nReminder: player_identities.csv must be exported from the");
console.log("Supabase dashboard (Table Editor -> Export CSV) into the same folder.");
