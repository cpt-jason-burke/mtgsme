/* MTGSME Play: a table-top life counter with a chess clock.
 * Built for an iPad lying in the middle of the table; each player's panel faces their seat.
 * Everything is saved on the device after every change, so a reload or a locked screen loses nothing. */
(function () {
  "use strict";
  const $ = (s, r) => (r || document).querySelector(s);
  const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const store = {
    get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* storage blocked */ } },
  };
  const APP = () => window.MTGSME;   // card data, rules and the open deck, provided by app.js
  const SAVE = "game-v1", PROFILES = "profiles-v1", OPTS = "play-opts-v1", IDEAS = "play-ideas-v1";
  // How far down the card art the panel shows, 0 (top) to 100 (bottom). Faces sit near the top of most art.
  const artY = (p) => (p && p.artY != null ? p.artY : 30);
  // The same number moves a wide panel's art up or down and a tall panel's left or right; untouched, it stays centred across.
  const artPos = (p) => (p && p.artY != null ? p.artY + "% " + p.artY + "%" : "center 30%");
  // the partner's picture has its own position, in its own half of the panel
  const artY2 = (p) => (p && p.artY2 != null ? p.artY2 : 30);
  const artPos2 = (p) => (p && p.artY2 != null ? p.artY2 + "% " + p.artY2 + "%" : "center 30%");
  const { COLORS, COUNTERS } = window.MTGPlayShared;
  const REMOTE = "remote-room-v1";   // the phone-remote room code, so a reload keeps the same room
  const opts = Object.assign({ count: 4, life: 40, clock: true, limit: 0, random: false, haptics: true }, store.get(OPTS, {}));
  let game = store.get(SAVE, null);
  let open = false, tickTimer = null, wake = null;
  const dealWaits = [];   // deal announcements still waiting to show, dropped when a new game starts
  let host = null;   // phone remotes (remote.js), once started

  // ---------- sounds (play-sounds.js; the table only, never the phones) ----------
  const soundsOn = () => opts.sounds !== false && !!window.MTGPlaySounds;
  const sound = (k, pid) => { if (open && soundsOn()) MTGPlaySounds.play(k, false, pid); };
  // Browsers allow sound only after a tap on the page; a finger counts once it lifts, so pointerup and click.
  // Only while Play is showing, so the rest of the site never starts sound.
  ["pointerup", "click", "keydown"].forEach((t) => document.addEventListener(t, () => { if (open && soundsOn()) MTGPlaySounds.unlock(); }, true));
  // after the screen sleeps, sound may need waking up again; this works where the browser allows it without a tap
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible" && open && soundsOn()) MTGPlaySounds.wake(); });

  // ---------- haptics ----------
  // iPhone Safari (iOS 18+) gives a light tick when a switch is toggled; a hidden switch is toggled on each tap.
  // iPads have no haptic motor, so this does nothing there.
  let hapticEl = null;
  function haptic() {
    if (!opts.haptics) return;
    if (navigator.vibrate) { navigator.vibrate(8); return; }
    if (!hapticEl) {
      hapticEl = document.createElement("label");
      hapticEl.setAttribute("aria-hidden", "true");
      hapticEl.style.cssText = "position:fixed;left:-200px;top:0;opacity:0;pointer-events:none";
      const i = document.createElement("input");
      i.type = "checkbox"; i.setAttribute("switch", ""); i.tabIndex = -1;
      hapticEl.appendChild(i); document.body.appendChild(hapticEl);
    }
    hapticEl.click();
  }

  // ---------- game state ----------
  function newGame(o) {
    dealWaits.splice(0).forEach(clearTimeout);
    const seats = (o.seats || []).slice(0, o.count);
    const prev = game ? game.players.map((p) => p.id) : [];   // seats are passed in the current players' order
    let players = Array.from({ length: o.count }, (_, i) => ({
      id: i, name: (seats[i] && seats[i].name) || "Player " + (i + 1), art: (seats[i] && seats[i].art) || null, art2: (seats[i] && seats[i].art2) || null, artY: seats[i] && seats[i].artY != null ? seats[i].artY : null, artY2: seats[i] && seats[i].artY2 != null ? seats[i].artY2 : null, isCmd: !!(seats[i] && seats[i].isCmd),
      color: (seats[i] && seats[i].color) || COLORS[i % COLORS.length], life: o.life, c: {}, cmd: {}, ko: false, time: 0,
      ...lookKeep(seats[i]),
    }));
    if (o.random) players = shuffle(players);
    game = { v: 1, life: o.life, players, day: "", log: [], mana: { W: 0, U: 0, B: 0, R: 0, G: 0, C: 0, storm: 0 }, started: Date.now(),
      clock: { on: o.clock, limit: o.limit, active: players[0].id, holder: players[0].id, running: false, last: 0, turn: 1, turnUsed: 0, warned: 0, first: players[0].id, started: false } };
    // phones keep their player: the player who was in position i of the old game is id i in the new one
    const map = {}; prev.forEach((id, i) => { if (i < o.count && o.seats && o.seats[i]) map[id] = i; });
    if (host && host.code) host.remapSeats(map);
    else {   // after a reload the room isn't picked up until the table opens, so the move waits for then
      const saved = store.get(REMOTE, null);
      if (saved && saved.code) {
        let m = map;
        if (saved.map) { m = {}; for (const [k, mid] of Object.entries(saved.map)) if (map[mid] != null) m[k] = map[mid]; }
        store.set(REMOTE, { code: saved.code, map: m });
      }
    }
    save(true);
  }
  function shuffle(a) { a = a.slice(); for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; }
  const P = (id) => game.players.find((p) => p.id === id);
  let saveTimer = null;
  // Writes at most every 300ms, so a steady stream of changes (like the running clock) still gets saved.
  function save(now) {
    if (host && host.code && game) host.publish();
    if (now) { clearTimeout(saveTimer); saveTimer = null; store.set(SAVE, game); return; }
    if (!saveTimer) saveTimer = setTimeout(() => { saveTimer = null; store.set(SAVE, game); }, 300);
  }
  function log(e) {
    const last = game.log[game.log.length - 1];
    e.turn = game.clock.turn; e.active = game.clock.active; e.t = Date.now();
    // taps in quick succession on the same thing become one entry (e.g. -1 -1 -1 -> -3)
    if (last && last.pid === e.pid && last.kind === e.kind && last.from === e.from && last.k === e.k && e.t - last.t < 4000 && e.d) { last.d += e.d; last.v = e.v; last.t = e.t; }
    else game.log.push(e);
    if (game.log.length > 2000) game.log.shift();
  }

  function changeLife(pid, d) {
    const p = P(pid); p.life += d;
    log({ pid, kind: "life", d, v: p.life });
    bump(pid, d); save(); update();
  }
  function changeCmd(pid, from, slot, d) {
    const p = P(pid); p.cmd[from] = p.cmd[from] || [0, 0];
    if (p.cmd[from][slot] + d < 0) return;
    p.cmd[from][slot] += d; p.life -= d;   // commander damage is damage, so it also costs life
    log({ pid, kind: "cmd", from, d, v: p.cmd[from][slot] });
    bump(pid, -d); save(); update();
  }
  function changeCounter(pid, k, d) {
    const p = P(pid), def = COUNTERS.find((x) => x.k === k);
    let gained = false;
    if (def.flag === "single") { const had = p.c[k]; game.players.forEach((q) => delete q.c[k]); if (!had) p.c[k] = 1; gained = !had; log({ pid, kind: "counter", k, d: 0, v: had ? 0 : 1 }); }
    else if (def.flag === "each") { p.c[k] = p.c[k] ? 0 : 1; gained = !!p.c[k]; log({ pid, kind: "counter", k, d: 0, v: p.c[k] }); }
    else { const old = p.c[k] || 0, v = Math.max(0, old + d * (def.step || 1)); if (v === old) return; p.c[k] = v; gained = v > old; log({ pid, kind: "counter", k, d: d * (def.step || 1), v }); }
    if (gained) sound(k, pid);
    save(); update();
  }
  // Why a player may have lost, with the rule that says so.
  const losses = (p) => window.MTGPlayShared.losses(p, game.players);

  // ---------- chess clock ----------
  function clockTick() {
    const c = game && game.clock;
    if (!c || !c.on || !c.running) return;
    const now = Date.now(), dt = now - c.last; c.last = now;
    const h = P(c.holder); if (h) h.time += dt;
    c.turnUsed += dt;
    if (c.limit) {
      const lim = c.limit * 60000;
      if (c.turnUsed > lim * 0.8 && c.warned < 1) { c.warned = 1; haptic(); }
      if (c.turnUsed > lim && c.warned < 2) { c.warned = 2; haptic(); }
    }
    updateClocks();
    save();
  }
  function startTicking() { stopTicking(); tickTimer = setInterval(clockTick, 250); }
  function stopTicking() { clearInterval(tickTimer); tickTimer = null; }
  function setRunning(on) { const c = game.clock; clockTick(); c.running = on; if (on) c.started = true; c.last = Date.now(); save(); update(); }
  const living = () => game.players.filter((p) => !p.ko);
  // The clock is on but nobody has started the first turn yet.
  // Games saved before the started mark fall back to whether anyone has used clock time.
  const notStarted = () => { const c = game.clock, began = c.started != null ? c.started : game.players.some((p) => p.time); return c.on && !c.running && c.turn === 1 && !began; };
  // Marks a player out of the game, with a short death animation on their panel.
  const SCOOP_TEXT = "I scooped because im a biggity bitch";
  function markDead(pid, scoop) {
    const p = P(pid); if (!p || p.ko) return;
    p.scoop = !!scoop;
    const c = game.clock;
    if (c.on) clockTick();   // time up to now belongs to whoever held priority
    p.ko = true; log({ pid, kind: "ko", d: 0, v: 1 });
    if (c.on && c.active === pid) nextTurn();
    else if (c.on && c.holder === pid) c.holder = c.active;   // priority goes back to the player whose turn it is
    haptic(); save(); update();
    const inner = $('.pinner[data-pid="' + pid + '"]');
    if (inner) { inner.classList.remove("dying"); void inner.offsetWidth; inner.classList.add("dying"); setTimeout(() => inner.classList.remove("dying"), 1800); }
  }
  // Threat vote (a suggestion from the phones): each living player with a phone picks who they think is the
  // biggest threat. game.threat maps voter id to target id. A player may vote for themselves. Votes from or for players who are out don't count.
  function threatVotes() {
    const out = {}, t = game.threat || {};
    for (const [v, x] of Object.entries(t)) { const a = P(+v), b = P(+x); if (a && b && !a.ko && !b.ko) out[b.id] = (out[b.id] || 0) + 1; }
    return out;
  }
  function setThreat(pid, target) {
    game.threat = game.threat || {};
    if (target == null || game.threat[pid] === target) delete game.threat[pid]; else game.threat[pid] = target;
    save(); update();
  }
  // Whispers (a suggestion from the phones): a short note from one player's phone to one or more others'. The table
  // only passes them along and never shows the words; it keeps the last 150. A group whisper is one entry per
  // player it goes to, sharing a group number (g) and the list of everyone it went to (all).
  const WKEEP = 150;
  function addWhisper(pid, tos, text) {
    const t = Date.now(), list = game.whispers || [];
    let g = 0;
    if (tos.length > 1) { game.wgseq = (game.wgseq || 0) + 1; g = game.wgseq; }
    tos.forEach((to) => {
      game.wseq = (game.wseq || 0) + 1;
      list.push(g ? { i: game.wseq, f: pid, to, n: text, t, g, all: tos.slice() } : { i: game.wseq, f: pid, to, n: text, t });
    });
    game.whispers = list.slice(-WKEEP);
    save(); update();
  }
  // Deals (Jason's idea, like a game-show offer): a player offers another a deal from their phone, and the other
  // accepts, turns it down or counters, back and forth. Each side can tick "keep it secret". If both do, nothing
  // shows anywhere. If not, an accepted deal gets a shush and a 🤝 in the middle of the table with no names, a
  // few seconds later so nobody can tell who tapped. The ticks stay here and never go to the phones, so nobody
  // learns the other side's choice. Deals never go in the game log.
  const DKEEP = 40;
  const dealText = (v) => Array.from(String(v || "").trim()).slice(0, 150).join("");
  function dealOp(pid, op, d) {
    const list = game.deals || (game.deals = []), now = Date.now();
    if (op.k === "deal") {
      const to = +op.from, n = dealText(op.n);
      if (!P(to) || to === pid || !n) return;
      // a new offer between the same two players replaces one still open
      list.forEach((x) => { if (x.st === "open" && ((x.a === pid && x.b === to) || (x.a === to && x.b === pid))) { x.st = "void"; x.u = now; } });
      game.dseq = (game.dseq || 0) + 1;
      list.push({ i: game.dseq, a: pid, b: to, by: pid, n, r: 0, st: "open", t: now, u: now, sa: d > 0, sb: false });
      game.deals = list.slice(-DKEEP); save(); update(); return;
    }
    // the others name the deal and the version of it the phone was showing, "id:version"
    const m = /^(\d{1,6}):(\d{1,4})$/.exec(String(op.s || "")); if (!m) return;
    const x = list.find((y) => y.i === +m[1]);
    if (!x || x.st !== "open" || (x.a !== pid && x.b !== pid)) return;
    const mine = x.a === pid ? "sa" : "sb";
    if (op.k === "dsecret") { x[mine] = d > 0; save(); return; }
    if (+m[2] !== x.r) return;   // the offer changed since that phone looked
    if (op.k === "dcounter") {
      const n = dealText(op.n); if (x.by === pid || !n) return;
      if (d) x[mine] = d > 0;
      Object.assign(x, { n, by: pid, r: x.r + 1, u: now });
    } else if (op.k === "daccept") {
      if (x.by === pid) return;
      if (d) x[mine] = d > 0;
      x.st = "done"; x.u = now;
      if (!(x.sa && x.sb)) announceDeal();
    } else if (op.k === "dreject") { x.st = x.by === pid ? "off" : "no"; x.u = now; }   // the one waiting takes it back, or the other says no
    else return;
    save(); update();
  }
  function announceDeal() {
    dealWaits.push(setTimeout(() => {
      if (!open) return;
      sound("shush");
      const g = $("#game"); if (!g) return;
      const f = document.createElement("div"); f.className = "gdeal"; f.setAttribute("role", "status"); f.setAttribute("aria-label", "A deal was made");
      f.innerHTML = "<span>🤝</span><b>A deal was made</b>";
      g.appendChild(f); setTimeout(() => f.remove(), 3400);
    }, 3000 + Math.random() * 6000));   // 3 to 9 seconds after the tap
  }
  // Reactions from the phones (a boo or a fart for a move someone doesn't like): a sound and an emoji on the
  // table, at most once every 3 seconds per player so nobody can drown the table out.
  const REACT = { fart: "💨", boo: "👎" }, reactAt = {};
  function react(pid, r) {
    if (!REACT[r] || !P(pid)) return;
    const now = Date.now(); if (reactAt[pid] && now - reactAt[pid] < 3000) return;
    reactAt[pid] = now;
    sound(r, pid);
    const el = $('#game .pinner[data-pid="' + pid + '"]'); if (!el) return;
    const f = document.createElement("div"); f.className = "preact"; f.textContent = REACT[r];
    el.appendChild(f); setTimeout(() => f.remove(), 1800);
  }
  // Takes back a death or a scoop.
  function revive(pid) {
    const p = P(pid); if (!p || !p.ko) return;
    p.ko = false; p.scoop = false; log({ pid, kind: "ko", d: 0, v: 0 }); save(); update();
  }
  // The ☠ button on each panel: mark dead, scoop, or bring back. The menu is the "are you sure".
  function koMenu(pid) {
    const p = P(pid); if (!p) return;
    const body = p.ko
      ? "<p class=\"gm-note\">" + esc(p.name) + (p.scoop ? " scooped." : " is out of the game.") + "</p><div class=\"gm-row\"><button class=\"gm-chip\" data-kogo=\"back\">↩ Back in the game</button></div>"
      : "<p class=\"gm-note\">Take " + esc(p.name) + " out of the game?</p><div class=\"gm-row\"><button class=\"gm-chip\" data-kogo=\"dead\">☠ Dead</button><button class=\"gm-chip\" data-kogo=\"scoop\">🏳 Scoop</button></div>";
    modal(p.ko ? "Out of the game" : "Dead or scoop?", body, (e) => {
      const t = e.target.closest("[data-kogo]"); if (!t) return;
      $("#gmodal").innerHTML = "";
      if (t.dataset.kogo === "back") revive(pid); else markDead(pid, t.dataset.kogo === "scoop");
      update();
    });
  }
  // Tapping your own clock passes the turn; tapping someone else's gives them priority; tapping it again hands it back.
  function clockTap(pid) {
    const c = game.clock;
    haptic();
    if (!c.running) { setRunning(true); if (pid !== c.active) { c.holder = pid; } update(); return; }
    clockTick();
    if (pid === c.holder && c.holder !== c.active) { c.holder = c.active; }
    else if (pid !== c.active) { c.holder = pid; }
    else if (pid === c.active && c.holder !== c.active) { c.holder = c.active; }
    else {
      // passing the turn: keep what's needed to take it back for a few seconds ("Fat Finger Return")
      const back = { g: game, by: c.active, turn: c.turn, turnUsed: c.turnUsed, warned: c.warned, at: Date.now() };
      nextTurn();
      if (c.active !== back.by) {
        const last = game.log[game.log.length - 1];
        back.to = c.active; back.toTime = P(c.active).time; back.entry = last && last.kind === "turn" ? last : null;
        setUndo(back); save(); update(); return;
      }
    }
    clearUndo();
    save(); update();
  }
  // ---------- Fat Finger Return: take back a turn passed by mistake ----------
  const UNDO_MS = 10000;
  let undoPass = null;
  function setUndo(back) {
    clearUndo();
    undoPass = back;
    back.timer = setTimeout(() => { if (undoPass === back) { undoPass = null; save(); update(); } }, UNDO_MS);
  }
  function clearUndo() { if (undoPass) { clearTimeout(undoPass.timer); undoPass = null; } }
  // Only while the turn is still sitting with the player it was passed to: any other clock change,
  // or the passer being marked out, ends it.
  function undoOpen() {
    const u = undoPass, c = game && game.clock;
    if (!u || u.g !== game || !c.on || c.active !== u.to || c.holder !== u.to) return null;
    const back = P(u.by); return back && !back.ko ? u : null;
  }
  // pid: the player asking (a phone), or none for the button on the table
  function fatFingerReturn(pid) {
    const u = undoOpen(), c = game && game.clock;
    if (!u || (pid != null && pid !== u.by)) return;
    clockTick();
    // the time the clock ran for the next player goes back to the one who passed
    const back = P(u.by), next = P(u.to), ran = next ? Math.max(0, Math.min(next.time - u.toTime, next.time)) : 0;
    if (next) next.time -= ran;
    back.time += ran;
    c.active = c.holder = u.by; c.turn = u.turn; c.turnUsed = u.turnUsed + ran; c.warned = u.warned;
    const i = u.entry ? game.log.indexOf(u.entry) : -1;
    if (i >= 0) game.log.splice(i, 1);
    // anything noted in those seconds happened during the passer's turn
    game.log.forEach((e) => { if (e.t >= u.at) { e.turn = u.turn; e.active = u.by; } });
    clearUndo(); haptic(); save(); update();
  }
  function nextTurn() {
    const c = game.clock, order = game.players.map((p) => p.id);
    // skip anyone out of the game: marked out, or at a loss the table shows (0 life, 10 poison, 21 commander damage)
    let alive = living().filter((p) => !losses(p).length).map((p) => p.id);
    if (!alive.length) alive = living().map((p) => p.id);
    if (!alive.length) return;
    let i = order.indexOf(c.active);
    const first = order.includes(c.first) ? c.first : order[0];
    for (let n = 0; n < order.length; n++) {
      i = (i + 1) % order.length;
      if (order[i] === first) c.turn++;   // a new round starts when play comes back to whoever went first
      if (alive.includes(order[i])) break;
    }
    c.active = c.holder = order[i]; c.turnUsed = 0; c.warned = 0;
    log({ pid: c.active, kind: "turn", d: 0, v: c.turn });
  }
  const fmt = (ms) => { const s = Math.floor(ms / 1000), h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), x = s % 60; return (h ? h + ":" + String(m).padStart(2, "0") : m) + ":" + String(x).padStart(2, "0"); };

  // ---------- layout ----------
  // Seats run clockwise. iPad portrait: players sit on the left and right sides; landscape: top and bottom.
  function seatCells(n, portrait) {
    const cells = [];   // {row, col, span, rot}
    if (portrait) {
      const half = Math.floor(n / 2), rows = half + (n % 2);
      const right = Array.from({ length: half }, (_, r) => ({ row: r, col: 2, rot: -90 }));
      const left = Array.from({ length: half }, (_, r) => ({ row: r, col: 0, rot: 90 }));
      cells.push(left[0], ...right);
      if (n % 2) cells.push({ row: rows - 1, col: 0, span: 3, rot: 0 });
      cells.push(...left.slice(1).reverse());
      return { cells, rows, cols: 3 };
    }
    return { top: Math.ceil(n / 2) };
  }
  function render() {
    const g = $("#game");
    if (!g || !game) return;
    const W = window.innerWidth, H = window.innerHeight, portrait = H >= W;
    const n = game.players.length, L = seatCells(n, portrait);
    // On a TV everyone faces the same screen, so every panel stands upright instead of facing its seat.
    const tv = opts.screen === "tv";
    let panels = "", style;
    if (portrait) {
      style = "grid-template-columns:1fr 56px 1fr;grid-template-rows:repeat(" + L.rows + ",1fr)";
      game.players.forEach((p, i) => { const c = L.cells[i]; panels += panel(p, tv ? 0 : c.rot, "grid-row:" + (c.row + 1) + ";grid-column:" + (c.col + 1) + (c.span ? " / span " + c.span : "")); });
      panels += '<div class="gbar vertical" style="grid-column:2;grid-row:1 / span ' + (n % 2 ? L.rows - 1 : L.rows) + '">' + toolbar() + "</div>";
    } else {
      // two rows of panels with the toolbar between them; each row divides its width evenly
      style = "grid-template-columns:1fr;grid-template-rows:1fr 56px 1fr";
      const top = game.players.slice(0, L.top), bottom = game.players.slice(L.top).reverse();
      panels += '<div class="grow" style="grid-row:1">' + top.map((p) => panel(p, tv ? 0 : 180, "")).join("") + "</div>";
      panels += '<div class="gbar" style="grid-row:2">' + toolbar() + "</div>";
      panels += '<div class="grow" style="grid-row:3">' + bottom.map((p) => panel(p, 0, "")).join("") + "</div>";
    }
    // a menu open on the table stays open, and keeps working, through a turn of the screen
    const menu = $("#gmodal");
    g.innerHTML = '<div class="ggrid" style="' + style + '">' + panels + "</div>" +
      (arranging ? '<div class="garrange"><span>Drag a player onto another to swap seats, or tap one, then the other.</span><button data-arrange-done>Done</button></div>' : "") +
      (menu ? "" : '<div id="gmodal"></div>');
    g.classList.toggle("arranging", arranging);
    if (!arranging) g.dataset.pick = "";
    else if (g.dataset.pick) { const t = g.querySelector('.pinner[data-pid="' + g.dataset.pick + '"]'); if (t) t.classList.add("picked"); }
    if (menu) g.appendChild(menu);
    lastPortrait = portrait;
    setGlow(); sizePanels(); hydrateArt(g); update();
    // iPad Safari can finish laying out a turned screen after the resize event, so each panel is
    // sized again whenever its space changes. Otherwise a panel keeps its old size and its corners
    // (name, clock, commander damage) end up clipped off.
    if (window.ResizeObserver) {
      if (!cellWatch) cellWatch = new ResizeObserver(() => { cancelAnimationFrame(cellWatch.f); cellWatch.f = requestAnimationFrame(relayout); });
      cellWatch.disconnect();
      g.querySelectorAll(".pcell").forEach((c) => cellWatch.observe(c));
    }
  }
  let lastPortrait = null, cellWatch = null;
  // ---------- moving seats ----------
  // The panels go round the table in seat order, which is also the turn order, so swapping two
  // players in the list moves both their panels and their turns. Player ids stay the same, so
  // phones stay on their players.
  let arranging = false, drag = null;
  function swapSeats(a, b) {
    const i = game.players.findIndex((p) => p.id === a), j = game.players.findIndex((p) => p.id === b);
    if (i < 0 || j < 0 || i === j) return;
    const list = game.players.slice(); [list[i], list[j]] = [list[j], list[i]];
    game.players = list; save(); render(); haptic();
    flashPanel(a); flashPanel(b);
  }
  function setArranging(v) {
    arranging = !!v;
    if (drag && drag.ghost) drag.ghost.remove();
    drag = null; render();
  }
  const pidAt = (x, y) => { const el = document.elementFromPoint(x, y); const pi = el && el.closest && el.closest("#game .pinner"); return pi ? +pi.dataset.pid : null; };
  function markDrop(pid) {
    document.querySelectorAll("#game .pinner.droptarget").forEach((e) => e.classList.remove("droptarget"));
    if (pid != null && drag && pid !== drag.pid) { const t = $('#game .pinner[data-pid="' + pid + '"]'); if (t) t.classList.add("droptarget"); }
  }
  // Rotated panels swap their width and height so text faces the seat.
  function sizePanels() {
    document.querySelectorAll("#game .pcell").forEach((cell) => {
      const inner = cell.firstElementChild, r = +cell.dataset.rot, w = cell.clientWidth, h = cell.clientHeight;
      const side = Math.abs(r) === 90, ih = side ? w : h;
      inner.style.width = (side ? h : w) + "px"; inner.style.height = ih + "px";
      const tm = tiltMatrix(+cell.dataset.seat, ih);
      inner.style.transform = "translate(-50%,-50%) rotate(" + r + "deg)" + tm;
      inner.classList.toggle("tilted", !!tm); cell.classList.toggle("tilted", !!tm);
    });
  }
  // Turning and tilting belong to a spot at the table, not to a player, so a player who moves
  // seats gets the new spot's setting. Kept per screen layout (portrait or landscape, and how
  // many players), since each layout puts the spots somewhere else. View only: phones don't see it.
  const viewKey = () => (window.innerHeight >= window.innerWidth ? "p" : "l") + game.players.length;
  function seatView(i) { const v = ((opts.seatView || {})[viewKey()] || [])[i] || {}; return { turn: +v.turn || 0, off: !!v.off }; }
  function setSeatView(i, ch) {
    const all = opts.seatView = opts.seatView || {}, list = all[viewKey()] = all[viewKey()] || [];
    list[i] = { ...seatView(i), ...ch }; store.set(OPTS, opts);
    if (host && host.code && game) host.publish();   // phones show each player's panel direction
  }
  // A spot's turn of its panel, in quarter turns, kept between -90 and 180.
  const turnRot = (r) => { r = ((r % 360) + 360) % 360; return r > 180 ? r - 360 : r; };
  // Tilted panels: a player looking across a flat tablet sees their panel squashed, its far end
  // smallest. Each panel is drawn the other way round, narrow at the edge near its player and
  // stretched toward the far edge, so from that player's seat it reads closer to upright.
  // k is how wide the near edge is, as a share of the far edge. The map keeps the panel's four
  // corners inside its own space, so taps still land on what the player sees.
  function tiltK(seat) {
    if (!(seat >= 0) || opts.screen === "tv" || !opts.tilt || seatView(seat).off) return 1;
    const amt = Math.min(40, Math.max(10, opts.tiltAmt == null ? 25 : +opts.tiltAmt || 25));
    return 1 - amt / 100;
  }
  function tiltMatrix(seat, h) {
    const k = tiltK(seat);
    if (k >= 1 || !(h > 0)) return "";
    const g = (1 - k) / (1 + k), a = 1 - g, G = 2 * g / h, F = g * h / 2;
    return " matrix3d(" + [a, 0, 0, 0, 0, 1, 0, G, 0, 0, 1, 0, 0, F, 0, 1].map((x) => +x.toFixed(6)).join(",") + ")";
  }
  function panel(p, rot, pos) {
    const opps = game.players.filter((q) => q.id !== p.id);
    // one box per opponent; an opponent with a partner gets one joined box with a count for each commander
    // and their name once across the bottom, the same way the phones list them
    const tile = (q, slot, named) => '<button class="ctile2" data-cmd="' + p.id + ":" + q.id + ":" + slot + '" style="--pc:' + q.color + '" data-art="' + esc(slot ? q.art2 : q.art) + '"' +
      (named ? "" : ' aria-label="' + esc(q.name) + (slot ? " partner" : "") + '"') + '><b data-cv="' + p.id + ":" + q.id + ":" + slot + '">0</b>' + (named ? "<i>" + esc(shortName(q.name)) + "</i>" : "") + "</button>";
    const tiles = opps.map((q) => q.art2
      ? '<span class="ctpair" style="--pc:' + q.color + '">' + tile(q, 0, false) + tile(q, 1, false) + "<i>" + esc(shortName(q.name)) + "</i></span>"
      : tile(q, 0, true)).join("");
    const seat = game.players.indexOf(p);
    if (opts.screen !== "tv") rot = turnRot(rot + seatView(seat).turn);
    return '<div class="pcell" data-rot="' + rot + '" data-seat="' + seat + '" style="--pc:' + p.color + ";" + pos + '"><div class="pinner' + (cmdLine(p) ? " hascmd" : "") + (game.clock.on ? " hasclock" : "") + (p.bc ? " hasbc" : "") + '" data-pid="' + p.id + '"' + lookAttrs(p).attrs + ' style="--pc:' + p.color + (p.bc ? ";--bc:" + p.bc : "") + ";--gk:" + glowK(p) + lookAttrs(p).style + '">' +
      // with a partner, the background is two even halves: the first commander on the left, the partner on the right,
      // each picture fitted to its own half with its own position
      // the two depth layers copy their picture's art; on the TV they drift at different speeds so the art looks 3D
      (p.art2 ? '<div class="pbg split"><div class="pbg1" data-art="' + esc(p.art) + '" style="background-position:' + artPos(p) + '"><i class="pdep far"></i><i class="pdep near"></i></div>' +
        '<div class="pbg2" data-art="' + esc(p.art2) + '" style="background-position:' + artPos2(p) + '"><i class="pdep far"></i><i class="pdep near"></i></div><i class="pseam"></i></div>'
      : '<div class="pbg" data-art="' + esc(p.art) + '" style="background-position:' + artPos(p) + '"><i class="pdep far"></i><i class="pdep near"></i></div>') +
      '<div class="pfx" aria-hidden="true"><i></i><b class="wt"></b><b class="wr"></b><b class="wb"></b><b class="wl"></b></div>' +
      '<div class="pzone plus" data-z="' + p.id + ':1"><span>+</span></div><div class="pzone minus" data-z="' + p.id + ':-1"><span>−</span></div>' +
      '<button class="pname" data-menu="' + p.id + '">' + banner(p) + "</button>" +
      '<div class="plife" data-life="' + p.id + '"></div><div class="pdelta" data-delta="' + p.id + '"></div>' +
      '<div class="pbadges" data-badges="' + p.id + '"></div>' +
      '<div class="pthreat" data-threat="' + p.id + '"><i></i></div>' +
      '<div class="ptiles">' + tiles + "</div>" +
      (game.clock.on ? '<button class="pclock" data-clock="' + p.id + '"><b data-ct="' + p.id + '">0:00</b><i data-cs="' + p.id + '"></i></button>' : "") +
      '<div class="pdead" aria-hidden="true">☠</div>' +
      '<div class="pscoop" data-scoop="' + p.id + '">' + esc(SCOOP_TEXT) + "</div>" +
      '<button class="pko" data-kob="' + p.id + '" aria-label="Dead, scoop, or back in the game">☠</button>' +
      '<button class="plost hidden" data-lost="' + p.id + '"></button>' +
      '<button class="pundo hidden" data-undo="' + p.id + '">↩ Fat Finger Return</button>' +
      "</div></div>";
  }
  const shortName = (n) => (/^Player \d+$/.test(n) ? "P" + n.slice(7) : n.split(" ")[0].slice(0, 7));
  function toolbar() {
    const c = game.clock;
    // the game clock sits at one end of the strip and the turn count at the other
    return '<span class="gend">' + (c.on ? '<button data-g="clock" aria-label="Start or pause the clock" id="gplay"></button><span class="gtotal" id="gtotal" title="Total game time, every player\'s time added up"></span>' : "") + "</span>" +
      '<span class="gmidb"><button data-g="menu" aria-label="Game menu">☰</button><button data-g="phones" aria-label="Phone remotes" id="gphones">📱</button><button data-g="dice" aria-label="Dice and coins">⚄</button>' +
      '<button data-g="exit" aria-label="Leave the table">✕</button></span>' +
      '<span class="gend">' + (c.on ? '<span class="gturn" id="gturn"></span>' : "") + "</span>";
  }
  function hydrateArt(root) {
    root.querySelectorAll("[data-art]").forEach((el) => {
      const n = el.dataset.art; if (!n || !window.Scry) return;
      Scry.art(n, (img) => { if (img && el.dataset.art === n) { el.style.backgroundImage = 'url("' + img.art + '")'; cutArt(el); } });
    });
  }
  // 3D art on the TV: a panel background gets a cut-out of its subject, laid over the rest (see depth.js).
  function cutArt(el) {
    if (!el.classList || !(el.classList.contains("pbg") || el.classList.contains("pbg1") || el.classList.contains("pbg2"))) return;
    const m = /url\("?([^")]+)"?\)/.exec(el.style.backgroundImage || ""), n = el.dataset.art;
    if (!m || !window.MTGDepth || opts.depth === false || opts.screen !== "tv") return;
    MTGDepth.cut(m[1]).then((u) => {
      if (el.dataset.art !== n) return;
      if (u) { el.style.setProperty("--cut", 'url("' + u + '")'); el.classList.add("cut"); } else el.classList.remove("cut");
    });
  }
  const cutAll = () => document.querySelectorAll("#game .pbg, #game .pbg1, #game .pbg2").forEach(cutArt);
  // A background's card name, without the printing it picks ("Sol Ring@c21/263" reads "Sol Ring").
  // The full card name, and a short one for the banner ("Zimone, Infinite Analyst" shows as "Zimone").
  const artFull = (v) => String(v || "").replace(/@[^@]*$/, "");
  const artLabel = (v) => artFull(v).split(",")[0];
  // The name banner: the player's name, and their commander (and partner) under it when they've marked the art as theirs.
  const cmdLine = (p) => (p.isCmd && p.art ? artLabel(p.art) + (p.art2 ? " & " + artLabel(p.art2) : "") : "");
  // The commander's color identity in WUBRG order, from the card list ("" is colorless, null if unknown or not marked).
  function cmdColors(p) {
    if (!p.isCmd || !p.art || !APP() || !APP().card) return null;
    const look = (n) => APP().card(n) || APP().card(n.split(" // ")[0]);
    const cards = [p.art, p.art2].filter(Boolean).map((v) => look(artFull(v)));
    if (cards.some((c) => !c)) return null;   // a card the list doesn't know: the phone looks the colors up itself
    const ci = cards.map((c) => c.ci || "").join("");
    return "WUBRG".split("").filter((x) => ci.includes(x)).join("");
  }
  const banner = (p) => '<span class="pn">' + esc(p.name) + "</span>" + (cmdLine(p) ? '<small class="pcn">' + esc(cmdLine(p)) + "</small>" : "");
  function setBanner(pid) {
    const el = $('#game .pinner[data-pid="' + pid + '"]'); if (!el) return;
    el.classList.toggle("hascmd", !!cmdLine(P(pid)));
    const b = el.querySelector(".pname"); if (b) b.innerHTML = banner(P(pid));
  }
  // A new background that's another card isn't the commander any more; another art of the same card still is.
  function newArt(p, v) { if (artFull(v) !== artFull(p.art)) p.isCmd = false; p.art = v; p.artY = null; }
  // Refresh numbers and highlights without rebuilding the panels (so a held finger is not interrupted).
  function update() {
    if (!open || !game) return;
    const c = game.clock, votes = threatVotes(), voters = Math.max(1, living().length);
    for (const p of game.players) {
      const life = $('[data-life="' + p.id + '"]'); if (life) life.textContent = p.life;
      const th = $('[data-threat="' + p.id + '"]'), n = votes[p.id] || 0;
      if (th) { th.classList.toggle("on", n > 0); th.style.setProperty("--th", Math.min(1, n / voters)); th.title = n ? "Threat: " + n + (n === 1 ? " vote" : " votes") : ""; }
      const inner = $('.pinner[data-pid="' + p.id + '"]');
      if (inner) {
        inner.classList.toggle("ko", p.ko);
        inner.classList.toggle("threatened", !p.ko && (votes[p.id] || 0) > 0);
        inner.classList.toggle("scooped", !!(p.ko && p.scoop));
        inner.classList.toggle("active", c.on && c.active === p.id);
        inner.classList.toggle("holder", c.on && c.holder === p.id && c.holder !== c.active);
      }
      const b = $('[data-badges="' + p.id + '"]');
      if (b) b.innerHTML = COUNTERS.filter((d) => p.c[d.k]).map((d) => '<span title="' + esc(d.label) + '">' + d.icon + (d.flag ? "" : "<b>" + p.c[d.k] + "</b>") + "</span>").join("") + (game.day && p.id === game.players[0].id ? '<span>' + (game.day === "day" ? "☀︎" : "☾") + "</span>" : "") + (host && host.code && host.seats[p.id] ? '<span title="Using a phone">📱</span>' : "");
      for (const q of game.players) [0, 1].forEach((slot) => { const el = $('[data-cv="' + p.id + ":" + q.id + ":" + slot + '"]'); if (el) { const v = (p.cmd[q.id] || [0, 0])[slot]; el.textContent = v; el.parentElement.classList.toggle("lethal", v >= 21); el.parentElement.classList.toggle("some", v > 0); } });
      const un = $('[data-undo="' + p.id + '"]'); if (un) { const u = undoOpen(); un.classList.toggle("hidden", !(u && u.by === p.id)); }
      const lost = $('[data-lost="' + p.id + '"]'), why = losses(p);
      if (lost) { lost.classList.toggle("hidden", !why.length || p.ko); lost.innerHTML = why.length ? "☠ Dead?<br><small>" + esc(why[0][0]) + " · rule " + why[0][1] + "<br>Tap to confirm</small>" : ""; }
    }
    updateClocks();
  }
  function updateClocks() {
    if (!open || !game || !game.clock.on) return;
    const c = game.clock;
    for (const p of game.players) {
      const t = $('[data-ct="' + p.id + '"]'), s = $('[data-cs="' + p.id + '"]');
      if (!t) continue;
      t.textContent = fmt(p.time);
      const lim = c.limit * 60000;
      if (s) s.textContent = p.id === c.holder && p.id !== c.active ? "priority · tap to return" : p.id === c.active ? (c.running ? "turn " + fmt(c.turnUsed) + (lim ? " / " + fmt(lim) : "") + " · tap to pass" : "tap to start") : "";
      const el = t.parentElement;
      el.classList.toggle("warn", p.id === c.active && lim && c.turnUsed > lim * 0.8 && c.turnUsed <= lim);
      el.classList.toggle("over", p.id === c.active && lim && c.turnUsed > lim);
    }
    const play = $("#gplay"); if (play) play.textContent = c.running ? "❚❚" : "▶";
    const turn = $("#gturn"); if (turn) turn.textContent = "T" + c.turn;
    const tot = $("#gtotal"); if (tot) tot.textContent = "⏱ " + fmt(totalTime());
  }
  // Joe's idea: the whole game's time, every player's time added up.
  const totalTime = () => game.players.reduce((n, p) => n + (p.time || 0), 0);
  // Phones count the total forward themselves from a starting point, so the table doesn't send it every second.
  // The point only moves when the clock starts, stops, or drifts (like after Fat Finger Return).
  function totalMark() {
    const c = game.clock, now = R() ? R().now() : Date.now(), actual = totalTime(), m = c.mark;
    const guess = m ? m.tot + (m.run ? now - m.at : 0) : -1;
    if (!m || m.run !== !!c.running || Math.abs(guess - actual) > 1500) c.mark = { tot: actual, at: now, run: !!c.running };
    return c.mark;
  }
  // Running total near the life number for the last few seconds of taps.
  const pending = {};
  function bump(pid, d) {
    const el = $('[data-delta="' + pid + '"]'); if (!el) return;
    const s = pending[pid] || (pending[pid] = { v: 0, t: 0 });
    s.v += d; clearTimeout(s.t);
    el.textContent = (s.v > 0 ? "+" : "") + s.v; el.classList.add("on"); el.classList.toggle("neg", s.v < 0);
    s.t = setTimeout(() => { el.classList.remove("on"); s.v = 0; }, 1600);
  }

  // ---------- touch handling ----------
  let hold = null;
  function bind() {
    const g = $("#game");
    g.addEventListener("pointerdown", (e) => {
      if (arranging) {
        const pi = e.target.closest(".pinner"); if (!pi) return;
        e.preventDefault();
        drag = { pid: +pi.dataset.pid, x: e.clientX, y: e.clientY, moved: false, ghost: null, id: e.pointerId };
        try { g.setPointerCapture(e.pointerId); } catch (err) { /* not every browser */ }
        return;
      }
      const z = e.target.closest("[data-z]"), t = e.target.closest("[data-cmd]");
      if (z) {
        const [pid, sign] = z.dataset.z.split(":").map(Number);
        hold = { held: false, timer: setTimeout(function rep() { hold.held = true; changeLife(pid, sign * 10); haptic(); hold.timer = setTimeout(rep, 600); }, 450), pid, sign, el: z };
        z.classList.add("down");
      } else if (t) {
        const [pid, from, slot] = t.dataset.cmd.split(":").map(Number);
        hold = { held: false, timer: setTimeout(() => { hold.held = true; changeCmd(pid, from, slot, -1); haptic(); }, 500), cmd: [pid, from, slot] };
      }
    });
    const end = (fire) => {
      if (!hold) return;
      clearTimeout(hold.timer);
      if (hold.el) hold.el.classList.remove("down");
      if (fire && !hold.held) { if (hold.cmd) changeCmd(hold.cmd[0], hold.cmd[1], hold.cmd[2], 1); else changeLife(hold.pid, hold.sign); haptic(); }
      hold = null;
    };
    g.addEventListener("pointermove", (e) => {
      if (!arranging || !drag || e.pointerId !== drag.id) return;
      if (!drag.moved && Math.hypot(e.clientX - drag.x, e.clientY - drag.y) < 12) return;
      if (!drag.moved) {
        drag.moved = true;
        const src = $('#game .pinner[data-pid="' + drag.pid + '"]');
        if (src) src.classList.add("dragging");
        const p = P(drag.pid);
        drag.ghost = document.createElement("div"); drag.ghost.className = "pghost"; drag.ghost.style.setProperty("--pc", p.color);
        drag.ghost.textContent = p.name; g.appendChild(drag.ghost);
      }
      drag.ghost.style.left = e.clientX + "px"; drag.ghost.style.top = e.clientY + "px";
      markDrop(pidAt(e.clientX, e.clientY));
    });
    const dropEnd = (e, ok) => {
      if (!arranging || !drag || e.pointerId !== drag.id) return false;
      const d = drag; drag = null;
      if (d.ghost) d.ghost.remove();
      markDrop(null);
      document.querySelectorAll("#game .pinner.dragging").forEach((x) => x.classList.remove("dragging"));
      if (!ok) return true;
      if (d.moved) { const to = pidAt(e.clientX, e.clientY); if (to != null && to !== d.pid) swapSeats(d.pid, to); pickSeat(null); return true; }
      // a tap: pick this player, then tap another to swap
      const picked = g.dataset.pick === "" || g.dataset.pick === undefined ? null : +g.dataset.pick;
      if (picked == null) pickSeat(d.pid);
      else if (picked === d.pid) pickSeat(null);
      else { pickSeat(null); swapSeats(picked, d.pid); }
      return true;
    };
    function pickSeat(pid) {
      const g2 = $("#game"); g2.dataset.pick = pid == null ? "" : pid;
      g2.querySelectorAll(".pinner.picked").forEach((x) => x.classList.remove("picked"));
      if (pid != null) { const t = $('#game .pinner[data-pid="' + pid + '"]'); if (t) t.classList.add("picked"); }
    }
    g.addEventListener("pointerup", (e) => { if (dropEnd(e, true)) return; end(true); });
    g.addEventListener("pointercancel", (e) => { if (dropEnd(e, false)) return; end(false); });
    g.addEventListener("pointerleave", (e) => { if (arranging) return; end(false); });
    g.addEventListener("contextmenu", (e) => e.preventDefault());
    g.addEventListener("click", (e) => {
      const b = e.target.closest("button"); if (!b) return;
      if (b.dataset.arrangeDone !== undefined) return setArranging(false);
      if (arranging) return;   // in seat moving, a tap picks a player instead of using its buttons
      if (b.dataset.clock) return clockTap(+b.dataset.clock);
      if (b.dataset.undo) return fatFingerReturn();
      if (b.dataset.menu) return playerMenu(+b.dataset.menu, "player");
      if (b.dataset.lost) return markDead(+b.dataset.lost);
      if (b.dataset.kob) return koMenu(+b.dataset.kob);
      const a = b.dataset.g;
      if (a === "exit") return close();
      if (a === "clock") { haptic(); return setRunning(!game.clock.running); }
      if (a === "menu") return gameMenu();
      if (a === "dice") return diceMenu();
      if (a === "log") return logView();
      if (a === "phones") return phonesMenu();
    });
  }

  // ---------- in-game windows ----------
  function modal(title, body, onClick, cls) {
    const m = $("#gmodal");
    m.innerHTML = '<div class="gm-bg"><div class="gm' + (cls ? " " + cls : "") + '"><div class="gm-top"><b>' + esc(title) + '</b><button data-x aria-label="Close">✕</button></div><div class="gm-body">' + body + "</div></div></div>";
    const bg = m.firstChild;
    bg.addEventListener("click", (e) => {
      if (e.target === bg || e.target.closest("[data-x]")) { m.innerHTML = ""; update(); return; }
      const r = e.target.closest("[data-rule]"); if (r) { const box = r.closest(".gm").querySelector(".gm-rule"); box.innerHTML = ruleText(r.dataset.rule); box.scrollIntoView({ block: "nearest" }); return; }
      if (onClick) onClick(e);
    });
    return bg;
  }
  function closeModal() { $("#gmodal").innerHTML = ""; update(); }
  function ruleText(num) {
    const CR = APP().CR(); const r = CR && CR.rules[num];
    if (!r) return "";
    const subs = CR.order.filter((n) => n === num || (n.startsWith(num) && /^[a-z]$/.test(n.slice(num.length)))).slice(0, 4);
    return '<div class="gm-rulebox"><b>Rule ' + esc(num) + "</b>" + subs.map((n) => "<p><b>" + esc(n) + "</b> " + esc(CR.rules[n].t) + "</p>").join("") + "</div>";
  }
  const ruleLink = (num) => (APP().CR() && APP().CR().rules[num] ? '<button class="gm-rl" data-rule="' + num + '">rule ' + num + "</button>" : "");

  function playerMenu(pid, tab) {
    if (tab !== "player") pickingArt2 = false;
    const p = P(pid), opps = game.players.filter((q) => q.id !== pid), sv = seatView(game.players.indexOf(p));
    const tabs = '<div class="gm-tabs">' + [["player", "Player"], ["counters", "Counters"], ["cmd", "Commander damage"]].map(([k, l]) => '<button data-tab="' + k + '" class="' + (k === tab ? "on" : "") + '">' + l + "</button>").join("") + "</div>";
    let body = tabs;
    if (tab === "player") {
      const deck = APP().deck(), cmd = deck && deck.commanders || [];
      const profs = store.get(PROFILES, []);
      body += '<label class="gm-lbl">Name</label><input class="gm-in" id="pname" value="' + esc(p.name) + '" maxlength="40" autocomplete="off">' +
        '<label class="gm-lbl">Background art (any card)</label><input class="gm-in" id="part" placeholder="Search a card name" autocomplete="off" autocapitalize="none"><div id="partres" class="gm-res"></div>' +
        (p.art && window.Scry && Scry.state.enabled ? '<label class="gm-lbl">Art versions of ' + esc(artFull(p.art)) + '</label><div id="partalt" class="gm-alts"><p class="gm-note">Finding other arts…</p></div>' : "") +
        (p.art ? '<label class="gm-lbl" for="pary">' + (p.art2 ? "Commander picture position" : "Picture position") + '</label><input type="range" class="gm-range" id="pary" data-pid="' + p.id + '" min="0" max="100" step="5" value="' + artY(p) + '" aria-label="Move the picture up or down">' +
          (p.art2 ? '<label class="gm-lbl" for="pary2">Partner picture position</label><input type="range" class="gm-range" id="pary2" data-pid="' + p.id + '" min="0" max="100" step="5" value="' + artY2(p) + '" aria-label="Move the partner picture up or down">' : "") +
          '<div class="gm-note">Slide to choose which part of the art shows.</div>' : "") +
        (cmd.length ? '<div class="gm-row">' + cmd.map((n) => '<button class="gm-chip" data-setart="' + esc(n) + '">Use ' + esc(n.split(",")[0]) + "</button>").join("") + "</div>" : "") +
        (p.art ? swRow("data-iscmd", "This card is my commander", p.isCmd) : "") +
        '<div class="gm-row"><button class="gm-chip" data-art2>Partner or second commander art' + (p.art2 ? ": " + esc(artFull(p.art2)) : "") + "</button>" + (p.art2 ? '<button class="gm-chip" data-clear2>Remove</button>' : "") + "</div>" +
        '<label class="gm-lbl">Color</label><div class="gm-row">' + COLORS.map((c) => '<button class="gm-sw' + (c === p.color ? " on" : "") + '" data-color="' + c + '" style="background:' + c + '"></button>').join("") + "</div>" +
        '<label class="gm-lbl">Life number and turn glow</label>' +
        '<label class="gm-f gm-fr"><span>Life number size</span><input type="range" class="gm-range" id="plz" min="' + LZ_MIN + '" max="' + LZ_MAX + '" step="5" value="' + lifeSize(p) + '" aria-label="Life number size"></label><div class="lvlends"><span>Small</span><span>Big</span></div>' +
        sw2("data-plp", "Where it sits", "Middle", "Under name", look(p, "lp") === "top") +
        sw2("data-ptz", "Tap to change life", "Top & bottom", "Left & right", look(p, "tz") === "lr") +
        [["lc", "Life number color", [["player", "Panel color"], ["white", "White"], ["gold", "Gold"]]], ["gl", "Turn glow color", GLOWS.map(([k, l]) => [k, l])]].map(([k, l, list]) =>
          '<label class="gm-f"><span>' + l + '</span><select class="sel gm-sel" data-plook="' + k + '">' + list.map(([v, t]) => '<option value="' + v + '"' + (v === look(p, k) ? " selected" : "") + ">" + t + "</option>").join("") + "</select></label>").join("") +
        '<label class="gm-lbl">Profiles</label><div class="gm-row">' + profs.map((f, i) => '<button class="gm-chip" data-prof="' + i + '">' + esc(f.name) + "</button>").join("") + '<button class="gm-chip on" data-saveprof>Save as profile</button></div>' +
        (opts.screen !== "tv" ? '<label class="gm-lbl">Panel direction</label><div class="gm-row"><button class="gm-chip" data-turn>↻ Turn this panel</button>' + (sv.turn ? '<button class="gm-chip" data-turn0>Back to its seat</button>' : "") +
          '</div>' + (opts.tilt ? swRow("data-ptilt", "Tilt this panel", !sv.off) : "") + '<div class="gm-note">Turn the panel a quarter at a time until its numbers face where ' + esc(p.name) + " sits. This setting stays with this spot on the table if players swap seats." + (opts.tilt ? " The tilt turns with it." : " Tilted panels are in ☰ → Tilted panels.") + "</div>" : "") +
        '<div class="gm-row"><button class="gm-chip' + (p.ko ? " on" : "") + '" data-ko>' + (p.ko ? "Back in the game" : "Mark as knocked out") + "</button></div>";
    } else if (tab === "counters") {
      body += '<div class="gm-grid">' + COUNTERS.map((d) => {
        const v = p.c[d.k] || 0;
        return '<div class="gm-ct' + (v ? " on" : "") + '"><button class="gm-ctmain" data-ct="' + d.k + '"><span class="ic">' + d.icon + "</span>" + esc(d.label) + (d.flag ? "" : "<b>" + v + "</b>") + "</button>" +
          (d.flag ? "" : '<button class="gm-minus" data-ctm="' + d.k + '">−</button>') + ruleLink(d.rule) + "</div>";
      }).join("") + "</div>" +
        '<div class="gm-row"><span class="gm-lbl" style="margin:0">Day / night (whole table)</span>' + ["", "day", "night"].map((v) => '<button class="gm-chip' + (game.day === v ? " on" : "") + '" data-day="' + v + '">' + (v || "off") + "</button>").join("") + ruleLink("731") + "</div>" +
        '<div class="gm-rule"></div><div class="gm-note">Tap a counter to add. Poison at 10 loses the game ' + ruleLink("704.5c") + ".</div>";
    } else {
      body += '<div class="gm-note">Damage ' + esc(p.name) + " has taken from each commander. It also comes off their life. 21 from one commander loses the game " + ruleLink("903.10a") + ".</div>" +
        opps.map((q) => [0, q.art2 ? 1 : -1].filter((s) => s >= 0).map((slot) => {
          const v = (p.cmd[q.id] || [0, 0])[slot];
          return '<div class="gm-cmd' + (v >= 21 ? " lethal" : "") + '"><div class="gm-cmdart" data-art="' + esc(slot ? q.art2 : q.art) + '" style="--pc:' + q.color + '"></div><span>' + esc(q.name) + (slot ? " (partner)" : "") + '</span><button class="gm-minus" data-cmdd="' + q.id + ":" + slot + ':-1">−</button><b>' + v + '</b><button class="gm-minus" data-cmdd="' + q.id + ":" + slot + ':1">+</button></div>';
        }).join("")).join("") + '<div class="gm-rule"></div>';
    }
    const bg = modal(p.name, body, (e) => {
      const t = e.target.closest("button"); if (!t) return;
      if (t.dataset.tab) return playerMenu(pid, t.dataset.tab);
      if (t.dataset.ct) { changeCounter(pid, t.dataset.ct, 1); haptic(); return playerMenu(pid, "counters"); }
      if (t.dataset.ctm) { changeCounter(pid, t.dataset.ctm, -1); return playerMenu(pid, "counters"); }
      if (t.dataset.day !== undefined) { game.day = t.dataset.day; save(); return playerMenu(pid, "counters"); }
      if (t.dataset.cmdd) { const [from, slot, d] = t.dataset.cmdd.split(":").map(Number); changeCmd(pid, from, slot, d); haptic(); return playerMenu(pid, "cmd"); }
      if (t.dataset.color) { p.color = t.dataset.color; save(); render(); return playerMenu(pid, "player"); }
      if (t.dataset.setalt) { newArt(p, t.dataset.setalt); pickingArt2 = false; save(); render(); return playerMenu(pid, "player"); }
      if (t.dataset.setart) { if (pickingArt2) { p.art2 = t.dataset.setart; p.artY2 = null; pickingArt2 = false; } else newArt(p, t.dataset.setart); save(); render(); return playerMenu(pid, "player"); }
      if (t.dataset.art2 !== undefined) { pickingArt2 = true; $("#part").placeholder = "Search the partner's card"; $("#part").focus(); return; }
      if (t.dataset.clear2 !== undefined) { p.art2 = null; p.artY2 = null; save(); render(); return playerMenu(pid, "player"); }
      if (t.dataset.iscmd !== undefined) { p.isCmd = !p.isCmd; save(); setBanner(pid); return playerMenu(pid, "player"); }
      if (t.dataset.prof) { const f = store.get(PROFILES, [])[+t.dataset.prof]; Object.assign(p, { name: f.name, art: f.art, art2: f.art2 || null, artY: f.artY != null ? f.artY : null, artY2: f.artY2 != null ? f.artY2 : null, isCmd: !!f.isCmd, color: f.color || p.color }, lookKeep(f)); save(); render(); return playerMenu(pid, "player"); }
      if (t.dataset.saveprof !== undefined) { const profs = store.get(PROFILES, []).filter((f) => f.name !== p.name); profs.push(seatOf(p)); store.set(PROFILES, profs.slice(-30)); return playerMenu(pid, "player"); }
      if (t.dataset.ko !== undefined) { if (!p.ko) markDead(pid); else revive(pid); return playerMenu(pid, "player"); }
      const seat = game.players.indexOf(p);
      if (t.dataset.turn !== undefined) { setSeatView(seat, { turn: (seatView(seat).turn + 90) % 360 }); render(); return playerMenu(pid, "player"); }
      if (t.dataset.turn0 !== undefined) { setSeatView(seat, { turn: 0 }); render(); return playerMenu(pid, "player"); }
      if (t.dataset.plp !== undefined) { p.lp = look(p, "lp") === "top" ? "middle" : "top"; save(); render(); return playerMenu(pid, "player"); }
      if (t.dataset.ptz !== undefined) { p.tz = look(p, "tz") === "lr" ? "tb" : "lr"; save(); render(); return playerMenu(pid, "player"); }
      if (t.dataset.ptilt !== undefined) { setSeatView(seat, { off: !seatView(seat).off }); sizePanels(); return playerMenu(pid, "player"); }
    });
    hydrateArt(bg);
    bg.querySelectorAll("[data-plook]").forEach((el) => el.addEventListener("change", () => { const k = el.dataset.plook; if (LOOKS[k].includes(el.value)) { p[k] = el.value; save(); render(); } }));
    const alts = $("#partalt");
    if (alts && window.Scry && Scry.arts) Scry.arts(Scry.artName(p.art)).then((list) => {
      if (!alts.isConnected) return;
      Scry.artIn(list, p.art, (cur) => {
      if (!alts.isConnected) return;
      alts.innerHTML = list.length > 1 ? list.slice(0, 60).map((a) => '<button class="gm-alt' + (a.v === cur ? " on" : "") + '" data-setalt="' + esc(a.v) + '" style="background-image:url(&quot;' + esc(a.art) + '&quot;)"><i>' + esc(a.label) + "</i></button>").join("") : '<p class="gm-note">This card has only one art.</p>';
      });
    }).catch(() => { if (alts.isConnected) alts.innerHTML = '<p class="gm-note">Couldn\'t reach the card search.</p>'; });
    const lz = $("#plz");
    if (lz) lz.addEventListener("input", () => { p.lz = +lz.value; save(); const el = document.querySelector('#game .pinner[data-pid="' + pid + '"]'); if (el) el.style.setProperty("--lz", p.lz / 100); if (host && host.code) host.publish(); });
    lz && lz.addEventListener("change", () => render());
    const ys = $("#pary");
    if (ys) ys.addEventListener("input", () => { p.artY = +ys.value; setArtY(pid); save(); });
    const ys2 = $("#pary2");
    if (ys2) ys2.addEventListener("input", () => { p.artY2 = +ys2.value; setArtY(pid); save(); });
    const name = $("#pname");
    if (name) name.addEventListener("change", () => { p.name = name.value.trim() || p.name; save(); render(); });
    const art = $("#part");
    if (art) art.addEventListener("input", () => {
      const q = art.value.trim().toLowerCase(), res = $("#partres");
      if (q.length < 2) { res.innerHTML = ""; return; }
      const list = APP().CARDS().filter((c) => c.n.toLowerCase().includes(q)).sort((a, b) => (a.n.toLowerCase().startsWith(q) ? 0 : 1) - (b.n.toLowerCase().startsWith(q) ? 0 : 1)).slice(0, 8);
      res.innerHTML = list.map((c) => '<button class="gm-chip" data-setart="' + esc(c.n) + '">' + esc(c.n) + "</button>").join("");
    });
  }
  let pickingArt2 = false;

  // The glow around the panel whose turn it is.
  const GLOWS = [["ember", "Ember", "#e8853f"], ["player", "Player's color", ""], ["red", "Red", "#ff4d4d"], ["blue", "Blue", "#4da3ff"], ["yellow", "Yellow", "#ffd84d"], ["green", "Green", "#5be07a"], ["white", "White", "#ffffff"], ["off", "Off", ""]];
  // Each player's own look: life number size, where it sits and its color, and their turn glow color.
  // Set from their phone or their panel's menu; a player who never set one gets what the table had before.
  const LOOKS = { ls: ["small", "big"], lp: ["middle", "top"], lc: ["player", "white", "gold"], gl: GLOWS.map((g) => g[0]), tz: ["tb", "lr"] };
  const LOOK_OLD = { ls: ["lsize", "small"], lp: ["lpos", "middle"], lc: ["lcolor", "player"], gl: ["glow", "ember"], tz: ["", "tb"] };
  // life number size as a percent of the old "Smaller": 40 to 170 in steps of 5; an old "Big" was about 165
  const LZ_MIN = 40, LZ_MAX = 170;
  function lifeSize(p) { const z = p && +p.lz; return z >= LZ_MIN && z <= LZ_MAX ? z : look(p, "ls") === "big" ? 165 : 100; }
  function look(p, k) { const v = p && p[k], [o, d] = LOOK_OLD[k]; return LOOKS[k].includes(v) ? v : LOOKS[k].includes(opts[o]) ? opts[o] : d; }
  function lookKeep(s) { const o = {}; if (s) ["bc", "gb", "ls", "lz", "lp", "lc", "gl", "tz"].forEach((k) => { if (s[k] != null && s[k] !== "") o[k] = s[k]; }); return o; }
  function seatOf(p) { return { name: p.name, art: p.art, art2: p.art2, artY: p.artY, artY2: p.artY2, isCmd: !!p.isCmd, color: p.color, ...lookKeep(p) }; }
  function lookAttrs(p) {
    const gc = (GLOWS.find((x) => x[0] === look(p, "gl")) || GLOWS[0])[2];
    return { attrs: ' data-lp="' + look(p, "lp") + '" data-lc="' + look(p, "lc") + '" data-gl="' + look(p, "gl") + '" data-tz="' + look(p, "tz") + '"', style: ";--lz:" + lifeSize(p) / 100 + (gc ? ";--glow:" + gc : "") };
  }
  function setGlow() {
    const g = $("#game"); if (!g) return;
    g.dataset.tlook = opts.tlook === "plain" ? "plain" : "bold";
    g.dataset.tvfx = opts.screen === "tv" && opts.tvfx !== false ? "on" : "off";
    g.dataset.depth = opts.depth !== false ? "on" : "off";
    g.dataset.view = opts.screen === "tv" ? "tv" : "table";
  }
  // One look for every on/off and two-choice setting: a switch, with both choices named where there are two.
  function swRow(attr, label, on, note) {
    return '<div class="gm-f"><span>' + label + (note ? "<em>" + note + "</em>" : "") + '</span><button class="switch' + (on ? " on" : "") + '" ' + attr + ' role="switch" aria-checked="' + !!on + '" aria-label="' + label + '"></button></div>';
  }
  function sw2(attr, label, a, b, onB) {
    return '<div class="gm-f"><span>' + label + '</span><button class="sw2" ' + attr + ' role="switch" aria-checked="' + !!onB + '" aria-label="' + label + ": " + (onB ? b : a) + '">' +
      '<span' + (onB ? "" : ' class="on"') + ">" + a + '</span><i class="switch' + (onB ? " on" : "") + '"></i><span' + (onB ? ' class="on"' : "") + ">" + b + "</span></button></div>";
  }
  function gameMenu() {
    const c = game.clock, tv = opts.screen === "tv";
    // Every box has three rows of the same height, so the boxes line up two by two.
    const sel = (id, label, list, cur) => '<label class="gm-f"><span>' + label + '</span><select class="sel gm-sel" id="' + id + '">' +
      list.map(([v, l]) => '<option value="' + v + '"' + (String(v) === String(cur) ? " selected" : "") + ">" + l + "</option>").join("") + "</select></label>";
    const sw = (key, label, on, note) => swRow("data-" + key, label, on, note);
    const b3 = (list) => '<div class="gm-b3">' + list.map(([k, l]) => '<button class="gm-chip" data-' + k + ">" + l + "</button>").join("") + "</div>";
    const sounds = COUNTERS.filter((d) => window.MTGPlaySounds && MTGPlaySounds.has(d.k)).map((d) => [d.k, d.icon + " " + d.label]).concat([["boo", "👎 Boo"], ["fart", "💨 Fart"]]);
    const snd = opts.sounds !== false;
    const body = '<section class="gm-sec"><label class="gm-lbl">New game</label>' +
      sel("gcount", "Players", [2, 3, 4, 5, 6].map((n) => [n, n + " players"]), game.players.length) +
      sel("glife", "Starting life", [20, 25, 30, 40].map((l) => [l, l + " life"]), game.life) +
      b3([["restart", "Restart"], ["seat", "Shuffle seats"], ["arrange", "Match table"]]) +
      '</section><section class="gm-sec"><label class="gm-lbl">During the game</label>' +
      sw("clockon", "Chess clock", c.on) +
      sel("glimit", "Turn limit", [0, 1, 2, 3, 5].map((m) => [m, m ? m + " min turns" : "No turn limit"]), c.limit || 0) +
      b3([["gmrp", "Randomizer"], ["resetclock", "Reset clocks"], ["resetthreat", "Clear votes"]]) +
      '</section><section class="gm-sec"><label class="gm-lbl">Screen</label>' +
      sw2("data-screen", "Showing on", "Tablet", "TV", tv) +
      sw("depth", "3D art", opts.depth !== false) +
      (tv ? sw("tvfx", "Portals", opts.tvfx !== false) : sw("tilt", "Tilted panels", opts.tilt)) +
      '</section><section class="gm-sec"><label class="gm-lbl">Sounds and device</label>' +
      sw("snd", "Table sounds", snd, "Phones stay quiet") +
      '<div class="gm-f"><select class="sel gm-sel gm-grow" id="ghear" aria-label="Sound to test"' + (snd ? "" : " disabled") + ">" + sounds.map(([k, l]) => '<option value="' + k + '">' + l + "</option>").join("") + '</select><button class="gm-chip gm-play" data-hear' + (snd ? "" : " disabled") + ">▶ Play</button></div>" +
      sw("hap", "Haptic taps", opts.haptics, "iPhone only") + "</section>" +
      (!tv && opts.tilt ? '<section class="gm-sec gm-full gm-two"><label class="gm-lbl">Tilted panels</label>' + sw2("data-tlook", "Look", "Plain", "Bold", opts.tlook !== "plain") +
        '<label class="gm-f"><span>Strength</span><input type="range" class="gm-range gm-grow" id="gtilt" min="10" max="40" step="5" value="' + (opts.tiltAmt == null ? 25 : opts.tiltAmt) + '" aria-label="How strong the tilt is"></label></section>' : "") +
      '<section class="gm-sec gm-full gm-two gm-verbox"><label class="gm-lbl">Version</label><div class="gm-f"><span class="gm-ver">' + (window.MTG_VERSION ? MTG_VERSION.label() : "Unknown") + '</span></div><div class="gm-f"><span class="gm-note" id="gvernew">Checking for a newer push…</span></div></section>' +
      '<p class="gm-note gm-foot">Each player sets their own name, colors, turn glow and life number on their phone, or in their panel\'s menu here.</p>';
    if (window.MTG_VERSION) MTG_VERSION.check().then((l) => {
      const el = document.getElementById("gvernew"); if (!el) return;
      if (!l) { el.textContent = "Couldn't check for a newer push just now."; return; }
      if (!MTG_VERSION.newer(l)) { el.textContent = "This is the newest push."; return; }
      el.innerHTML = "Build " + l.n + " (pushed " + esc(MTG_VERSION.when(l.at)) + ') is out. <button class="gm-chip on" data-vload>Load it</button>';
      el.closest(".gm-f") && el.closest(".gm-f").classList.add("gm-new");
      el.querySelector("[data-vload]").addEventListener("click", () => MTG_VERSION.reload(l));
    });
    const again = () => gameMenu();
    const bg = modal("Game", body, (e) => {
      const t = e.target.closest("button"); if (!t) return;
      if (t.dataset.restart !== undefined) { if (!confirm("Reset life, counters and clocks?")) return; newGame({ ...opts, count: game.players.length, life: game.life, clock: c.on, limit: c.limit, seats: game.players.map(seatOf) }); closeModal(); return render(); }
      if (t.dataset.seat !== undefined) { game.players = shuffle(game.players); save(); closeModal(); return render(); }
      if (t.dataset.arrange !== undefined) { closeModal(); return setArranging(true); }
      if (t.dataset.clockon !== undefined) { c.on = !c.on; c.running = false; opts.clock = c.on; store.set(OPTS, opts); save(); render(); return again(); }
      if (t.dataset.resetthreat !== undefined) { game.threat = {}; save(); closeModal(); return; }
      if (t.dataset.resetclock !== undefined) { game.players.forEach((p) => (p.time = 0)); Object.assign(c, { turn: 1, turnUsed: 0, running: false, active: game.players[0].id, holder: game.players[0].id, first: game.players[0].id, started: false, warned: 0 }); save(); closeModal(); return; }
      if (t.dataset.snd !== undefined) {
        opts.sounds = opts.sounds === false; store.set(OPTS, opts);
        if (window.MTGPlaySounds) { if (opts.sounds) MTGPlaySounds.unlock(); else MTGPlaySounds.sleep(); }
        return again();
      }
      if (t.dataset.hear !== undefined) { const k = $("#ghear").value; if (window.MTGPlaySounds) MTGPlaySounds.unlock().then(() => MTGPlaySounds.play(k, true)); return; }
      if (t.dataset.hap !== undefined) { opts.haptics = !opts.haptics; store.set(OPTS, opts); haptic(); return again(); }
      if (t.dataset.gmrp !== undefined) { haptic(); return diceMenu(randomPlayer()); }
      if (t.dataset.tvfx !== undefined) { opts.tvfx = opts.tvfx === false; store.set(OPTS, opts); setGlow(); return again(); }
      if (t.dataset.depth !== undefined) { opts.depth = opts.depth === false; store.set(OPTS, opts); setGlow(); cutAll(); return again(); }
      if (t.dataset.screen !== undefined) { opts.screen = tv ? "table" : "tv"; store.set(OPTS, opts); render(); if (host && host.code && game) host.publish(); return again(); }
      if (t.dataset.tlook !== undefined) { opts.tlook = opts.tlook === "plain" ? "bold" : "plain"; store.set(OPTS, opts); setGlow(); return again(); }
      if (t.dataset.tilt !== undefined) { opts.tilt = !opts.tilt; store.set(OPTS, opts); sizePanels(); if (host && host.code && game) host.publish(); return again(); }
    }, "gm-wide");
    const tr = $("#gtilt");
    if (tr) tr.addEventListener("input", () => { opts.tiltAmt = +tr.value; store.set(OPTS, opts); sizePanels(); });
    const on = (id, f) => { const el = bg.querySelector("#" + id); if (el) el.addEventListener("change", () => f(el)); };
    on("gcount", (el) => { const n = +el.value; if (!confirm("Start a new " + n + "-player game?")) { el.value = game.players.length; return; } opts.count = n; store.set(OPTS, opts); newGame({ ...opts, life: game.life, seats: game.players.map(seatOf) }); closeModal(); render(); });
    on("glife", (el) => { const l = +el.value; if (!confirm("Start a new game at " + l + " life?")) { el.value = game.life; return; } opts.life = l; store.set(OPTS, opts); newGame({ ...opts, count: game.players.length, seats: game.players.map(seatOf) }); closeModal(); render(); });
    on("glimit", (el) => { c.limit = +el.value; c.warned = 0; opts.limit = c.limit; store.set(OPTS, opts); save(); update(); });
  }

  // picks a random living player, as the dice menu's Randomizer button and the Game menu's both do
  function randomPlayer() {
    const alive = living();
    if (!alive.length) return "Nobody is left in the game";
    // skip anyone the table already shows as having lost, as passing the turn does
    const can = alive.filter((p) => !losses(p).length), pool = can.length ? can : alive;
    const pick = randomPlayer.pick = pool[Math.floor(Math.random() * pool.length)];
    // Before the first turn starts, the random player goes first: the clock waits on their panel.
    if (notStarted()) { const c = game.clock; c.active = c.holder = c.first = pick.id; save(); update(); return "<b>" + esc(pick.name) + "</b> goes first. Tap their clock to start."; }
    return "<b>" + esc(pick.name) + "</b>";
  }
  function diceMenu(result) {
    const dice = [4, 6, 8, 10, 12, 20];
    const body = '<div class="gm-result">' + (result || "Roll a die or flip a coin") + "</div>" +
      '<div class="gm-dice"><button data-coin>Coin flip</button>' + dice.map((d) => '<button data-d="' + d + '">d' + d + "</button>").join("") + '<button data-custom>d?</button></div>' +
      '<div class="gm-row"><button class="gm-chip on" data-rp>Randomizer</button><button class="gm-chip" data-ro>Random opponent</button></div>';
    modal("Dice & coins", body, (e) => {
      const t = e.target.closest("button"); if (!t) return;
      haptic();
      const r = (n) => 1 + Math.floor(Math.random() * n);
      if (t.dataset.coin !== undefined) return diceMenu(Math.random() < 0.5 ? "Heads" : "Tails");
      if (t.dataset.d) return diceMenu("d" + t.dataset.d + ": <b>" + r(+t.dataset.d) + "</b>");
      if (t.dataset.custom !== undefined) { const n = parseInt(prompt("How many sides?", "100"), 10); if (n > 1) diceMenu("d" + n + ": <b>" + r(n) + "</b>"); return; }
      if (t.dataset.rp !== undefined) return diceMenu(randomPlayer());
      const alive = living();
      if (!alive.length) return diceMenu("Nobody is left in the game");
      if (t.dataset.ro !== undefined) { const me = game.clock.on ? game.clock.active : null, pool = alive.filter((p) => p.id !== me); if (!pool.length) return diceMenu("No opponent is left"); return diceMenu((me != null ? esc(P(me).name) + " targets " : "") + "<b>" + esc(pool[r(pool.length) - 1].name) + "</b>"); }
    });
  }

  function logView() {
    const name = (id) => { const p = P(id); return p ? esc(p.name) : "?"; };
    const label = (e) => e.kind === "life" ? "life " + (e.d > 0 ? "+" : "") + e.d + " → " + e.v
      : e.kind === "cmd" ? "commander damage from " + name(e.from) + " " + (e.d > 0 ? "+" : "") + e.d + " → " + e.v
      : e.kind === "counter" ? (COUNTERS.find((d) => d.k === e.k) || { label: e.k }).label + (e.d ? " " + (e.d > 0 ? "+" : "") + e.d + " → " + e.v : e.v ? " gained" : " lost")
      : e.kind === "ko" ? (e.v ? "knocked out ☠" : "back in") : "turn " + e.v + " starts";
    const groups = [];
    for (const e of game.log.slice().reverse()) {
      const key = e.turn + ":" + e.active;
      let g = groups[groups.length - 1];
      if (!g || g.key !== key) groups.push((g = { key, turn: e.turn, active: e.active, items: [] }));
      if (e.kind !== "turn") g.items.push(e);
    }
    const body = groups.length ? groups.map((g) => '<div class="gm-turn"><div class="gm-th">Turn ' + g.turn + " · " + name(g.active) + "</div>" + (g.items.length ? g.items.map((e) => '<div class="gm-le"><b style="color:' + (P(e.pid) || {}).color + '">' + name(e.pid) + "</b> " + label(e) + "</div>").join("") : '<div class="gm-le gm-note">No changes</div>') + "</div>").join("") : '<div class="gm-note">Nothing has happened yet.</div>';
    modal("Game log", body);
  }

  // ---------- phone remotes ----------
  // The table stays in charge: phones send requests, and each is applied here like a tap on that player's panel.
  const R = () => window.MTGRemote;
  // What phones see. Clock times are left out so the running clock doesn't send an update every second.
  function snapshot() {
    const c = game.clock;
    return {
      life: game.life, day: game.day || "",
      look: { tv: opts.screen === "tv", tilt: !!opts.tilt },
      // the admin's phone shows the suggestion box; it's the phone marked in the table's Phone remotes list
      admin: opts.adminUid || "", ideas: opts.adminUid ? store.get(IDEAS, []).slice(-40).map((x) => ({ t: x.t, who: x.who || "", text: x.text })) : [],
      join: !!(host && host.open),
      roll: lastRoll || null,
      log: game.log.slice(-40).map((e) => ({ pid: e.pid, kind: e.kind, d: e.d || 0, v: e.v, k: e.k || "", from: e.from == null ? -1 : e.from, turn: e.turn || 0, active: e.active == null ? -1 : e.active })),
      players: game.players.map((p, i) => ({ id: p.id, name: p.name, color: p.color, bc: p.bc || "", gb: p.gb == null ? 50 : p.gb, ls: look(p, "ls"), lz: lifeSize(p), lp: look(p, "lp"), lc: look(p, "lc"), gl: look(p, "gl"), tz: look(p, "tz"), turn: seatView(i).turn, toff: seatView(i).off, art: p.art || "", art2: p.art2 || "", artY: artY(p), artY2: artY2(p), isCmd: !!p.isCmd, ci: cmdColors(p), life: p.life, c: p.c, cmd: p.cmd, ko: !!p.ko, scoop: !!(p.ko && p.scoop) })),
      threat: Object.assign({}, game.threat || {}),
      whispers: (game.whispers || []).slice(-WKEEP),
      // the secret ticks (sa, sb) stay on the table
      deals: (game.deals || []).filter((x) => P(x.a) && P(x.b)).map((x) => ({ i: x.i, a: x.a, b: x.b, by: x.by, n: x.n, r: x.r, st: x.st, t: x.t, u: x.u })),
      clock: { on: !!c.on, active: c.active, holder: c.holder, running: !!c.running, turn: c.turn, undo: undoOpen() ? undoPass.by : -1, tot: Math.round(totalMark().tot), since: c.running ? totalMark().at : 0 },
    };
  }
  // A die or coin from a phone: the table rolls it, shows it on that player's panel, and every phone sees it.
  let lastRoll = null;
  const rollAt = {};
  function phoneRoll(pid, sides) {
    if (![2, 4, 6, 8, 10, 12, 20].includes(sides)) return;
    const now = Date.now(); if (rollAt[pid] && now - rollAt[pid] < 1500) return;
    rollAt[pid] = now;
    const v = 1 + Math.floor(Math.random() * sides);
    lastRoll = { by: pid, sides, v, n: (lastRoll ? lastRoll.n : 0) + 1 };
    const txt = sides === 2 ? (v === 1 ? "Heads" : "Tails") : String(v);
    const el = $('#game .pinner[data-pid="' + pid + '"]');
    if (el) {
      const f = document.createElement("div"); f.className = "proll";
      f.innerHTML = "<small>" + (sides === 2 ? "Coin flip" : "d" + sides) + "</small>" + txt;
      el.appendChild(f); setTimeout(() => f.remove(), 3500);
    }
    save();
  }
  // The Randomizer from a phone: picks a living player, the same way the table's button does.
  function phoneRandomizer(pid) {
    const now = Date.now(); if (rollAt[pid] && now - rollAt[pid] < 1500) return;
    rollAt[pid] = now;
    if (!living().length) return;
    randomPlayer.pick = null; randomPlayer();
    const pick = randomPlayer.pick; if (!pick) return;
    lastRoll = { by: pid, sides: 0, v: pick.id, n: (lastRoll ? lastRoll.n : 0) + 1 };
    const el = $('#game .pinner[data-pid="' + pick.id + '"]');
    if (el) { const f = document.createElement("div"); f.className = "proll"; f.innerHTML = "<small>Randomizer</small>🎯"; el.appendChild(f); setTimeout(() => f.remove(), 3500); }
    save();
  }
  // What only the admin's phone may do. The table checks who sent it.
  function adminOp(op, d) {
    if (!opts.adminUid || op.uid !== opts.adminUid) return;
    if (op.k === "adm-idel") { const t = +op.s; store.set(IDEAS, store.get(IDEAS, []).filter((x) => x.t !== t)); }
    else if (op.k === "adm-iclr") store.set(IDEAS, []);
    else if (op.k === "adm-lock" && host) { host.setOpen(d > 0); }
    else return;
    save();
  }
  // A color from the phone's slider, as a hex like the table's own swatches.
  // The phone's turn-glow brightness, 0..100 (50 is the usual glow), as a size and strength for the panel's turn ring.
  const glowK = (p) => (0.3 + 1.4 * (p.gb == null ? 50 : p.gb) / 100).toFixed(2);
  function hueHex(h) {
    const s = 0.58, l = 0.55, k = (n) => (n + h / 30) % 12, a = s * Math.min(l, 1 - l);
    const f = (n) => Math.round(255 * (l - a * Math.max(-1, Math.min(k(n) - 3, 9 - k(n), 1)))).toString(16).padStart(2, "0");
    return "#" + f(0) + f(8) + f(4);
  }
  function applyRemote(op, pid) {
    if (!game || !P(pid)) return;
    op.uid = String(op.uid || "");
    const d = Math.max(-50, Math.min(50, Math.trunc(+op.d || 0)));
    if (op.a === "life" && d) changeLife(pid, d);
    else if (op.a === "cmd") {
      const q = P(+op.from), slot = +op.slot;
      if (q && q.id !== pid && (slot === 0 || (slot === 1 && q.art2)) && d) changeCmd(pid, q.id, slot, Math.sign(d));
    } else if (op.a === "counter") {
      // "ko" is the phone's death button; it counts only when the table also sees a loss
      if (op.k === "ko") { const q = P(pid); if (q && !q.ko && losses(q).length) markDead(pid); return; }
      // the phone's always-there buttons; the phone asks "are you sure" first
      if (op.k === "die" || op.k === "scoop") return markDead(pid, op.k === "scoop");
      if (op.k === "revive") return revive(pid);
      if (op.k === "threat") { const q = P(+op.from); return setThreat(pid, q && !q.ko ? q.id : null); }
      if (op.k === "unthreat") return setThreat(pid, null);
      if (op.k === "whisper") {
        const n = Array.from(String(op.n || "").trim()).slice(0, 150).join("");
        // a group whisper lists everyone it goes to in s ("0,2,3"), since the database takes no other fields
        const ids = (/^[0-5](,[0-5]){0,5}$/.test(String(op.s || "")) ? String(op.s).split(",") : [op.from]).map(Number);
        const tos = [...new Set(ids)].filter((id) => id !== pid && P(id));
        if (tos.length && n) addWhisper(pid, tos, n);
        return;
      }
      if (/^(deal|dcounter|daccept|dreject|dsecret)$/.test(op.k || "")) return dealOp(pid, op, d);
      if (op.k === "boo" || op.k === "fart") return react(pid, op.k);
      if (op.k === "roll") return phoneRoll(pid, d);
      if (op.k === "rollp") return phoneRandomizer(pid);
      if (/^adm-/.test(op.k || "")) return adminOp(op, d);
      const def = COUNTERS.find((x) => x.k === op.k);
      if (def) changeCounter(pid, def.k, def.flag ? 1 : Math.sign(d));
    } else if (op.a === "clock" && game.clock.on) { if (op.k === "undo") fatFingerReturn(pid); else clockTap(pid); }
    else if (op.a === "name") {
      const n = Array.from(String(op.s || "").trim()).slice(0, 40).join("");
      if (!n || n === P(pid).name) return;
      P(pid).name = n; save();
      // in place, so a window open on the table stays open
      setBanner(pid);
      flashPanel(pid);
      document.querySelectorAll('#game [data-cmd$=":' + pid + ':0"] i, #game [data-cmd$=":' + pid + ':1"] i').forEach((el) => (el.textContent = shortName(n)));
    } else if (op.a === "art" && op.k === "y") {
      // the phone's picture-position slider: d is -50..50, so 0..100 down the art
      const y = Math.max(0, Math.min(100, Math.round((d + 50) / 5) * 5));
      if (y === artY(P(pid))) return;
      P(pid).artY = y; save(); setArtY(pid);
    } else if (op.a === "art" && op.k === "y2") {
      // the phone's partner picture position, the same way
      const y = Math.max(0, Math.min(100, Math.round((d + 50) / 5) * 5));
      if (!P(pid).art2 || y === artY2(P(pid))) return;
      P(pid).artY2 = y; save(); setArtY(pid);
    } else if (op.a === "art" && op.k === "c") {
      // the phone's "this is my commander" switch
      const on = d > 0; if (on === !!P(pid).isCmd) return;
      P(pid).isCmd = on; save(); setBanner(pid); flashPanel(pid);
    } else if (op.a === "art" && (op.k === "bc" || op.k === "bc0")) {
      // the phone's border color: a spot on the color wheel, or back to matching the panel color
      const c = op.k === "bc0" ? "" : hueHex(Math.round((d + 50) * 3.6)); if (c === (P(pid).bc || "")) return;
      if (c) P(pid).bc = c; else delete P(pid).bc; save(); render();
    } else if (op.a === "art" && op.k === "gb") {
      // the phone's turn-glow brightness
      const g = Math.max(0, Math.min(100, Math.round(d + 50))); if (g === (P(pid).gb == null ? 50 : P(pid).gb)) return;
      P(pid).gb = g; save(); render();
    } else if (op.a === "art" && op.k === "lz") {
      // the phone's life number size slider: d is the size in fives
      const z = Math.round(d) * 5; if (z < LZ_MIN || z > LZ_MAX || z === lifeSize(P(pid))) return;
      P(pid).lz = z; save(); render();
    } else if (op.a === "art" && LOOKS[op.k]) {
      // the phone's life number and turn glow choices: d picks from the list
      const v = LOOKS[op.k][Math.round(d)]; if (!v || v === look(P(pid), op.k)) return;
      P(pid)[op.k] = v; save(); render();
    } else if (op.a === "art" && op.k === "hue") {
      // the phone's color slider: d is -50..50, round the color wheel
      const c = hueHex(Math.round((d + 50) * 3.6)); if (c === P(pid).color) return;
      P(pid).color = c; save(); render();
    } else if (op.a === "art" && (op.k === "turn" || op.k === "tilt")) {
      // the phone's panel direction and tilt; they belong to the spot on the table, like the table's own buttons
      if (opts.screen === "tv") return;
      const seat = game.players.indexOf(P(pid)), sv = seatView(seat);
      if (op.k === "turn") { const t = (((d % 4) + 4) % 4) * 90; if (t === sv.turn) return; setSeatView(seat, { turn: t }); render(); }
      else { if (!opts.tilt) return; const off = d <= 0; if (off === sv.off) return; setSeatView(seat, { off }); sizePanels(); }
      flashPanel(pid); save();
    } else if (op.a === "art" && op.k === "p") {
      // the phone's partner commander; an empty name removes it
      const n = Array.from(String(op.n || "").replace(/[\u0000-\u001f]/g, "").trim()).slice(0, 150).join("") || null;
      if (n === (P(pid).art2 || null)) return;
      const base = (v) => String(v || "").replace(/@[^@]*$/, "");
      if (n && base(n) === base(P(pid).art)) return;   // the same card as the main commander isn't a partner
      if (n !== P(pid).art2) P(pid).artY2 = null;   // a new partner starts at the usual spot
      P(pid).art2 = n; save(); render(); flashPanel(pid);
    } else if (op.a === "art") {
      // a card name from the phone's search; an empty one clears the background
      const n = Array.from(String(op.n || "").replace(/[\u0000-\u001f]/g, "").trim()).slice(0, 150).join("") || null;
      if (n === (P(pid).art || null)) return;
      newArt(P(pid), n); save(); setArtY(pid); setBanner(pid);
      // in place, like a rename, so a window open on the table stays open
      const cells = [...document.querySelectorAll('#game .pinner[data-pid="' + pid + '"] .pbg:not(.split), #game .pinner[data-pid="' + pid + '"] .pbg1, #game [data-cmd$=":' + pid + ':0"]')];
      // and the commander damage window, if it's open with this player's row
      document.querySelectorAll('#gmodal [data-cmdd^="' + pid + ':0:"]').forEach((b) => { const a = b.closest(".gm-cmd") && b.closest(".gm-cmd").querySelector(".gm-cmdart"); if (a && !cells.includes(a)) cells.push(a); });
      flashPanel(pid);
      cells.forEach((el) => {
        el.dataset.art = n || ""; el.style.backgroundImage = ""; el.classList.remove("cut"); el.style.removeProperty("--cut");
        if (n && window.Scry) Scry.art(n, (img) => { if (img && el.dataset.art === n) { el.style.backgroundImage = 'url("' + img.art + '")'; cutArt(el); } });
      });
    }
  }
  // ---------- suggestion box ----------
  // Ideas players send from their phones. They're kept on this device until someone clears them.
  // Returns false when it couldn't be kept here, so it stays in the database for the next try.
  const ideaTimes = {};
  function gotIdea(v) {
    const list = store.get(IDEAS, []);
    if (list.some((x) => x.t === v.t && x.text === v.text)) return true;
    // more than 5 a minute from one phone is dropped, so one phone can't flood the box
    const now = Date.now(), times = (ideaTimes[v.uid] || []).filter((t) => t > now - 60000);
    if (times.length >= 5) return true;
    ideaTimes[v.uid] = times.concat(now);
    list.push({ who: v.who.slice(0, 30), text: v.text.slice(0, 500), t: v.t, seen: false });
    store.set(IDEAS, list.slice(-200));
    const kept = store.get(IDEAS, []).some((x) => x.t === v.t && x.text === v.text);
    if (host && host.code && game) host.publish();   // the admin's phone shows it
    return kept;
  }
  function setArtY(pid) {
    const q = '#game .pinner[data-pid="' + pid + '"] ', el = $(q + ".pbg1") || $(q + ".pbg"), el2 = $(q + ".pbg2");
    if (el) el.style.backgroundPosition = artPos(P(pid));
    if (el2) el2.style.backgroundPosition = artPos2(P(pid));
    const s = $("#pary"); if (s && +s.dataset.pid === pid) s.value = artY(P(pid));
    const s2 = $("#pary2"); if (s2 && +s2.dataset.pid === pid) s2.value = artY2(P(pid));
  }
  // A quick ring around a player's panel when their phone changes their name or background, so the table sees it happen.
  function flashPanel(pid) {
    const el = $('#game .pinner[data-pid="' + pid + '"]'); if (!el) return;
    const f = document.createElement("div"); f.className = "pflash";
    el.appendChild(f); setTimeout(() => f.remove(), 1200);
  }
  let lastJoin = null;
  function remoteChanged() {
    if (open) update();
    if (host && host.code && game && lastJoin !== host.open) { lastJoin = host.open; host.publish(); }   // phones show whether joining is locked
    const m = $("#gmodal .gm[data-phones]"); if (m) phonesMenu();
  }
  // Starts phone remotes, or picks up the room this table made before a reload.
  async function ensureHost(resumeOnly) {
    if (!R() || !R().available() || !game) return null;
    const saved = store.get(REMOTE, null);
    if (resumeOnly && !saved) return null;
    if (!host) host = R().Host({ snapshot, apply: applyRemote, changed: remoteChanged, idea: gotIdea });
    if (host.code || host.starting) return host;
    host.starting = true; host.error = "";
    try {
      const code = await host.start(saved && saved.code, saved && saved.map);
      if (host.stopAsked) { host.stopAsked = false; host.starting = false; await host.stop(); return host; }   // stopped while starting
      store.set(REMOTE, { code });
    }
    catch (e) { host.stopAsked = false; host.error = e && e.message === "not-configured" ? "" : "Couldn't reach the phone service. Check the internet connection and try again."; }
    host.starting = false; remoteChanged();
    return host;
  }
  function stopRemote() {
    const saved = store.get(REMOTE, null);
    store.set(REMOTE, null);
    if (host && host.starting) host.stopAsked = true;
    else if (host && host.code) host.stop();
    else if (saved && saved.code && R() && R().available()) R().deleteRoom(saved.code).catch(() => {});   // not picked up since a reload
  }
  let qrLoading = false;
  function qrSVG(text) {
    if (!window.qrcode) {
      if (!qrLoading) { qrLoading = true; const sc = document.createElement("script"); sc.src = "vendor/qrcode.js"; sc.onload = remoteChanged; sc.onerror = () => { qrLoading = false; }; document.head.appendChild(sc); }
      return "";
    }
    const q = window.qrcode(0, "M"); q.addData(text); q.make();
    return q.createSvgTag({ cellSize: 4, margin: 2, scalable: true });
  }
  function phonesMenu() {
    let body;
    if (!R() || !R().available()) {
      body = '<div class="gm-note" style="margin-top:0">Phone remotes aren\'t set up yet. Once they are, each player can join this game from their phone and change their own life and counters there.</div>';
    } else if (!host || (!host.code && !host.starting)) {
      body = (host && host.error ? '<div class="gm-note gm-err">' + esc(host.error) + "</div>" : "") +
        '<div class="gm-note" style="margin-top:0">Let players change their own life, counters and commander damage from their phones. This table still shows everything, and phones need no app or account.</div>' +
        '<div class="gm-row"><button class="gm-chip on" data-rstart>Let phones join</button></div>' +
        '<div class="gm-note">The game\'s names and numbers go through Google\'s Firebase service while phones are connected. Ending the game deletes them.</div>';
    } else if (!host.code) {
      body = '<div class="gm-note" style="margin-top:0">Starting…</div>';
    } else {
      const url = R().joinURL(host.code), phones = Object.keys(host.members).length;
      body = '<div class="gm-join"><div class="gm-qr">' + qrSVG(url) + '</div><div><div class="gm-lbl" style="margin-top:0">Scan, or open</div><div class="gm-url">' + esc(url.replace(/^https?:\/\//, "").replace(/#.*$/, "")) + '</div><div class="gm-lbl">and enter</div><div class="gm-code">' + esc(host.code) + "</div></div></div>" +
        (host.online ? "" : '<div class="gm-note gm-err">This table is offline. Phones\' changes will arrive when it reconnects.</div>') +
        (host.error ? '<div class="gm-note gm-err">' + esc(host.error) + "</div>" : "") +
        '<label class="gm-lbl">Players</label>' + game.players.map((p) => {
          const uid = host.seats[p.id];
          return '<div class="gm-seat"><i style="background:' + p.color + '"></i><span>' + esc(p.name) + "</span>" + (uid ? '<em>📱 on a phone</em><button class="gm-chip' + (uid === opts.adminUid ? " on" : "") + '" data-radmin="' + esc(uid) + '">' + (uid === opts.adminUid ? "★ Admin" : "Make admin") + '</button><button class="gm-chip" data-rfree="' + p.id + '">Free</button>' : "<em>on this table</em>") + "</div>";
        }).join("") +
        '<div class="gm-note">The admin phone gets the suggestion box and table controls. This table remembers it for later games.</div>' +
        (host.ideasOff ? '<div class="gm-note gm-err">Suggestions are off: Firebase refused them. Publish the newest rules in the Firebase console, and they turn on within about 20 seconds.</div>' : "") +
        '<div class="gm-note">' + phones + (phones === 1 ? " phone has" : " phones have") + " joined.</div>" +
        '<div class="gm-row"><button class="gm-chip' + (host.open ? " on" : "") + '" data-ropen>' + (host.open ? "New phones can join" : "Joining is locked") + '</button><button class="gm-chip" data-rstop>Stop phone remotes</button></div>' +
        '<div class="gm-note">Lock joining once everyone is in. Stopping disconnects every phone and deletes this game from the phone service.</div>';
    }
    const bg = modal("Phone remotes", body, (e) => {
      const t = e.target.closest("button"); if (!t) return;
      if (t.dataset.rstart !== undefined) { ensureHost(false); return phonesMenu(); }
      if (t.dataset.rfree) { host.freeSeat(+t.dataset.rfree); return; }
      if (t.dataset.radmin) { opts.adminUid = opts.adminUid === t.dataset.radmin ? "" : t.dataset.radmin; store.set(OPTS, opts); save(); return phonesMenu(); }
      if (t.dataset.ropen !== undefined) { host.setOpen(!host.open); return; }
      if (t.dataset.rstop !== undefined) { if (!confirm("Disconnect every phone?")) return; stopRemote(); return phonesMenu(); }
    });
    bg.querySelector(".gm").setAttribute("data-phones", "");
  }

  // ---------- open / close ----------
  async function keepAwake() { try { if ("wakeLock" in navigator && open) wake = await navigator.wakeLock.request("screen"); } catch (e) { /* not allowed right now */ } }
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible" && open) keepAwake(); });
  function openTable() {
    if (!game) newGame(opts);
    open = true;
    let g = $("#game");
    if (!g) { g = document.createElement("div"); g.id = "game"; document.body.appendChild(g); bind(); }
    g.classList.remove("hidden");
    document.body.classList.add("ingame");
    render(); startTicking(); keepAwake();
    ensureHost(true);   // reconnect phones after a reload
  }
  function close() {
    if (cellWatch) cellWatch.disconnect();
    if (game && game.clock.running) setRunning(false);
    open = false; stopTicking();
    if (window.MTGPlaySounds) MTGPlaySounds.sleep();
    const g = $("#game"); if (g) g.classList.add("hidden");
    document.body.classList.remove("ingame");
    if (wake) { wake.release().catch(() => {}); wake = null; }
    renderSetup();
  }
  // A turn of the screen picks the other layout; any other size change only resizes the panels.
  // It looks again a little later, because iPad Safari can report the old width and height at first.
  function relayout() {
    if (!open || !game) return;
    if ((window.innerHeight >= window.innerWidth) !== lastPortrait) render(); else sizePanels();
  }
  const onTurn = () => { relayout(); clearTimeout(onTurn.a); clearTimeout(onTurn.b); onTurn.a = setTimeout(relayout, 250); onTurn.b = setTimeout(relayout, 800); };
  window.addEventListener("resize", onTurn);
  window.addEventListener("orientationchange", onTurn);

  // ---------- the Play tab (outside a game) ----------
  function renderSetup() {
    const el = $("#playsetup"); if (!el) return;
    const g = game, profs = store.get(PROFILES, []);
    let h = "";
    if (g) {
      const leader = g.players.filter((p) => !p.ko).sort((a, b) => b.life - a.life)[0];
      h += '<div class="panel item"><b>Game in progress</b><div class="d">' + g.players.length + " players · turn " + g.clock.turn + " · started " + new Date(g.started).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) +
        (leader ? " · " + esc(leader.name) + " leads at " + leader.life : "") + '</div><div class="chips"><button class="btn primary" data-p="resume">Resume game</button><button class="btn" data-p="discard">End game</button></div></div>';
    }
    h += '<section class="block"><h2>New game</h2><div class="panel item">' +
      '<div class="d">Players</div><div class="chips" style="padding-top:6px">' + [2, 3, 4, 5, 6].map((n) => '<button class="chip' + (opts.count === n ? " on" : "") + '" data-p="count" data-v="' + n + '">' + n + "</button>").join("") + "</div>" +
      '<div class="d" style="margin-top:10px">Starting life</div><div class="chips" style="padding-top:6px">' + [20, 25, 30, 40].map((n) => '<button class="chip' + (opts.life === n ? " on" : "") + '" data-p="life" data-v="' + n + '">' + n + "</button>").join("") + "</div>" +
      swRow('data-p="clock"', "Chess clock", opts.clock) +
      '<div class="chips" style="padding-top:6px">' + [0, 1, 2, 3, 5].map((m) => '<button class="chip' + (opts.limit === m ? " on" : "") + '" data-p="limit" data-v="' + m + '">' + (m ? m + " min turns" : "No turn limit") + "</button>").join("") + "</div>" +
      swRow('data-p="random"', "Random seating", opts.random) +
      (profs.length ? '<div class="d" style="margin-top:10px">Saved players: ' + profs.map((f) => esc(f.name)).join(", ") + " · load them from a player's menu during the game</div>" : "") +
      '<div class="chips"><button class="btn primary" data-p="start">' + (g ? "Start a new game" : "Start game") + "</button></div></div></section>" +
      '<div class="d" style="margin:14px 2px">Set the iPad in the middle of the table. Each panel faces its player (casting to a TV? Pick TV in the ☰ menu to keep them all upright). Tap the top of a panel for +1 and the bottom for −1 (each player can switch to left and right in their panel\'s menu); hold for 10. Tap a player\'s name for counters, commander damage and art. With the clock on, tap your own clock to pass the turn, or another player\'s clock to give them priority.</div>';
    el.innerHTML = h;
  }
  function initSetup() {
    const el = $("#playsetup"); if (!el || el.dataset.bound) return;
    el.dataset.bound = "1";
    el.addEventListener("click", (e) => {
      const b = e.target.closest("[data-p]"); if (!b) return;
      const a = b.dataset.p, v = +b.dataset.v;
      if (a === "count") opts.count = v;
      if (a === "life") opts.life = v;
      if (a === "clock") opts.clock = !opts.clock;
      if (a === "limit") opts.limit = v;
      if (a === "random") opts.random = !opts.random;
      store.set(OPTS, opts);
      if (a === "resume") return openTable();
      if (a === "discard") { if (confirm("End this game? Its life totals and log will be cleared.")) { game = null; store.set(SAVE, null); stopRemote(); } }
      if (a === "start") {
        if (game && !confirm("Start a new game? The current one will be replaced.")) return;
        const seats = game ? game.players.map(seatOf) : [];
        const deck = APP().deck();
        if (!seats.length && deck && deck.commanders && deck.commanders[0]) seats.push({ name: "Player 1", art: deck.commanders[0], art2: deck.commanders[1] || null, isCmd: true });
        newGame({ ...opts, seats });
        return openTable();
      }
      renderSetup();
    });
    renderSetup();
  }

  window.MTGPlay = { init: initSetup, open: openTable, render: renderSetup };
})();
