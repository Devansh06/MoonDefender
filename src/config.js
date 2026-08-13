// Firebase backend — the leaderboard, identities and anti-cheat checks.
// These values are public by design: the authorization boundary is server-side
// (Security Rules deny every client write; Cloud Functions hold the privilege).
//
// Setup: Firebase console -> Project settings -> Your apps -> Web app -> Config

export const FIREBASE_CONFIG = {
  apiKey:            "REPLACE_ME",
  authDomain:        "moon-defender.firebaseapp.com",
  projectId:         "moon-defender",
  storageBucket:     "moon-defender.firebasestorage.app",
  messagingSenderId: "REPLACE_ME",
  appId:             "REPLACE_ME",
  measurementId:     "REPLACE_ME",
};

// reCAPTCHA Enterprise site key for App Check.
// Google Cloud Console -> reCAPTCHA Enterprise -> your Website key.
export const RECAPTCHA_SITE_KEY = "REPLACE_ME";

// Cloud Functions region — must match setGlobalOptions in functions/index.js.
export const FUNCTIONS_REGION = "asia-south1";
