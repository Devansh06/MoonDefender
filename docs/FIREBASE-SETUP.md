# Firebase Setup — What You Need To Do

Everything in the codebase is built and tested. These are the steps only you can do,
because they need your Google login. Work top to bottom.

**Two different websites are involved, and that's the confusing part:**

| Console | URL | Used for |
|---|---|---|
| **Firebase console** | https://console.firebase.google.com | Steps 1, 2, 3, 5 |
| **Google Cloud console** | https://console.cloud.google.com | Step 4 only (reCAPTCHA) |

They are the same underlying project — a Firebase project *is* a Google Cloud project
with a friendlier interface on top. Firebase console hides most of the complexity;
reCAPTCHA Enterprise is one of the few things that only exists on the Cloud side.
Make sure the project selector at the top of **both** says `moon-defender`.

---

## Step 1 — Copy your Firebase config

**Where:** Firebase console → pick the `moon-defender` project → click the **gear icon** ⚙️
next to "Project Overview" (top-left) → **Project settings** → stay on the **General** tab →
scroll to the bottom, to the **"Your apps"** section.

**If you see a web app already listed** (icon `</>`), click it, then select the
**Config** radio button. You'll see a code block like this:

```js
const firebaseConfig = {
  apiKey: "AIzaSy...",
  authDomain: "moon-defender.firebaseapp.com",
  projectId: "moon-defender",
  storageBucket: "moon-defender.firebasestorage.app",
  messagingSenderId: "123456789012",
  appId: "1:123456789012:web:abc123def456",
  measurementId: "G-ABC123"
};
```

**If you see no app yet:** click **Add app** → choose the **`</>` (Web)** icon →
nickname it `Moon Defender Web` → **tick "Also set up Firebase Hosting"** → Register app.
The config block appears on the next screen.

**What to do with it:** open `src/config.js` and replace the seven `REPLACE_ME` values.
Keep the exact key names. These values are public and safe to commit — the security
boundary is server-side, same as your old Supabase anon key.

---

## Step 2 — Confirm Firestore exists

**Where:** Firebase console → left sidebar → **Build** → **Firestore Database**.

- If it shows a table/empty database view, you're done — skip ahead.
- If it shows a **"Create database"** button, click it and choose:
  - **Standard edition** (not Enterprise)
  - **Production mode** (not test mode)
  - Location **`asia-south1` (Mumbai)** — ⚠️ **this can never be changed later**

---

## Step 3 — Enable the two sign-in methods

**Where:** Firebase console → **Build** → **Authentication**.

If you've never opened it, click **Get started** first. Then go to the
**Sign-in method** tab and enable **two** providers:

1. **Anonymous** — click it, flip the toggle to Enabled, Save.
   Every player silently gets an identity; this is what owns their session and score.
2. **Google** — click it, flip Enabled, pick a **support email** from the dropdown
   (your own address is fine), Save.
   This is what lets a player keep their callsign across devices.

---

## Step 4 — Create the reCAPTCHA Enterprise key

This is the one on the **other** website.

**Where:** https://console.cloud.google.com → make sure the project dropdown in the
blue top bar says **moon-defender** → use the search bar at the top and type
**"reCAPTCHA"** → open **reCAPTCHA Enterprise**.

First visit will ask you to **Enable the API** — click that and wait a moment.

Then **Create key**:
- Display name: `moon-defender-web`
- Application type: **Website**
- Domains — add **both** of these, one per line:
  - `moon-defender.web.app`
  - `localhost`
- Leave the other options at their defaults → **Create**

Copy the **Key ID** it gives you (a long string). Put it in `src/config.js` as
`RECAPTCHA_SITE_KEY`.

**Then register it with App Check:** back on the Firebase console →
**Build** → **App Check** → **Apps** tab → find your web app → click it →
choose **reCAPTCHA Enterprise** → paste the key ID → Save.

⚠️ **Leave enforcement OFF for now.** There's a separate "Enforce" button per service.
Turning it on before real traffic is verified will lock out your own players.
We enable it about a week after launch.

---

## Step 5 — Download the service account key

**Where:** Firebase console → ⚙️ **Project settings** → **Service accounts** tab →
**Generate new private key** → confirm.

A `.json` file downloads. **Move it to `e:\MoonDefender\migration\serviceAccountKey.json`.**

This one is a real secret — it bypasses all security rules. It is already in
`.gitignore` so it cannot be committed by accident. Don't paste its contents anywhere.

---

## Step 6 — Log in the CLI

Open any terminal and run:

```
firebase login
```

A browser window opens; approve it. This is interactive, which is why it can't be
automated. `firebase-tools` is already installed (v15.26.0).

---

## When all six are done

Tell me, and I'll run the remaining steps:

```
firebase deploy --only firestore:rules,firestore:indexes,functions
cd migration && npm run import      # imports your 12 players
cd migration && npm run codes       # prints 3 claim codes
firebase deploy --only hosting
```

Then I'll smoke-test a real game on `moon-defender.web.app` and hand you the three
claim codes for `sam`, `Gaivurshi` and `Arkorrider11`.

---

## One thing that needs a decision later

The Firestore **TTL policy** cleans up old game sessions automatically. It can only be
set after the `sessions` collection exists — i.e. after the first game is played.

**Where, once there is data:** Firebase console → Firestore Database → **TTL** tab →
**Create policy** → collection `sessions`, field `expiresAt`.

Skipping it isn't dangerous, it just means session documents accumulate forever.

---

## Note on your Java version

The Firebase emulator needs **JDK 21+**; you have Java 8 installed. I did *not* change
your system Java, in case something else depends on 8 — I used a throwaway JDK 21 in a
temp folder to run the tests.

If you want to run `firebase emulators:start` yourself later, either install JDK 21+
system-wide, or set `JAVA_HOME` for that one command.
