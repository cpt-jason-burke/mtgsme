/* MTGSME phone remote: one player's controls for a game shown on the Play table.
 * Join with the table's code, pick your player, then change your own life, counters and commander damage.
 * Every change is a request the table applies (see remote.js), so the table always shows the real numbers. */
(function () {
  "use strict";
  const $ = (s, r) => (r || document).querySelector(s);
  const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const store = {
    get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* storage blocked */ } },
  };
  const { COUNTERS, losses } = window.MTGPlayShared;
  const KEY = "phone-remote-v1";   // { code }
  const app = $("#app");
  let room = null, phone = null, view = "join", msg = "", busy = false, online = true, picking = false;

  // ---------- haptics (the same trick as the table: a hidden switch gives a tick on iPhone) ----------
  let hapticEl = null;
  function haptic() {
    if (navigator.vibrate) { navigator.vibrate(8); return; }
    if (!hapticEl) {
      hapticEl = document.createElement("label");
      hapticEl.setAttribute("aria-hidden", "true");
      hapticEl.style.cssText = "position:fixed;left:-200px;top:0;opacity:0;pointer-events:none";
      const i = document.createElement("input"); i.type = "checkbox"; i.setAttribute("switch", ""); i.tabIndex = -1;
      hapticEl.appendChild(i); document.body.appendChild(hapticEl);
    }
    hapticEl.click();
  }

  // ---------- room data ----------
  const st = () => (room && room.state) || null;
  const players = () => { const s = st(); return s ? Object.values(s.players || {}).filter(Boolean) : []; };
  const P = (id) => players().find((p) => p.id === id);
  const mySeat = () => {
    if (!room || !phone) return null;
    const seats = room.seats || {};
    const k = Object.keys(seats).find((x) => seats[x] === phone.uid);
    return k == null || !P(+k) ? null : +k;
  };
  const cmdOf = (p, from) => { const v = (p.cmd || {})[from]; return [v && v[0] || 0, v && v[1] || 0]; };

  // ---------- screens ----------
  function render() {
    if (!window.MTGRemote || !MTGRemote.available()) {
      app.innerHTML = '<div class="card"><h1>Phone remote</h1><p class="mute">Phone remotes aren\'t set up for this app yet.</p></div>';
      return;
    }
    if (view === "join" || !room) return renderJoin();
    const me = mySeat();
    if (me == null || picking) return renderSeats(me);
    renderPlayer(P(me));
  }
  function renderJoin() {
    const code = MTGRemote.normCode(location.hash.slice(1)) || (store.get(KEY, {}) || {}).code || "";
    app.innerHTML = '<div class="card"><h1>Join a game</h1><p class="mute">Enter the code shown on the table (tap 📱 there).</p>' +
      '<input id="code" class="code" maxlength="6" autocomplete="off" autocapitalize="characters" spellcheck="false" inputmode="text" value="' + esc(code) + '" aria-label="Game code">' +
      (msg ? '<p class="err">' + esc(msg) + "</p>" : "") +
      '<button class="big primary" data-a="join"' + (busy ? " disabled" : "") + ">" + (busy ? "Joining…" : "Join") + "</button></div>";
    const inp = $("#code");
    inp.addEventListener("input", () => { const v = MTGRemote.normCode(inp.value); if (v !== inp.value) inp.value = v; });
    inp.addEventListener("keydown", (e) => { if (e.key === "Enter") join(inp.value); });
  }
  function renderSeats(me) {
    const seats = (room && room.seats) || {};
    app.innerHTML = '<div class="card"><h1>Which player are you?</h1>' +
      players().map((p) => {
        const uid = seats[p.id], mine = uid && uid === phone.uid, taken = uid && !mine;
        return '<button class="seat' + (taken ? " taken" : "") + (mine ? " mine" : "") + '" data-seat="' + p.id + '"' + (taken ? " disabled" : "") + ' style="--pc:' + p.color + '"><i></i><span>' + esc(p.name) + "</span><b>" + esc(p.life) + "</b><em>" + (mine ? "you" : taken ? "taken" : "") + "</em></button>";
      }).join("") +
      (players().length ? "" : '<p class="mute">Waiting for the table…</p>') +
      (msg ? '<p class="err">' + esc(msg) + "</p>" : "") +
      (me != null ? '<button class="big" data-a="back">Back</button>' : "") +
      '<button class="link" data-a="leave">Leave this game</button></div>';
  }
  function clockRow(me) {
    const c = st().clock || {};
    if (!c.on) return "";
    let label = "", btn = "";
    if (c.holder === me.id && c.holder !== c.active) { label = "You have priority"; btn = "Give it back"; }
    else if (c.active === me.id) {
      label = "Your turn";
      btn = !c.running ? "Start the clock" : c.holder === c.active ? "End my turn" : "Take priority back";
    } else {
      const a = P(c.active); label = (a ? esc(a.name) + "'s turn" : "Turn " + c.turn);
      if (c.running) btn = "Take priority";
    }
    return '<div class="clock' + (c.active === me.id ? " mine" : "") + '"><span>' + label + " · turn " + esc(c.turn) + "</span>" + (btn ? '<button data-a="clock">' + btn + "</button>" : "") + "</div>";
  }
  function renderPlayer(me) {
    const opps = players().filter((q) => q.id !== me.id), why = losses(me, players());
    const c = me.c || {};
    const keepScroll = window.scrollY;
    app.innerHTML =
      '<div class="me" style="--pc:' + me.color + '"><div class="bg" data-art="' + esc(me.art) + '"></div>' +
        '<div class="top"><button class="name" data-a="rename">' + esc(me.name) + ' ✎</button><span class="dot' + (online ? "" : " off") + '" title="' + (online ? "Connected" : "Reconnecting") + '"></span></div>' +
        '<div id="lost">' + lostHTML(me, why) + "</div>" +
        '<div class="liferow"><button class="lb" data-d="-1" aria-label="Lose 1 life">−</button><div class="life"><span id="life">' + esc(me.life) + '</span><span class="delta" id="delta"></span></div><button class="lb" data-d="1" aria-label="Gain 1 life">+</button></div>' +
        (msg ? '<p class="err" id="pmsg">' + esc(msg) + "</p>" : "") +
        '<div class="steps">' + [-10, -5, 5, 10].map((d) => '<button data-d="' + d + '">' + (d > 0 ? "+" : "−") + Math.abs(d) + "</button>").join("") + "</div>" +
      "</div>" +
      (online ? "" : '<p class="err center">Reconnecting… your taps will go through once you\'re back online.</p>') +
      clockRow(me) +
      (opps.length ? '<h2>Commander damage you took</h2><div class="cmds">' + opps.map((q) => [0, q.art2 ? 1 : -1].filter((s) => s >= 0).map((slot) => {
        const v = cmdOf(me, q.id)[slot];
        return '<div class="cmd' + (v >= 21 ? " lethal" : "") + '" style="--pc:' + q.color + '"><i></i><span>' + esc(q.name) + (slot ? " (partner)" : "") + '</span><button data-cmd="' + q.id + ":" + slot + ':-1" aria-label="Less">−</button><b data-cv="' + q.id + ":" + slot + '">' + v + '</b><button data-cmd="' + q.id + ":" + slot + ':1" aria-label="More">+</button></div>';
      }).join("")).join("") + '</div><p class="mute small">Commander damage also comes off your life. 21 from one commander loses the game (rule 903.10a).</p>' : "") +
      "<h2>Counters</h2><div class=\"cts\">" + COUNTERS.map((d) => {
        const v = c[d.k] || 0;
        return d.flag
          ? '<button class="ct flag' + (v ? " on" : "") + '" data-ct="' + d.k + ':1"><span class="ic">' + d.icon + "</span>" + esc(d.label) + "</button>"
          : '<div class="ct' + (v ? " on" : "") + '"><span class="ic">' + d.icon + '</span><span class="l">' + esc(d.label) + '</span><button data-ct="' + d.k + ':-1" aria-label="Less">−</button><b data-ctv="' + d.k + '">' + v + '</b><button data-ct="' + d.k + ':1" aria-label="More">+</button></div>';
      }).join("") + "</div>" +
      "<h2>Table</h2><div class=\"table\">" + players().map((q) => '<div class="tp' + (q.ko ? " ko" : "") + (q.id === me.id ? " mine" : "") + '" style="--pc:' + q.color + '"><span>' + esc(q.name) + "</span><b data-tl=\"" + q.id + "\">" + esc(q.life) + "</b></div>").join("") + "</div>" +
      '<div class="foot"><button class="link" data-a="seats">Switch player</button><button class="link" data-a="leave">Leave this game</button></div>';
    window.scrollTo(0, keepScroll);
    shape = shapeKey();
    hydrateArt();
  }
  const lostHTML = (me, why) => me.ko ? '<div class="lost">Knocked out</div>' : why.length ? '<div class="lost">☠ ' + esc(why[0][0]) + " · rule " + esc(why[0][1]) + "</div>" : "";
  function hydrateArt() {
    const el = $("[data-art]"); if (!el || !el.dataset.art || !window.Scry) return;
    Scry.get(el.dataset.art, (img) => { if (img) el.style.backgroundImage = 'url("' + img.art + '")'; });
  }

  // Running total of your last few taps, shown next to the life number until the table catches up.
  const pend = { v: 0, t: 0 };
  function bump(d) {
    pend.v += d; clearTimeout(pend.t);
    const el = $("#delta"); if (el) { el.textContent = (pend.v > 0 ? "+" : "") + pend.v; el.className = "delta on" + (pend.v < 0 ? " neg" : ""); }
    pend.t = setTimeout(() => { pend.v = 0; const e = $("#delta"); if (e) e.className = "delta"; }, 1600);
  }

  // ---------- actions ----------
  async function join(code) {
    code = MTGRemote.normCode(code);
    if (!MTGRemote.CODE_RE.test(code)) { msg = "The code has 6 letters and numbers."; return render(); }
    busy = true; msg = ""; render();
    try {
      if (!phone) {
        const cb = (r, why) => onRoom(r, why);
        cb.status = (v) => { if (online === v) return; online = v; if (view === "game") render(); };
        phone = MTGRemote.Phone(cb);
      }
      room = await phone.join(code);
      store.set(KEY, { code });
      if (location.hash.slice(1) !== code) history.replaceState(null, "", "#" + code);
      view = "game"; msg = "";
    } catch (e) {
      msg = e.message === "no-room" ? "No open game has that code. Check it on the table, or ask the table to let new phones join." : "Couldn't connect. Check your internet connection and try again.";
    }
    busy = false; render();
  }
  function onRoom(r, why) {
    if (!r) {
      if (view === "game") { view = "join"; room = null; msg = why === "gone" ? "This game has ended, or the table disconnected this phone." : ""; store.set(KEY, null); render(); }
      return;
    }
    const before = mySeat();
    room = r;
    if (before != null && mySeat() == null && !picking) msg = "The table freed your player. Pick again.";
    if (view === "game" && mySeat() != null && !picking && $("#life") && sameShape()) return patch();
    render();
  }
  // Rebuilding the page while a finger is on a button can lose that tap, so when only numbers changed
  // (the usual case: life, counters, commander damage) they are updated in place.
  let shape = "";
  function shapeKey() {
    const s = st(), me = mySeat();
    return JSON.stringify([me, online, msg, picking, players().map((p) => [p.id, p.name, p.color, p.art, p.art2]), room.seats || {}, s.clock || {}]);
  }
  const sameShape = () => shapeKey() === shape;
  function patch() {
    const me = P(mySeat());
    $("#life").textContent = me.life;
    $("#lost").innerHTML = lostHTML(me, losses(me, players()));
    document.querySelectorAll("[data-cv]").forEach((el) => {
      const [from, slot] = el.dataset.cv.split(":").map(Number), v = cmdOf(me, from)[slot];
      el.textContent = v; el.parentElement.classList.toggle("lethal", v >= 21);
    });
    const c = me.c || {};
    document.querySelectorAll("[data-ctv]").forEach((el) => { const v = c[el.dataset.ctv] || 0; el.textContent = v; el.parentElement.classList.toggle("on", !!v); });
    document.querySelectorAll(".ct.flag").forEach((el) => el.classList.toggle("on", !!c[el.dataset.ct.split(":")[0]]));
    document.querySelectorAll("[data-tl]").forEach((el) => { const q = P(+el.dataset.tl); if (q) { el.textContent = q.life; el.parentElement.classList.toggle("ko", !!q.ko); } });
  }
  function send(op) {
    if (!phone || mySeat() == null) return;
    haptic();
    phone.send(op).catch(() => {
      const m = msg = "That change didn't go through. Try again."; render();
      setTimeout(() => { if (msg === m) { msg = ""; render(); } }, 5000);   // it belongs to this tap, so it doesn't linger
    });
  }
  app.addEventListener("click", async (e) => {
    const b = e.target.closest("button"); if (!b || b.disabled) return;
    if (b.dataset.d) { const d = +b.dataset.d; bump(d); return send({ a: "life", d }); }
    if (b.dataset.cmd) { const [from, slot, d] = b.dataset.cmd.split(":").map(Number); return send({ a: "cmd", from, slot, d }); }
    if (b.dataset.ct) { const [k, d] = b.dataset.ct.split(":"); return send({ a: "counter", k, d: +d }); }
    if (b.dataset.seat) {
      const pid = +b.dataset.seat;
      try { await phone.claim(pid, room); picking = false; msg = ""; haptic(); }
      catch (err) { msg = "Someone else just took that player."; }
      return render();
    }
    const a = b.dataset.a;
    if (a === "join") return join($("#code").value);
    if (a === "clock") return send({ a: "clock" });
    if (a === "seats") { picking = true; msg = ""; return render(); }
    if (a === "back") { picking = false; msg = ""; return render(); }
    if (a === "rename") {
      const me = P(mySeat()); if (!me) return;
      const n = prompt("Your name", me.name);
      if (n && n.trim()) send({ a: "name", s: n.trim().slice(0, 18) });
      return;
    }
    if (a === "leave") {
      if (!confirm("Leave this game on this phone?")) return;
      await phone.leave(room); room = null; view = "join"; msg = ""; picking = false; store.set(KEY, null);
      history.replaceState(null, "", location.pathname);
      return render();
    }
  });

  // ---------- start ----------
  render();
  const saved = (store.get(KEY, {}) || {}).code, fromLink = MTGRemote && MTGRemote.normCode(location.hash.slice(1));
  // A scanned link or a game this phone was already in joins straight away.
  if (window.MTGRemote && MTGRemote.available() && (fromLink || saved) && MTGRemote.CODE_RE.test(fromLink || saved)) join(fromLink || saved);
})();
