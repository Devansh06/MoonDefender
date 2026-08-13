// Anonymous Firebase Auth. Every player gets a Google-issued UID, which the
// Cloud Functions use to own sessions, rate-limit, and identify guests.
// This UID is also the upgrade path to real Google sign-in below.

import { firebase } from "./firebase.js";

let _ready = null;

// Resolves to the signed-in user, or null if auth is unavailable.
export async function authReady() {
  if (!_ready) {
    _ready = (async () => {
      const fb = await firebase();
      if (!fb) return null;
      try {
        if (fb.auth.currentUser) return fb.auth.currentUser;
        const cred = await fb.authApi.signInAnonymously(fb.auth);
        return cred.user;
      } catch (err) {
        console.warn("Anonymous sign-in failed:", err);
        return null;
      }
    })();
  }
  return _ready;
}

export async function currentUid() {
  const user = await authReady();
  return user?.uid ?? null;
}

// ── Google account linking ────────────────────────────────────────────────────
// Linking preserves the anonymous UID, so the player's existing leaderboard
// entry and name ownership carry over untouched. Afterwards, signing in with
// the same Google account on any device returns that same UID.

export async function googleStatus() {
  const user = await authReady();
  if (!user) return { available: false, linked: false, email: null };
  const google = user.providerData?.find((p) => p.providerId === "google.com");
  return { available: true, linked: Boolean(google), email: google?.email ?? null };
}

// Returns { linked, reason?, switchedAccount? }.
export async function linkGoogle() {
  const fb = await firebase();
  if (!fb) return { linked: false, reason: "offline" };
  const user = await authReady();
  if (!user) return { linked: false, reason: "no_auth" };

  const provider = new fb.authApi.GoogleAuthProvider();

  try {
    await fb.authApi.linkWithPopup(user, provider);
    _ready = Promise.resolve(fb.auth.currentUser);
    return { linked: true, switchedAccount: false };
  } catch (err) {
    // This Google account is already an existing player account. Sign into it
    // instead — the player keeps that identity, not the throwaway anon one.
    if (err?.code === "auth/credential-already-in-use" ||
        err?.code === "auth/email-already-in-use") {
      try {
        const cred = fb.authApi.GoogleAuthProvider.credentialFromError(err);
        if (!cred) return { linked: false, reason: "link_failed" };
        const result = await fb.authApi.signInWithCredential(fb.auth, cred);
        _ready = Promise.resolve(result.user);
        return { linked: true, switchedAccount: true };
      } catch {
        return { linked: false, reason: "link_failed" };
      }
    }
    if (err?.code === "auth/popup-closed-by-user") return { linked: false, reason: "cancelled" };
    console.warn("Google link failed:", err);
    return { linked: false, reason: "link_failed" };
  }
}
