// Collapses the Supabase leaderboard to one row per player, keeping the best
// score. Matching is case-insensitive, consistent with how every other part
// of the game compares names. IP addresses are deliberately dropped.

export function dedupeLeaderboard(rows) {
  const best = new Map();

  for (const row of rows) {
    const nameLower = String(row.player_name).trim().toLowerCase();
    const candidate = {
      nameLower,
      playerName: String(row.player_name).trim(),
      score: Number(row.score),
      level: Number(row.level),
      accuracy: Number(row.accuracy),
      identityId: row.player_identity_id ?? null,
    };
    const existing = best.get(nameLower);
    if (!existing || candidate.score > existing.score) best.set(nameLower, candidate);
  }

  return [...best.values()].sort((a, b) => b.score - a.score);
}

// Minimal RFC-4180 CSV parser — handles the quoted, doubled-quote JSON column
// that Supabase emits for public_key.
function parseCsvRows(text) {
  const rows = [];
  let row = [], field = "", inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') { field += '"'; i++; }
        else inQuotes = false;
      } else field += ch;
    } else if (ch === '"') inQuotes = true;
    else if (ch === ",") { row.push(field); field = ""; }
    else if (ch === "\n") { row.push(field); rows.push(row); row = []; field = ""; }
    else if (ch !== "\r") field += ch;
  }
  if (field !== "" || row.length) { row.push(field); rows.push(row); }
  return rows.filter((r) => r.some((c) => c !== ""));
}

export function parseIdentitiesCsv(text) {
  const [header, ...dataRows] = parseCsvRows(text);
  const col = (name) => header.indexOf(name);
  const idIdx = col("id"), nameIdx = col("display_name"), keyIdx = col("public_key");

  const map = new Map();
  for (const row of dataRows) {
    map.set(row[idIdx], {
      displayName: row[nameIdx],
      publicKey: JSON.parse(row[keyIdx]),
    });
  }
  return map;
}
