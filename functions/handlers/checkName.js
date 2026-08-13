import { onCall } from "firebase-functions/v2/https";
import { players } from "../lib/db.js";
import { isValidName, nameKey } from "../lib/names.js";

export const checkName = onCall({ enforceAppCheck: true }, async (request) => {
  const name = request.data?.name;
  if (!isValidName(name)) return { available: false, reason: "invalid_name" };

  const snap = await players().doc(nameKey(name)).get();
  if (!snap.exists) return { available: true, claimable: false };

  const player = snap.data();

  // Already owned by a keypair or a signed-in guest.
  if (player.publicKey || player.uid) return { available: false, claimable: false };

  // Imported name with no owner: legacy names are open, the three migrated
  // key-holder names need a claim code.
  return {
    available: false,
    claimable: true,
    requiresCode: Boolean(player.claimRequired),
    score: player.importedScore ?? null,
    level: player.importedLevel ?? null,
  };
});
