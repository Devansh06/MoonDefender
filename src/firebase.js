// Lazy Firebase SDK loader.
//
// The SDK is fetched from gstatic on first use, never at module load. This
// matters: firebase-firestore.js imports firebase-app.js by absolute URL, so
// it cannot be precached by the service worker. A static import here would
// make main.js fail to load offline and break the whole game. Loading lazily
// means an offline player simply gets no leaderboard, and still plays.

import { FIREBASE_CONFIG, RECAPTCHA_SITE_KEY, FUNCTIONS_REGION } from "./config.js";

const SDK = "https://www.gstatic.com/firebasejs/12.9.0";

let _loading = null;

function configured() {
  return Boolean(FIREBASE_CONFIG.projectId) && !FIREBASE_CONFIG.apiKey.startsWith("REPLACE");
}

async function load() {
  const [appMod, fsMod, fnMod, acMod, authMod] = await Promise.all([
    import(`${SDK}/firebase-app.js`),
    import(`${SDK}/firebase-firestore.js`),
    import(`${SDK}/firebase-functions.js`),
    import(`${SDK}/firebase-app-check.js`),
    import(`${SDK}/firebase-auth.js`),
  ]);

  const app = appMod.initializeApp(FIREBASE_CONFIG);

  // Local development: register a debug token from the App Check console.
  if (location.hostname === "localhost" || location.hostname === "127.0.0.1") {
    self.FIREBASE_APPCHECK_DEBUG_TOKEN = true;
  }

  acMod.initializeAppCheck(app, {
    provider: new acMod.ReCaptchaEnterpriseProvider(RECAPTCHA_SITE_KEY),
    isTokenAutoRefreshEnabled: true,
  });

  return {
    app,
    db: fsMod.getFirestore(app),
    fns: fnMod.getFunctions(app, FUNCTIONS_REGION),
    auth: authMod.getAuth(app),
    fs: fsMod,
    fn: fnMod,
    authApi: authMod,
  };
}

// Returns the initialized SDK bundle, or null if unavailable (offline,
// blocked, or unconfigured). Never throws.
export async function firebase() {
  if (!configured()) return null;
  if (!_loading) {
    _loading = load().catch((err) => {
      console.warn("Firebase SDK unavailable:", err);
      _loading = null;
      return null;
    });
  }
  return _loading;
}

export function isConfigured() {
  return configured();
}
