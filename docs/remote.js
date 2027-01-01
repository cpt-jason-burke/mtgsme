/* MTGSME phone remotes: live sync between the Play table (the host) and players' phones, through Firebase.
 *
 * How it works:
 * - The table makes a "room" with a 6-letter code. Its game stays on the table device as before;
 *   the table copies a short summary of the game (names, life, counters, commander damage, the clock's turn)
 *   into the room so phones can show it.
 * - A phone joins with the code, picks its player (a "seat") and sends small change requests ("ops"),
 *   like "my life -3". The table checks each one, applies it with the same code as a tap on the table,
 *   and deletes it. So the table always has the final say, and nothing else in the app changes.
 * - Everyone signs in anonymously (no account, no email), only so the database rules can tell devices apart.
 *   The rules (firebase/database.rules.json) let only the table and the phones that joined read a room,
 *   let a phone change only its own requests and seat, and shut a room 24 hours after it was made.
 * - Ending the game or stopping phone remotes deletes the room.
 *
 * The Firebase code (docs/vendor/firebase.js) loads only when someone starts or joins phone remotes. */
(function () {
  "use strict";
  const CHARS = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";   // no I, L, O, 0 or 1, which are easy to mix up
  const CODE_RE = /^[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{6}$/;
  const DAY = 86400000;
  const cfg = () => window.MTGSME_FIREBASE;
  let conn = null;   // promise of { F, db, uid }

  function available() { const c = cfg(); return !!(c && c.apiKey && c.databaseURL); }
  function normCode(s) { return String(s || "").toUpperCase().replace(/[^A-Z0-9]/g, "").replace(/[IL1]/g, "").replace(/[O0]/g, "").slice(0, 6); }
  function newCode() {
    const a = new Uint32Array(6); crypto.getRandomValues(a);
    return Array.from(a, (x) => CHARS[x % CHARS.length]).join("");
  }
  const joinURL = (code) => new URL("remote.html#" + code, location.href).href;

  // Loads Firebase and signs in anonymously once per page. The same anonymous id survives reloads on this device.
  // Firebase's clock once connected, so the table and phones count time from the same clock.
  let serverNow = () => Date.now();
  function connect() {
    if (conn) return conn;
    conn = (async () => {
      if (!available()) throw new Error("not-configured");
      const F = await import(new URL("vendor/firebase.js", document.baseURI).href);
      const app = F.initializeApp(cfg());
      const auth = F.getAuth(app), db = F.getDatabase(app);
      const emu = window.MTGSME_FIREBASE_EMU;   // local tests only
      if (emu && /^(127\.0\.0\.1|localhost)$/.test(location.hostname)) {
        F.connectAuthEmulator(auth, "http://" + emu.auth, { disableWarnings: true });
        F.connectDatabaseEmulator(db, emu.dbHost, emu.dbPort);
      }
      await auth.authStateReady();
      const user = auth.currentUser || (await F.signInAnonymously(auth)).user;
      const online = { v: true, cbs: [] };
      F.onValue(F.ref(db, ".info/connected"), (s) => { online.v = !!s.val(); online.cbs.forEach((f) => f(online.v)); });
      // Firebase's own clock, so a device whose clock is wrong still agrees with the server's timestamps.
      const skew = { ms: 0 };
      F.onValue(F.ref(db, ".info/serverTimeOffset"), (s) => { skew.ms = +s.val() || 0; });
      serverNow = () => Date.now() + skew.ms;
      return { F, db, uid: user.uid, online, now: serverNow };
    })();
    conn.catch(() => { conn = null; });
    return conn;
  }
  const roomRef = (c, code, sub) => c.F.ref(c.db, "rooms/" + code + (sub ? "/" + sub : ""));
  const denied = (e) => /permission/i.test(String(e && (e.code || e.message)));

  // ---------- the table ----------
  // opts: { snapshot(): the game summary, apply(op, pid): apply a phone's change, changed(): seats or phones changed }
  function Host(opts) {
    const h = { code: null, seats: {}, members: {}, open: true, online: true, error: "", ready: false };
    let c = null, offs = [], last = "", rev = 0, timer = null, waiting = false, retry = null;

    // prevCode: the room this table made before a reload. pendingMap: a new game was started before the room was
    // picked up again, so its seats are moved to the new player ids before any phone's change is applied.
    let pending = null;
    async function start(prevCode, pendingMap) {
      c = await connect();
      let code = null;
      if (prevCode && CODE_RE.test(prevCode)) {
        try {
          const s = await c.F.get(roomRef(c, prevCode));
          const v = s.val();
          if (v && v.host === c.uid && v.created > c.now() - DAY + 3600000) code = prevCode;   // keep it if it has an hour or more left
          else if (v && v.host === c.uid) await c.F.remove(roomRef(c, prevCode)).catch(() => {});
        } catch (e) { if (!denied(e)) throw e; }
      }
      if (!code) {
        for (let i = 0; i < 6 && !code; i++) {
          const k = newCode();
          try {
            await c.F.set(roomRef(c, k), { host: c.uid, created: c.F.serverTimestamp(), open: true, state: Object.assign({ rev: 1 }, opts.snapshot()) });
            code = k;
          } catch (e) { if (!denied(e)) throw e; }   // denied: that code is taken; try another
        }
        if (!code) throw new Error("no-code");
      }
      pending = code === prevCode && pendingMap ? pendingMap : null;
      h.code = code; last = ""; rev = Date.now();
      listen();
      return code;
    }
    function listen() {
      stopListening();
      const F = c.F, code = h.code;
      let gotSeats = false, gotMembers = false;
      const fail = (e) => { h.error = String(e.message || e); opts.changed(); };
      offs.push(F.onValue(roomRef(c, code, "seats"), (s) => {
        h.seats = s.val() || {};
        if (pending) { const m = pending; pending = null; h.remapSeats(m).catch(fail); return; }   // its write calls this again
        gotSeats = true; h.ready = gotMembers; opts.changed(); }, fail));
      offs.push(F.onValue(roomRef(c, code, "members"), (s) => { h.members = s.val() || {}; gotMembers = true; h.ready = gotSeats; opts.changed(); }, fail));
      offs.push(F.onValue(roomRef(c, code, "open"), (s) => { h.open = s.val() !== false; opts.changed(); }));
      // Changes from phones arrive in order. They wait until the seats are known, so each is checked against its seat.
      const queue = [];
      const drain = () => {
        if (h.code !== code) { queue.length = 0; return; }
        if (!h.ready) { if (!retry) retry = setTimeout(() => { retry = null; drain(); }, 100); return; }
        while (queue.length) {
          const s = queue.shift(), op = s.val() || {};
          const pid = Object.keys(h.seats).find((k) => h.seats[k] === op.uid);
          if (pid != null && h.members[op.uid] && !(op.t < c.now() - 900000)) { try { opts.apply(op, +pid); } catch (e) { /* a bad request is dropped */ } }
          F.remove(s.ref).catch(() => {});
        }
      };
      offs.push(F.onChildAdded(roomRef(c, code, "ops"), (s) => { queue.push(s); drain(); }));
      // Suggestions from phones: kept on this device, then taken off the database. Before those rules are
      // published, reading them is refused; the rest of the room works the same, and the table tries again
      // every 20 seconds, so publishing the rules later starts them with no reload.
      if (opts.idea) {
        let ideaOff = null, ideaTry = null;
        const watchIdeas = () => {
          ideaTry = null;
          if (h.code !== code) return;
          let refused = false;
          ideaOff = F.onChildAdded(F.ref(c.db, "ideas/" + code), (s) => {
            const v = s.val() || {};
            if (h.code !== code) return;
            if (h.ideasOff) { h.ideasOff = false; opts.changed(); }
            let kept = true;
            try { if (typeof v.text === "string" && v.text.trim()) kept = opts.idea({ uid: String(v.uid || ""), who: String(v.who || ""), text: v.text, t: +v.t || Date.now() }) !== false; } catch (e) { kept = false; }
            if (kept) F.remove(s.ref).catch(() => {});   // not kept: left for the next time this table connects
          }, (e) => {
            refused = true; ideaOff = null;
            if (h.code !== code) return;
            if (denied(e) && !h.ideasOff) { h.ideasOff = true; opts.changed(); }
            ideaTry = setTimeout(watchIdeas, 20000);
          });
          // A listen that isn't refused within a few seconds is working, even with no suggestions yet.
          setTimeout(() => { if (!refused && h.code === code && h.ideasOff) { h.ideasOff = false; opts.changed(); } }, 4000);
        };
        watchIdeas();
        offs.push(() => { if (ideaTry) clearTimeout(ideaTry); ideaTry = null; if (ideaOff) ideaOff(); ideaOff = null; });
      }
      const onl = (v) => { h.online = v; opts.changed(); if (v) publish(true); };
      c.online.cbs.push(onl); offs.push(() => { c.online.cbs = c.online.cbs.filter((f) => f !== onl); });
      publish(true);
    }
    function stopListening() { if (retry) { clearTimeout(retry); retry = null; } offs.forEach((f) => { try { f(); } catch (e) { /* already off */ } }); offs = []; }
    // Sends the game summary when it has changed, at most about 6 times a second.
    function publish(force) {
      if (!h.code || !c) return;
      if (force) last = "";
      if (timer) { waiting = true; return; }
      const snap = opts.snapshot(), s = JSON.stringify(snap);
      if (s === last) return;
      last = s;
      c.F.set(roomRef(c, h.code, "state"), Object.assign({ rev: ++rev }, snap)).catch((e) => { h.error = String(e.message || e); last = ""; opts.changed(); });
      timer = setTimeout(() => { timer = null; if (waiting) { waiting = false; publish(); } }, 160);
    }
    h.start = start;
    h.publish = publish;
    h.setOpen = (v) => c && h.code && c.F.set(roomRef(c, h.code, "open"), !!v);
    h.freeSeat = (pid) => c && h.code && c.F.remove(roomRef(c, h.code, "seats/" + pid));
    // After a new game the players get new ids; map: old id -> new id. Seats with no new player are freed.
    h.remapSeats = (map) => {
      if (!c || !h.code) return;
      const next = {};
      for (const [k, uid] of Object.entries(h.seats)) if (map[k] != null) next[map[k]] = uid;
      h.seats = next;
      return c.F.set(roomRef(c, h.code, "seats"), next);
    };
    h.kick = (uid) => c && h.code && Promise.all([
      ...Object.keys(h.seats).filter((k) => h.seats[k] === uid).map((k) => c.F.remove(roomRef(c, h.code, "seats/" + k))),
      c.F.remove(roomRef(c, h.code, "members/" + uid)),
    ]);
    h.stop = async () => {
      stopListening();
      const code = h.code; h.code = null; h.seats = {}; h.members = {}; h.ready = false;
      // suggestions first: the rules only let the table delete them while its room is still there
      if (c && code) await c.F.remove(c.F.ref(c.db, "ideas/" + code)).catch(() => {});
      if (c && code) await c.F.remove(roomRef(c, code)).catch(() => {});
      opts.changed();
    };
    return h;
  }

  // ---------- a phone ----------
  // onRoom(room or null, why): called with the room's data on every change; null when the room is gone or this phone was removed.
  function Phone(onRoom) {
    const p = { code: null, uid: null, online: true };
    let c = null, offs = [], onl = null;
    const stopListening = () => {
      offs.forEach((f) => { try { f(); } catch (e) { /* already off */ } }); offs = [];
      if (c && onl) c.online.cbs = c.online.cbs.filter((f) => f !== onl);
      onl = null;
    };
    p.join = async (code) => {
      code = normCode(code);
      if (!CODE_RE.test(code)) throw new Error("bad-code");
      c = await connect(); p.uid = c.uid;
      let room = null;
      try { room = (await c.F.get(roomRef(c, code))).val(); } catch (e) { if (!denied(e)) throw e; }   // already joined from this phone?
      if (!room) {
        try { await c.F.set(roomRef(c, code, "members/" + c.uid), c.F.serverTimestamp()); }
        catch (e) { if (denied(e)) throw new Error("no-room"); throw e; }
        room = (await c.F.get(roomRef(c, code))).val();
        if (!room) throw new Error("no-room");
      }
      p.code = code;
      stopListening();
      // The phone listens to the parts it shows, not the whole room, so other phones' taps don't send it the room again.
      const cur = { state: room.state || null, seats: room.seats || null, open: room.open };
      let gone = false;
      const end = () => { if (gone || p.code !== code) return; gone = true; stopListening(); onRoom(null, "gone"); };
      const part = (k) => (s) => {
        if (gone || p.code !== code) return;
        cur[k] = s.val();
        if (k === "state" && !cur.state) return end();   // the table deleted the room
        onRoom({ state: cur.state, seats: cur.seats || {}, open: cur.open }, "");
      };
      ["state", "seats", "open"].forEach((k) => offs.push(c.F.onValue(roomRef(c, code, k), part(k), end)));
      onl = (v) => { p.online = v; onRoom.status && onRoom.status(v); };
      c.online.cbs.push(onl);
      return room;
    };
    // Takes the new player first and lets go of the old one only after that works, so a phone is never left with none.
    p.claim = async (pid, room) => {
      const seats = (room && room.seats) || {};
      if (seats[pid] === c.uid) return;
      await c.F.set(roomRef(c, p.code, "seats/" + pid), c.uid);
      for (const k of Object.keys(seats)) if (seats[k] === c.uid && +k !== pid) await c.F.remove(roomRef(c, p.code, "seats/" + k)).catch(() => {});
    };
    p.release = (pid) => c.F.remove(roomRef(c, p.code, "seats/" + pid));
    p.idea = async (text, who) => {
      who = String(who || "").slice(0, 30); text = String(text).slice(0, 500);
      const r = c.F.push(c.F.ref(c.db, "ideas/" + p.code), { uid: c.uid, who, text, t: c.F.serverTimestamp() });
      await r;
      // A copy anyone can read (no room code, no device id), so Claude can bring new ones to Jason. Best effort: the table already has it.
      await c.F.set(c.F.ref(c.db, "suggestions/" + r.key), { who, text, t: c.F.serverTimestamp() }).catch(() => {});
      // A notification on Jason's phone. Plain text with no custom headers, so the browser sends it without a preflight. Best effort.
      const nt = window.MTGSME_NTFY;
      if (nt) fetch(nt + "?title=" + encodeURIComponent("Magic suggestion" + (who ? " from " + who : "")), { method: "POST", body: text }).catch(() => {});
    };
    p.send = (op) => c.F.push(roomRef(c, p.code, "ops"), Object.assign({}, op, { uid: c.uid, t: c.F.serverTimestamp() }));
    p.leave = async (room) => {
      stopListening();
      if (!c || !p.code) return;
      const mine = Object.keys((room && room.seats) || {}).filter((k) => room.seats[k] === c.uid);
      for (const k of mine) await c.F.remove(roomRef(c, p.code, "seats/" + k)).catch(() => {});
      await c.F.remove(roomRef(c, p.code, "members/" + c.uid)).catch(() => {});
      p.code = null;
    };
    return p;
  }

  // Deletes a room this device made, when the table never picked it up again after a reload.
  async function deleteRoom(code) {
    if (!CODE_RE.test(code || "")) return;
    const c = await connect();
    await c.F.remove(c.F.ref(c.db, "ideas/" + code)).catch(() => {});   // before the room: the rules need it to still be there
    await c.F.remove(roomRef(c, code)).catch(() => {});   // the rules refuse unless this device made it
  }

  window.MTGRemote = { available, connect, Host, Phone, normCode, joinURL, deleteRoom, CODE_RE, now: () => serverNow() };
})();
