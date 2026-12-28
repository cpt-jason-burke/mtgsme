// Checks the Firebase security rules for phone remotes (firebase/database.rules.json) against the local emulator.
// Run with: bash tools/tests/remote.sh   (it installs the emulator in /tmp and starts it)
import { initializeApp } from "firebase/app";
import { getDatabase, connectDatabaseEmulator, ref, get, set, update, remove, push, serverTimestamp } from "firebase/database";

// Each "device" signs in with a made-up id through the emulator's mock token, the way anonymous sign-in gives each phone its own id.
const NS = "demo-mtg-default-rtdb";
let n = 0;
async function user() {
  const uid = "user" + n + "x" + Math.random().toString(36).slice(2, 8);
  const app = initializeApp({ projectId: "demo-mtg", databaseURL: "http://127.0.0.1:9000?ns=" + NS }, "u" + n++);
  const db = getDatabase(app); connectDatabaseEmulator(db, "127.0.0.1", 9000, { mockUserToken: { user_id: uid, sub: uid } });
  return { uid, db, r: (p) => ref(db, p) };
}
// a request with no sign-in at all, straight to the REST endpoint
const restGet = (p) => fetch("http://127.0.0.1:9000/" + p + ".json?ns=" + NS).then((x) => { if (!x.ok) throw new Error("permission denied " + x.status); return x.json(); });
let pass = 0, fail = 0;
async function allow(name, p) { try { await p; pass++; } catch (e) { fail++; console.log("FAIL (should be allowed) " + name + ": " + e.message); } }
async function deny(name, p) { try { await p; fail++; console.log("FAIL (should be denied) " + name); } catch (e) { if (/permission|PERMISSION/i.test(e.message)) pass++; else { fail++; console.log("FAIL (wrong error) " + name + ": " + e.message); } } }

const host = await user(), p1 = await user(), p2 = await user(), stranger = await user();
const C = "ABC234", R = "rooms/" + C;
const room = (h) => ({ host: h.uid, created: serverTimestamp(), open: true, state: { rev: 1, players: [{ id: 0, name: "A", life: 40 }, { id: 1, name: "B", life: 40 }] } });

await deny("bad code shape", set(host.r("rooms/abc"), room(host)));
await deny("room with someone else as host", set(host.r(R), room(p1)));
await deny("room with a made-up time", set(host.r(R), { ...room(host), created: 5 }));
await deny("room with extra junk", set(host.r(R), { ...room(host), junk: 1 }));
await allow("host makes a room", set(host.r(R), room(host)));
await deny("a second device takes the same code", set(p1.r(R), room(p1)));
await deny("host overwrites the whole room", set(host.r(R), room(host)));

await deny("signed-out reader", restGet(R));
await deny("stranger reads the room", get(stranger.r(R)));
await deny("stranger reads the state", get(stranger.r(R + "/state")));
await deny("anyone lists all rooms", get(stranger.r("rooms")));
await deny("anyone reads the root", get(host.r("/")));
await deny("stranger writes the state", set(stranger.r(R + "/state"), { rev: 9, players: [] }));
await deny("stranger takes a seat without joining", set(stranger.r(R + "/seats/0"), stranger.uid));
await deny("stranger sends a change without joining", push(stranger.r(R + "/ops"), { uid: stranger.uid, a: "life", d: -5, t: serverTimestamp() }));
await deny("stranger adds someone else as a member", set(stranger.r(R + "/members/" + p1.uid), serverTimestamp()));
await deny("stranger deletes the room", remove(stranger.r(R)));

await allow("phone 1 joins", set(p1.r(R + "/members/" + p1.uid), serverTimestamp()));
await allow("phone 1 reads the room", get(p1.r(R)));
await deny("phone 1 writes the state", set(p1.r(R + "/state/rev"), 99));
await deny("phone 1 closes joining", set(p1.r(R + "/open"), false));
await deny("phone 1 deletes the room", remove(p1.r(R)));
await allow("phone 1 takes seat 0", set(p1.r(R + "/seats/0"), p1.uid));
await deny("phone 1 takes seat 9", set(p1.r(R + "/seats/9"), p1.uid));
await allow("phone 2 joins", set(p2.r(R + "/members/" + p2.uid), serverTimestamp()));
await deny("phone 2 takes phone 1's seat", set(p2.r(R + "/seats/0"), p2.uid));
await deny("phone 2 frees phone 1's seat", remove(p2.r(R + "/seats/0")));
await deny("phone 2 puts phone 1 in a seat", set(p2.r(R + "/seats/1"), p1.uid));
await allow("phone 2 takes seat 1", set(p2.r(R + "/seats/1"), p2.uid));
await allow("phone 2 frees its seat", remove(p2.r(R + "/seats/1")));
await allow("phone 2 takes seat 1 again", set(p2.r(R + "/seats/1"), p2.uid));

await allow("phone 1 sends a life change", push(p1.r(R + "/ops"), { uid: p1.uid, a: "life", d: -3, t: serverTimestamp() }));
await allow("phone 1 sends commander damage", push(p1.r(R + "/ops"), { uid: p1.uid, a: "cmd", from: 1, slot: 0, d: 1, t: serverTimestamp() }));
await allow("phone 1 renames", push(p1.r(R + "/ops"), { uid: p1.uid, a: "name", s: "Jason", t: serverTimestamp() }));
await deny("phone 1 sends as phone 2", push(p1.r(R + "/ops"), { uid: p2.uid, a: "life", d: -3, t: serverTimestamp() }));
await deny("phone 1 sends an unknown action", push(p1.r(R + "/ops"), { uid: p1.uid, a: "wipe", t: serverTimestamp() }));
await deny("phone 1 sends a huge change", push(p1.r(R + "/ops"), { uid: p1.uid, a: "life", d: -9999, t: serverTimestamp() }));
await deny("phone 1 sends extra fields", push(p1.r(R + "/ops"), { uid: p1.uid, a: "life", d: 1, t: serverTimestamp(), x: "y" }));
await allow("phone 1 picks a long funny name", push(p1.r(R + "/ops"), { uid: p1.uid, a: "name", s: "x".repeat(40), t: serverTimestamp() }));
await deny("phone 1 sends a too-long name", push(p1.r(R + "/ops"), { uid: p1.uid, a: "name", s: "x".repeat(41), t: serverTimestamp() }));
await allow("phone 1 picks background art", push(p1.r(R + "/ops"), { uid: p1.uid, a: "art", n: "Atraxa, Praetors' Voice", t: serverTimestamp() }));
await deny("phone 1 sends a very long card name", push(p1.r(R + "/ops"), { uid: p1.uid, a: "art", n: "x".repeat(200), t: serverTimestamp() }));
const ops = (await get(host.r(R + "/ops"))).val() || {};
const first = Object.keys(ops)[0];
await deny("phone 1 deletes a change", remove(p1.r(R + "/ops/" + first)));
await deny("phone 1 edits a change", set(p1.r(R + "/ops/" + first + "/d"), -20));
await allow("host deletes a change it applied", remove(host.r(R + "/ops/" + first)));

// the suggestion box: phones in the room write, only the table reads
const I = "ideas/" + C;
const idea = (u, text) => ({ uid: u.uid, who: "B", text, t: serverTimestamp() });
await allow("phone 1 sends a suggestion", push(p1.r(I), idea(p1, "More counters")));
await deny("stranger sends a suggestion without joining", push(stranger.r(I), idea(stranger, "spam")));
await deny("phone 1 sends one as phone 2", push(p1.r(I), idea(p2, "not mine")));
await deny("an empty suggestion", push(p1.r(I), idea(p1, "")));
await deny("a suggestion over 500 letters", push(p1.r(I), idea(p1, "x".repeat(501))));
await deny("a suggestion with extra junk", push(p1.r(I), { ...idea(p1, "hi"), junk: 1 }));
await deny("phone 1 reads the suggestions", get(p1.r(I)));
await deny("phone 2 reads the suggestions", get(p2.r(I)));
await deny("signed-out reader of the suggestions", restGet(I));
const ideaKey = Object.keys((await get(host.r(I))).val() || {})[0];
if (!ideaKey) { fail++; console.log("FAIL the table can't read the suggestion"); } else pass++;
await deny("phone 1 deletes its suggestion", remove(p1.r(I + "/" + ideaKey)));
await deny("phone 1 changes its suggestion", set(p1.r(I + "/" + ideaKey + "/text"), "changed"));
await allow("table deletes a suggestion it saved", remove(host.r(I + "/" + ideaKey)));
await allow("phone 1 sends another", push(p1.r(I), idea(p1, "Dark mode")));
await deny("phone 1 deletes all suggestions", remove(p1.r(I)));
await allow("table deletes all suggestions", remove(host.r(I)));

const S = "suggestions";
const sug = (text, who = "B") => ({ who, text, t: serverTimestamp() });
await allow("phone 1 adds a public copy", set(p1.r(S + "/k1"), sug("More counters")));
await allow("anyone reads the public copies with no sign-in", restGet(S));
await deny("public copy can't be overwritten", set(p2.r(S + "/k1"), sug("changed")));
await deny("public copy can't be deleted", remove(p1.r(S + "/k1")));
await deny("public copies can't be wiped", remove(host.r(S)));
await deny("an empty public copy", set(p1.r(S + "/k2"), sug("")));
await deny("a public copy over 500 letters", set(p1.r(S + "/k3"), sug("x".repeat(501))));
await deny("a public copy with a device id", set(p1.r(S + "/k4"), { ...sug("hi"), uid: p1.uid }));
await deny("a public copy with a made-up time", set(p1.r(S + "/k5"), { who: "B", text: "hi", t: 5 }));
await deny("a public copy without signing in", fetch("http://127.0.0.1:9000/" + S + "/k6.json?ns=" + NS, { method: "PUT", body: JSON.stringify({ text: "hi", t: { ".sv": "timestamp" } }) }).then((x) => { if (!x.ok) throw new Error("permission denied " + x.status); }));
await deny("other parts stay private", restGet(R));

await allow("host closes joining", set(host.r(R + "/open"), false));
await deny("new phone can't join a closed room", set(stranger.r(R + "/members/" + stranger.uid), serverTimestamp()));
await allow("host rewrites the seats", set(host.r(R + "/seats"), { 1: p1.uid, 0: p2.uid }));
await allow("host updates the state", update(host.r(R + "/state"), { rev: 2 }));
await allow("host removes phone 2", remove(host.r(R + "/members/" + p2.uid)));
await deny("removed phone 2 reads the room", get(p2.r(R)));
await deny("removed phone 2 sends a change", push(p2.r(R + "/ops"), { uid: p2.uid, a: "life", d: 1, t: serverTimestamp() }));
await allow("phone 1 leaves", remove(p1.r(R + "/members/" + p1.uid)));
await allow("host deletes the room", remove(host.r(R)));
await deny("nothing is left to read", get(p1.r(R)));

console.log(pass + " passed, " + fail + " failed");
process.exit(fail ? 1 : 0);
