/* Firebase settings for phone remotes in Play (see firebase/README.md).
 * These values are not secret: every Firebase web app ships them to the browser.
 * What keeps games private is the database rules in firebase/database.rules.json. */
window.MTGSME_FIREBASE = window.MTGSME_FIREBASE || {
  apiKey: "AIzaSyD1uF9HvBJaxHRYoeaoJFh27Li_TPBiepE",
  authDomain: "mtgsme-play.firebaseapp.com",
  databaseURL: "https://mtgsme-play-default-rtdb.firebaseio.com",
  projectId: "mtgsme-play",
  storageBucket: "mtgsme-play.firebasestorage.app",
  messagingSenderId: "699110766223",
  appId: "1:699110766223:web:4cc3814c881d6892d6e2fa",
};
/* Phone suggestions also go to this ntfy.sh topic, so Jason gets a notification on his phone.
 * Anyone who knows the name can read them, and the name is in this public file. They're only game ideas. */
window.MTGSME_NTFY = window.MTGSME_NTFY ?? "https://ntfy.sh/mtgsme-ideas-6lthZ1ErZNZOxGNoSSl8FX4M";
