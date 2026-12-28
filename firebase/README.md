# Phone remotes: Firebase setup

Phone remotes in Play use a free Firebase project (Google) to pass taps from
phones to the table. The table stays in charge: phones only send changes, and
the table checks each one before it counts.

## One-time setup

1. Go to https://console.firebase.google.com and create a project. Google
   Analytics isn't needed.
2. **Build → Realtime Database → Create database.** Pick the US location and
   start in **locked mode**. (Done for project mtgsme-play.)
3. On the database's **Rules** tab, paste everything in `database.rules.json`
   from this folder and press **Publish**.
4. **Build → Authentication → Get started → Sign-in method → Anonymous →
   Enable.** Players never sign in; each phone gets a throwaway id.
5. **Project settings (gear) → Your apps → Web (`</>`).** Give it any nickname
   (no Hosting needed). Copy the `firebaseConfig` values.
6. Paste them into `docs/firebase-config.js`:

```js
window.MTGSME_FIREBASE = window.MTGSME_FIREBASE || {
  apiKey: "...",
  authDomain: "....firebaseapp.com",
  databaseURL: "https://...firebasedatabase.app",   // or ...firebaseio.com
  projectId: "...",
  appId: "..."
};
```

These values aren't secret. Every Firebase web app sends them to the browser.
The rules are what keep games private.

## What the rules allow

- Nobody can list games. You can only open a game by its 6-character code.
- Only the table that made a game can change what it shows, lock it or delete it.
- A phone can join only while joining is open, can take only a free player, and
  can send only small, checked changes (life, commander damage, counters,
  clock, name).
- Games stop being readable or writable 24 hours after they start. Stopping
  phone remotes or ending the game deletes it right away.

## Optional: cap leftover data

Games that were never stopped sit unreadable after 24 hours. They're tiny, but
you can delete the whole `rooms` node in the console's Data tab any time.

## Updating the bundled SDK

`docs/vendor/firebase.js` and `docs/vendor/qrcode.js` are built by
`tools/build_vendor.sh` (versions pinned there). Tests: `bash tools/tests/remote.sh`
runs the rules checks and a table-plus-three-phones test against the emulator.
