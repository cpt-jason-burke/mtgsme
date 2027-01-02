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
  // A name or background sent from this phone shows here right away, then a note says whether the table took it.
  const waits = {};   // kind (name or art) -> { v, label, timer }
  let note = "", noteSeat = null;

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

  // ---------- your-turn alert ----------
  // A short chime, and a buzz where the phone allows it (Android; iPhones don't let a web page vibrate
  // on its own), when the table passes the turn to this phone's player. Sound needs one tap on the page
  // first, which every player makes anyway, and on iPhone it follows the silent switch.
  const ALERT = "phone-turn-alert-v1";
  const alertOpts = Object.assign({ sound: true, buzz: true }, store.get(ALERT, {}) || {});
  const canBuzz = typeof navigator.vibrate === "function";
  let audio = null, lastTurnKey = null, selfTurnAt = 0;
  function unlockAudio() {
    try {
      const AC = window.AudioContext || window.webkitAudioContext; if (!AC) return;
      if (!audio) audio = new AC();
      if (audio.state === "suspended") audio.resume().catch(() => {});
    } catch (e) { audio = null; }
  }
  document.addEventListener("pointerdown", unlockAudio, { capture: true, passive: true });
  function chime() {
    if (!audio || audio.state !== "running") return;
    const t0 = audio.currentTime;
    [[880, 0], [1320, 0.16]].forEach(([f, at]) => {
      const o = audio.createOscillator(), g = audio.createGain();
      o.type = "sine"; o.frequency.value = f;
      g.gain.setValueAtTime(0.0001, t0 + at); g.gain.exponentialRampToValueAtTime(0.35, t0 + at + 0.02); g.gain.exponentialRampToValueAtTime(0.0001, t0 + at + 0.3);
      o.connect(g); g.connect(audio.destination); o.start(t0 + at); o.stop(t0 + at + 0.32);
    });
  }
  function turnAlert() {
    if (alertOpts.sound) chime();
    if (alertOpts.buzz && canBuzz) { try { navigator.vibrate([140, 70, 140]); } catch (e) { /* not allowed */ } }
    document.body.classList.remove("yourturn"); void document.body.offsetWidth; document.body.classList.add("yourturn");
    clearTimeout(turnAlert.t); turnAlert.t = setTimeout(() => document.body.classList.remove("yourturn"), 2600);
  }
  // Called on every update from the table: alerts once when the turn moves to this phone's player.
  function turnCheck() {
    const s = st(), c = (s && s.clock) || {}, me = mySeat();
    const key = c.on && me != null ? c.active + ":" + c.turn : null;
    const prev = lastTurnKey; lastTurnKey = key;
    if (prev == null || key == null || key === prev || c.active !== me) return;
    if (Date.now() - selfTurnAt < 4000) return;   // this phone just took the turn back itself
    turnAlert();
  }
  function alertRow() {
    const c = (st() && st().clock) || {};
    if (!c.on) return "";
    return "<h2>Your turn alert</h2><div class=\"alerts\">" +
      '<button class="ct alt' + (alertOpts.sound ? " on" : "") + '" data-a="tsound"><span class="ic">🔊</span>Sound ' + (alertOpts.sound ? "on" : "off") + "</button>" +
      (canBuzz ? '<button class="ct alt' + (alertOpts.buzz ? " on" : "") + '" data-a="tbuzz"><span class="ic">📳</span>Vibrate ' + (alertOpts.buzz ? "on" : "off") + "</button>" : "") +
      "</div>" + (canBuzz ? "" : '<p class="mute small">iPhones don\'t let a web page vibrate by itself, so you get the sound and a flash. The sound follows your silent switch.</p>');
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
    ideaBox.hidden = true;   // shown again with the player's screen
    if (!window.MTGRemote || !MTGRemote.available()) {
      app.innerHTML = '<div class="card"><h1>Phone remote</h1><p class="mute">Phone remotes aren\'t set up for this app yet.</p></div>';
      return;
    }
    if (view === "join" || !room) { closeArt(); return renderJoin(); }
    const me = mySeat();
    if (me == null || picking) { closeArt(); return renderSeats(me); }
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
        return '<button class="seat' + (taken ? " taken" : "") + (mine ? " mine" : "") + '" data-seat="' + p.id + '"' + (taken ? ' data-taken="1"' : "") + ' style="--pc:' + p.color + '"><i></i><span>' + esc(p.name) + "</span><b>" + esc(p.life) + "</b><em>" + (mine ? "you" : taken ? "taken" : "") + "</em></button>";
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
    const undo = c.undo === me.id ? '<button data-a="undo" class="undo">↩ Fat Finger Return</button>' : "";
    return '<div class="clock' + (c.active === me.id ? " mine" : "") + '"><span>' + label + " · turn " + esc(c.turn) + '<small class="ptotal">Total game time <b id="ptotal">' + fmtTotal() + "</b></small></span>" + (btn ? '<button data-a="clock">' + btn + "</button>" : "") + undo + "</div>";
  }
  // The whole game's time, counted forward here from the table's last starting point.
  function fmtTotal() {
    const c = (st() && st().clock) || {};
    const now = window.MTGRemote ? window.MTGRemote.now() : Date.now();   // Firebase's clock, same as the table's
    const ms = Math.max(0, (+c.tot || 0) + (c.since ? Math.max(0, now - c.since) : 0));
    const s = Math.floor(ms / 1000), h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), x = s % 60;
    return (h ? h + ":" + String(m).padStart(2, "0") : m) + ":" + String(x).padStart(2, "0");
  }
  setInterval(() => { const t = document.getElementById("ptotal"); if (t) t.textContent = fmtTotal(); }, 1000);
  // Each opponent's commander (and partner) with its colors, when they've marked their art as their commander.
  const PIP = { W: "White", U: "Blue", B: "Black", R: "Red", G: "Green" };
  const cmdName = (v) => String(v || "").replace(/@[^@]*$/, "");
  // my own partner and commander names, counting a change the table hasn't confirmed yet
  const myArt2 = (me) => { const a = (waits.art2 ? waits.art2.v : me.art2) || ""; return a && (waits.art ? waits.art.v : me.art) ? a : ""; };
  const myCmdLine = (me) => {
    const art = waits.art ? waits.art.v : me.art, on = waits.isCmd ? !!waits.isCmd.v : !!me.isCmd;
    return on && art ? [art, myArt2(me)].filter(Boolean).map(cmdName).join(" & ") : "";
  };
  // One card per opponent: their name, then each of their commanders with its colors and the damage it dealt you.
  // A player with no commander set still gets one damage line; a partner gets a second line with its own count.
  function oppHTML(me, q) {
    const named = q.isCmd && q.art, ci = typeof q.ci === "string" ? q.ci : null;
    // the colors are the commanders' together, so they sit once, at the right of the player's name
    const pips = named
      ? '<span class="pips" role="img"' + (ci === null ? ' data-ocmd="' + esc(JSON.stringify([q.art, q.art2].filter(Boolean).map(cmdName))) + '"' : ' aria-label="' + esc(pipSaid(ci)) + '"') + ">" + (ci === null ? "" : pipsHTML(ci)) + "</span>" : "";
    const line = (slot) => {
      const v = cmdShown(me, q.id, slot), card = named ? cmdName(slot ? q.art2 : q.art) : (slot ? "Partner" : "Commander");
      return '<div class="cmd' + (v >= 21 ? " lethal" : "") + '"><span class="cn"><em class="t">' + esc(card) + "</em></span>" +
        '<button data-cmd="' + q.id + ":" + slot + ':-1" aria-label="Less damage from ' + esc(card) + '">−</button><b data-cv="' + q.id + ":" + slot + '">' + v + '</b><button data-cmd="' + q.id + ":" + slot + ':1" aria-label="More damage from ' + esc(card) + '">+</button></div>';
    };
    return '<div class="opp" style="--pc:' + q.color + '"><div class="oh"><i></i><span>' + esc(q.name) + "</span>" + pips + "</div>" + [0].concat(q.art2 ? [1] : []).map(line).join("") + "</div>";
  }
  const wubrg = (ci) => "WUBRG".split("").filter((x) => String(ci || "").includes(x)).join("");
  // Each color as its mana symbol (Scryfall's own picture); if the picture can't load, a colored dot with the letter stays.
  const pip = (x, name) => '<em class="pip p' + x.toLowerCase() + '" title="' + name + '">' + x +
    '<img src="https://svgs.scryfall.io/card-symbols/' + x + '.svg" alt="" loading="lazy" onerror="this.remove()"></em>';
  const pipsHTML = (ci) => { ci = wubrg(ci); return ci === "" ? pip("C", "Colorless") : ci.split("").map((x) => pip(x, PIP[x])).join(""); };
  const pipSaid = (ci) => { ci = wubrg(ci); return ci === "" ? "Colorless" : ci.split("").map((x) => PIP[x]).join(", "); };
  function hydrateOppCmds() {
    if (!window.Scry) return;
    document.querySelectorAll("[data-ocmd]").forEach((el) => {
      const key = el.dataset.ocmd; let names = [];
      try { names = JSON.parse(key); } catch (e) { return; }
      const got = [];
      names.forEach((n, i) => Scry.get(n, (img) => {
        got[i] = img && typeof img.ci === "string" ? img.ci : null;
        if (got.filter((x) => x !== undefined).length < names.length || el.dataset.ocmd !== key) return;
        if (got.includes(null)) return;
        const ci = got.filter((x) => typeof x === "string").join("");
        el.innerHTML = pipsHTML(ci); el.setAttribute("aria-label", pipSaid(ci));
      }));
    });
  }
  function renderPlayer(me) {
    const opps = players().filter((q) => q.id !== me.id), why = losses(me, players());
    const c = me.c || {};
    const keepScroll = window.scrollY;
    app.innerHTML =
      '<div class="me" style="--pc:' + me.color + '"><div class="bg' + (myArt2(me) ? " split" : "") + '" data-art="' + esc(waits.art ? waits.art.v : me.art) + '" style="background-position:' + posCss(me) + '"></div>' +
        (myArt2(me) ? '<div class="bg2" data-art="' + esc(myArt2(me)) + '" style="background-position:' + posCss2(me) + '"></div>' : "") +
        '<div class="top"><button class="name" data-a="rename">' + esc(waits.name ? waits.name.v : me.name) + ' ✎</button><span class="topr"><button class="artbtn" data-a="art">🎨 My panel</button><span class="dot' + (online ? "" : " off") + '" title="' + (online ? "Connected" : "Reconnecting") + '"></span></span></div>' +
        (myCmdLine(me) ? '<div class="mycmd">' + esc(myCmdLine(me)) + "</div>" : "") +
        '<div id="lost">' + lostHTML(me, why) + "</div>" +
        '<div class="liferow"><button class="lb" data-d="-1" aria-label="Lose 1 life. Hold to lose 10 at a time.">−</button><div class="life"><span id="life">' + esc(me.life) + '</span><span class="delta" id="delta"></span></div><button class="lb" data-d="1" aria-label="Gain 1 life. Hold to gain 10 at a time.">+</button></div>' +
        (msg ? '<p class="err" id="pmsg">' + esc(msg) + "</p>" : "") +
        (note ? noteHTML() : "") +
        '<div class="steps">' + [-10, -5, 5, 10].map((d) => '<button data-d="' + d + '">' + (d > 0 ? "+" : "−") + Math.abs(d) + "</button>").join("") + "</div>" +
      "</div>" +
      (online ? "" : '<p class="err center">Reconnecting… your taps will go through once you\'re back online.</p>') +
      clockRow(me) + alertRow() +
      (opps.length ? '<h2>Opponents &amp; commander damage</h2><div class="cmds">' + opps.map((q) => oppHTML(me, q)).join("") + '</div><p class="mute small">Commander damage also comes off your life. 21 from one commander loses the game (rule 903.10a).</p>' : "") +
      "<h2>Counters</h2><div class=\"cts\">" + COUNTERS.map((d) => {
        const v = ctShown(c, d.k);
        return d.flag
          ? '<button class="ct flag' + (v ? " on" : "") + '" data-ct="' + d.k + ':1"><span class="ic">' + d.icon + "</span>" + esc(d.label) + "</button>"
          : '<div class="ct' + (v ? " on" : "") + '"><span class="ic">' + d.icon + '</span><span class="l">' + esc(d.label) + '</span><button data-ct="' + d.k + ':-1" aria-label="Less">−</button><b data-ctv="' + d.k + '">' + v + '</b><button data-ct="' + d.k + ':1" aria-label="More">+</button></div>';
      }).join("") + "</div>" +
      threatRow(me) +
      diceRow() + whisperRow(me) + reactRow() + logRow() + adminRow() +
      "<h2>Table</h2><div class=\"table\">" + players().map((q) => '<div class="tp' + (q.ko ? " ko" : "") + (q.id === me.id ? " mine" : "") + '" style="--pc:' + q.color + '"><span>' + esc(q.name) + "</span><b data-tl=\"" + q.id + "\">" + esc(q.life) + "</b></div>").join("") + "</div>" +
      '<div class="foot"><button class="link" data-a="seats">Switch player</button><button class="link" data-a="leave">Leave this game</button></div>';
    window.scrollTo(0, keepScroll);
    shape = shapeKey();
    hydrateArt(); hydrateOppCmds();
    koFx(me);
    whisperFx(me);
    dealFx(me);
    wOpen.forEach((k) => { if (document.querySelector('[data-wf="' + k + '"]')) markRead(k); });   // an open folder's new whispers are seen
    posSync(me);
    ideaBox.hidden = false;
  }
  // ---------- suggestion box ----------
  // Outside #app, so a redraw from the table never wipes what someone is typing.
  const ideaBox = $("#ideabox"), ideaText = $("#ideatext"), ideaSend = $("#ideasend"), ideaMsg = $("#ideamsg");
  const ideaDraftKey = "phone-idea-draft";
  ideaText.value = store.get(ideaDraftKey, "") || "";
  const ideaState = () => {
    const n = ideaText.value.trim().length;
    $("#ideacount").textContent = ideaText.value.length + " / 500";
    ideaSend.disabled = !n || ideaSend.dataset.busy === "1";
  };
  ideaText.addEventListener("input", () => { store.set(ideaDraftKey, ideaText.value); ideaMsg.textContent = ""; ideaMsg.className = "small"; ideaState(); });
  ideaSend.addEventListener("click", async () => {
    const text = ideaText.value.trim();
    if (!text || !phone || !phone.code) return;
    const me = mySeat() == null ? null : P(mySeat());
    ideaSend.dataset.busy = "1"; ideaState();
    ideaMsg.className = "small mute"; ideaMsg.textContent = "Sending…";
    try {
      await phone.idea(text, me ? me.name : "");
      ideaText.value = ""; store.set(ideaDraftKey, "");
      ideaMsg.className = "small ok"; ideaMsg.textContent = "✓ Sent. Thanks! It's waiting on the table.";
    } catch (e) {
      ideaMsg.className = "small bad";
      ideaMsg.textContent = /permission/i.test(String(e && (e.code || e.message)))
        ? "Suggestions aren't switched on for this table yet. Whoever runs the table needs to update its Firebase rules. Your text is saved here."
        : "Your suggestion didn't send. Check your connection and try again. Your text is saved here.";
    }
    ideaSend.dataset.busy = ""; ideaState();
  });
  ideaState();

  // ---------- background art picker ----------
  // It sits outside #app, so a redraw from the table doesn't close it while someone types.
  let artBox = null, artTimer = null, artSeq = 0;
  let partnerMode = false;
  function closeArt() { clearTimeout(artTimer); artSeq++; partnerMode = false; if (artBox) artBox.remove(); artBox = null; }
  function openArt() {
    closeArt();
    artBox = document.createElement("div");
    artBox.className = "artpick";
    artBox.innerHTML = '<div class="artcard" role="dialog" aria-label="My panel"><div class="ptabs" role="tablist"><button role="tab" data-ptab="art" class="on" aria-selected="true">🖼 Art</button><button role="tab" data-ptab="look" aria-selected="false">🎨 Look &amp; seat</button></div>' +
      '<div class="ppane" data-pane="look" hidden>' + lookHTML() + '</div><div class="ppane" data-pane="art"><label for="artq">Background art</label>' +
      '<input id="artq" placeholder="Search any card name" autocomplete="off" autocapitalize="none" spellcheck="false">' +
      '<div class="artres" id="artres"></div>' +
      '<div class="artpos" id="artpos" hidden><label for="arty">Picture position</label><div class="mute small">Slide to choose which part of the art shows on the table.</div>' +
      '<div class="artprevs" id="artprevs"><div class="artcol"><i class="artcap">Commander</i><div class="artprev" id="artprev"></div><input type="range" id="arty" min="0" max="100" step="5" aria-label="Move the picture up or down"></div>' +
      '<div class="artcol" id="artcol2" hidden><i class="artcap">Partner</i><div class="artprev" id="artprev2"></div><input type="range" id="arty2" min="0" max="100" step="5" aria-label="Move the partner picture up or down"></div></div></div>' +
      '<div class="artcmd" id="artcmd" hidden><label class="sw"><span><b>This card is my commander</b></span><input type="checkbox" class="switch" id="iscmd" role="switch"></label>' +
      '<div class="mute small">Your commander\'s name shows under your name on the table.</div><div id="partnerrow"></div></div>' +
      '</div><div class="artfoot"><button data-art-clear>Remove background</button><button data-art-close>Done</button></div></div>';
    document.body.appendChild(artBox);
    const q = artBox.querySelector("#artq"), res = artBox.querySelector("#artres");
    q.addEventListener("input", () => {
      clearTimeout(artTimer); artSeq++;
      const v = q.value.trim();
      if (v.length < 2) { res.innerHTML = ""; return; }
      artTimer = setTimeout(() => searchArt(v, res), 250);
    });
    // Keeps the keyboard up while a result is pressed, so nothing moves under the finger before the tap counts.
    res.addEventListener("mousedown", (e) => { if (e.target.closest("button")) e.preventDefault(); });
    res.addEventListener("touchstart", () => {}, { passive: true });   // lets Safari show the pressed colour
    artBox.addEventListener("click", (e) => {
      // Only Done closes it. On iPhone and iPad, the tap on a result first hides the keyboard, the
      // page moves, and the tap can land on the dimmed area beside the list.
      if (e.target.closest("[data-art-close]")) return closeArt();
      const tb = e.target.closest("[data-ptab]");
      if (tb) return showPane(tb.dataset.ptab);
      const pl = e.target.closest("button[data-plook]");
      if (pl) return plookSend(pl.dataset.plook, pl.dataset.v);
      const tn = e.target.closest("[data-turn]");
      if (tn) { lookSet("turn", +tn.dataset.turn * 90); return send({ a: "art", k: "turn", d: +tn.dataset.turn }); }
      if (e.target.closest("[data-partner]")) {
        clearTimeout(artTimer); artSeq++; partnerMode = true; res.innerHTML = '<p class="artname">Search your partner commander <button class="addpartner" data-partner-cancel>Cancel</button></p>';
        q.value = ""; q.placeholder = "Search your partner's name"; q.focus(); return;
      }
      if (e.target.closest("[data-partner-clear]")) { sendPartner(""); return; }
      if (e.target.closest("[data-partner-cancel]")) { endPartner(); res.innerHTML = ""; return; }
      const b = e.target.closest("[data-art-pick], [data-art-clear]"); if (!b) return;
      const n = b.dataset.artPick || "";
      if (partnerMode && n) {
        // a partner is just a card name; its art shows on the commander damage tiles
        endPartner(); q.blur(); res.innerHTML = "";
        sendPartner(window.Scry && Scry.artName ? Scry.artName(n) : n); return;
      }
      // Picking a card keeps the box open on that card's other arts; Remove and Done close it.
      if (n) { q.blur(); showArts(n, res); } else closeArt();
      const me = P(mySeat()); if (!me) return;
      if ((me.art || "") === n && !waits.art) { setNote(n ? "That's already your background." : "You have no background now.", 3000); return patchTop(); }
      expect("art", n, n ? "background" : "plain background");
      yLocal = null; clearTimeout(ySend);
      send({ a: "art", n });
      posSync(me);
    });
    q.addEventListener("keydown", (e) => { if (e.key === "Escape") closeArt(); });
    const ys = artBox.querySelector("#arty");
    ys.addEventListener("input", () => {
      yLocal = { v: +ys.value, seat: mySeat(), until: Date.now() + 5000 };
      posPreview(); const bg = $(".me .bg"); if (bg) bg.style.backgroundPosition = yLocal.v + "% " + yLocal.v + "%";
      clearTimeout(ySend); ySend = setTimeout(() => send({ a: "art", k: "y", d: yLocal.v - 50 }), 250);
    });
    const ys2 = artBox.querySelector("#arty2");
    ys2.addEventListener("input", () => {
      yLocal2 = { v: +ys2.value, seat: mySeat(), until: Date.now() + 5000 };
      posPreview(); const bg2 = $(".me .bg2"); if (bg2) bg2.style.backgroundPosition = yLocal2.v + "% " + yLocal2.v + "%";
      clearTimeout(ySend2); ySend2 = setTimeout(() => send({ a: "art", k: "y2", d: yLocal2.v - 50 }), 250);
    });
    artBox.querySelector("#iscmd").addEventListener("change", (e) => {
      const me = P(mySeat()); if (!me) return;
      const on = e.target.checked;
      if (!on && partnerMode) { endPartner(); artBox.querySelector("#artres").innerHTML = ""; }
      expect("isCmd", on ? true : "", on ? "commander" : "commander setting");
      send({ a: "art", k: "c", d: on ? 1 : 0 });
    });
    artBox.querySelector("#phue").addEventListener("input", (e) => {
      lookSet("hue", +e.target.value); huePreview();
      clearTimeout(hueSend); hueSend = setTimeout(() => send({ a: "art", k: "hue", d: +e.target.value - 50 }), 250);
    });
    // Border color: match the panel, or pick one; turn glow: how bright your turn ring shines.
    const later = (k, f) => { clearTimeout(sendLater[k]); sendLater[k] = setTimeout(f, 250); };
    artBox.querySelector("#pbcm").addEventListener("change", (e) => {
      const v = e.target.checked ? "" : +artBox.querySelector("#pbc").value;
      lookSet("bc", v); huePreview();
      send(v === "" ? { a: "art", k: "bc0", d: 0 } : { a: "art", k: "bc", d: v - 50 });
    });
    artBox.querySelector("#pbc").addEventListener("input", (e) => {
      const v = +e.target.value; lookSet("bc", v); huePreview();
      later("bc", () => send({ a: "art", k: "bc", d: v - 50 }));
    });
    artBox.querySelector("#pgb").addEventListener("input", (e) => {
      const v = +e.target.value; lookSet("gb", v); huePreview();
      later("gb", () => send({ a: "art", k: "gb", d: v - 50 }));
    });
    artBox.querySelector("#plz").addEventListener("input", (e) => {
      const v = +e.target.value; lookSet("lz", v);
      later("lz", () => send({ a: "art", k: "lz", d: v / 5 }));
    });
    artBox.querySelectorAll("[data-pl2]").forEach((el) => el.addEventListener("change", () => { const k = el.dataset.pl2; plookSend(k, PLOOK[k][el.checked ? 1 : 0][0]); }));
    artBox.querySelectorAll("select[data-plook]").forEach((el) => el.addEventListener("change", () => plookSend(el.dataset.plook, el.value)));
    artBox.querySelector("#ptilt").addEventListener("change", (e) => { lookSet("toff", !e.target.checked); send({ a: "art", k: "tilt", d: e.target.checked ? 1 : 0 }); });
    const pn = artBox.querySelector("#pname");
    pn.addEventListener("change", () => {
      const me = P(mySeat()); if (!me) return;
      const v = cut(pn.value.trim(), 40);
      if (!v || v === me.name) { pn.value = me.name; return; }
      expect("name", v, "name"); send({ a: "name", s: v });
    });
    pn.addEventListener("keydown", (e) => { if (e.key === "Enter") pn.blur(); });
    posSync(P(mySeat()));
    q.focus();
  }
  function showPane(k) {
    if (!artBox) return;
    artBox.querySelectorAll("[data-ptab]").forEach((b) => { const on = b.dataset.ptab === k; b.classList.toggle("on", on); b.setAttribute("aria-selected", on); });
    artBox.querySelectorAll("[data-pane]").forEach((el) => { el.hidden = el.dataset.pane !== k; });
    if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
    if (k === "look") lookSync(P(mySeat()));
  }
  // ---------- look & seat: name, color, and which way the panel faces on the table ----------
  const TURNS = [["As seated", "⬆"], ["Turn right", "➡"], ["Upside down", "⬇"], ["Turn left", "⬅"]];
  function lookHTML() {
    return '<label for="pname">Name</label><input id="pname" maxlength="40" autocomplete="off" enterkeyhint="done">' +
      '<label for="phue" class="lk">Color</label><div class="hueprev" id="hueprev"><span></span></div>' +
      '<input type="range" id="phue" class="hue" min="0" max="100" step="1" aria-label="Your panel color">' +
      '<label class="lk">Border color</label><label class="sw" id="bcrow"><span><b>Match my panel color</b></span><input type="checkbox" class="switch" id="pbcm" role="switch"></label>' +
      '<input type="range" id="pbc" class="hue" min="0" max="100" step="1" aria-label="Your border color">' +
      '<label for="pgb" class="lk">Turn glow brightness</label><input type="range" id="pgb" class="hue lvl" min="0" max="100" step="1" aria-label="Turn glow brightness">' +
      '<div class="lvlends mute small"><span>Dim</span><span>Bright</span></div>' +
      '<label class="sw" for="pgl"><span><b>Turn glow color</b></span>' + pick("gl") + "</label>" +
      '<label class="lk">Life number</label>' +
      '<input type="range" id="plz" class="hue lvl" min="40" max="170" step="5" aria-label="Life number size"><div class="lvlends mute small"><span>Small</span><span>Big</span></div>' +
      two("lp", "Where it sits") + two("tz", "Tap to change life") +
      '<label class="sw" for="plc"><span><b>Life number color</b></span>' + pick("lc") + "</label>" +
      '<div id="seatctl"><label class="lk">Panel direction</label><div class="mute small">Turn your panel on the table until its numbers face you.</div>' +
      '<div class="seg" role="radiogroup">' + TURNS.map(([l, i], n) => '<button role="radio" data-turn="' + n + '"><b>' + i + "</b>" + l + "</button>").join("") + "</div>" +
      '<label class="sw" id="tiltrow"><span><b>Tilt my panel</b><span class="mute small">Leans your panel toward your seat.</span></span><input type="checkbox" class="switch" id="ptilt" role="switch"></label></div>' +
      '<p class="mute small" id="tvnote" hidden>The table is showing the TV view, so panels don\'t turn or tilt right now.</p>';
  }
  // Each player's own life number and turn glow: the index into each list is what the table gets.
  const PLOOK = {
    lp: [["middle", "Middle"], ["top", "Under name"]], tz: [["tb", "Top & bottom"], ["lr", "Left & right"]],
    lc: [["player", "Panel color"], ["white", "White"], ["gold", "Gold"]],
    gl: [["ember", "Ember"], ["player", "Panel color"], ["red", "Red"], ["blue", "Blue"], ["yellow", "Yellow"], ["green", "Green"], ["white", "White"], ["off", "Off"]],
  };
  // A setting with two choices: a switch with both choices named, the chosen one lit.
  // an either-or setting: a row like every other switch, its name on the left and the switch at the right edge,
  // with both choices named under the name and the chosen one lit
  const two = (k, label) => '<label class="sw two"><span><b>' + label + '</b><span class="small"><i>' + PLOOK[k][0][1] + '</i> · <i>' + PLOOK[k][1][1] + '</i></span></span><input type="checkbox" class="switch" data-pl2="' + k + '" role="switch" aria-label="' + label + ": " + PLOOK[k][1][1] + '"></label>';
  const pick = (k) => '<select id="p' + k + '" class="psel" data-plook="' + k + '">' + PLOOK[k].map(([v, l]) => '<option value="' + v + '">' + l + "</option>").join("") + "</select>";
  function plookSend(k, v) { const i = PLOOK[k].findIndex((x) => x[0] === v); if (i < 0) return; lookSet(k, v); send({ a: "art", k, d: i }); }
  // A change on this phone counts for a few seconds, until the table has it.
  let lookLocal = {}, hueSend = 0; const sendLater = {};
  function lookSet(k, v) { lookLocal[k] = { v, seat: mySeat(), until: Date.now() + 5000 }; lookSync(P(mySeat())); }
  function lookVal(me, k, real) {
    const l = lookLocal[k];
    if (l && (l.seat !== mySeat() || Date.now() > l.until || l.v === real)) delete lookLocal[k];
    return lookLocal[k] ? lookLocal[k].v : real;
  }
  // The color's place on the slider, read back from its hex.
  function hexHue(c) {
    const m = /^#([0-9a-f]{6})$/i.exec(c || ""); if (!m) return 0;
    const [r, g, b] = [0, 2, 4].map((i) => parseInt(m[1].slice(i, i + 2), 16) / 255), mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn;
    if (!d) return 0;
    const h = mx === r ? ((g - b) / d) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
    return Math.round((((h * 60) + 360) % 360) / 3.6);
  }
  function huePreview() {
    const el = artBox && artBox.querySelector("#hueprev"), hs = artBox && artBox.querySelector("#phue"); if (!el || !hs) return;
    el.style.setProperty("--pc", "hsl(" + Math.round(+hs.value * 3.6) + " 58% 55%)");
    const m = artBox.querySelector("#pbcm"), bc = artBox.querySelector("#pbc"), gb = artBox.querySelector("#pgb");
    if (m && bc) el.style.setProperty("--bc", m.checked ? "transparent" : "hsl(" + Math.round(+bc.value * 3.6) + " 58% 55%)");
    if (gb) el.style.setProperty("--gk", (0.3 + 1.4 * +gb.value / 100).toFixed(2));
    el.firstChild.textContent = (artBox.querySelector("#pname").value || "").trim() || "Your panel";
  }
  function lookSync(me) {
    const box = artBox && artBox.querySelector('[data-pane="look"]'); if (!box || !me) return;
    const look = (st() || {}).look || {};
    const pn = box.querySelector("#pname"), name = waits.name ? waits.name.v : me.name;
    if (document.activeElement !== pn && pn.value !== name) pn.value = name;
    const hs = box.querySelector("#phue"), hue = lookVal(me, "hue", hexHue(me.color));
    if (document.activeElement !== hs && !lookLocal.hue) hs.value = hue;
    const bcv = lookVal(me, "bc", me.bc ? hexHue(me.bc) : ""), bm = box.querySelector("#pbcm"), bs = box.querySelector("#pbc");
    bm.checked = bcv === ""; bs.hidden = bcv === "";
    if (document.activeElement !== bs && !lookLocal.bc) bs.value = bcv === "" ? hue : bcv;
    const gbv = lookVal(me, "gb", me.gb == null ? 50 : me.gb), gs = box.querySelector("#pgb");
    if (document.activeElement !== gs && !lookLocal.gb) gs.value = gbv;
    const lzv = lookVal(me, "lz", me.lz || 100), lzs = box.querySelector("#plz");
    if (document.activeElement !== lzs && !lookLocal.lz) lzs.value = lzv;
    ["lp", "tz"].forEach((k) => {
      const v = lookVal(me, k, me[k] || PLOOK[k][0][0]), cb = box.querySelector('[data-pl2="' + k + '"]'), b = v === PLOOK[k][1][0];
      cb.checked = b; const ii = cb.parentNode.querySelectorAll("i"); ii[0].classList.toggle("on", !b); ii[1].classList.toggle("on", b);
    });
    ["lc", "gl"].forEach((k) => {
      const v = lookVal(me, k, me[k] || PLOOK[k][0][0]);
      box.querySelectorAll('button[data-plook="' + k + '"]').forEach((b) => { const on = b.dataset.v === v; b.classList.toggle("on", on); b.setAttribute("aria-checked", on); });
      const sl = box.querySelector('select[data-plook="' + k + '"]'); if (sl && document.activeElement !== sl) sl.value = v;
    });
    huePreview();
    box.querySelector("#seatctl").hidden = !!look.tv;
    box.querySelector("#tvnote").hidden = !look.tv;
    const turn = lookVal(me, "turn", me.turn || 0);
    box.querySelectorAll("[data-turn]").forEach((b) => { const on = +b.dataset.turn * 90 === turn; b.classList.toggle("on", on); b.setAttribute("aria-checked", on); });
    box.querySelector("#tiltrow").hidden = !look.tilt;
    const off = lookVal(me, "toff", !!me.toff), cb = box.querySelector("#ptilt"); if (cb.checked !== !off) cb.checked = !off;
  }
  function endPartner() {
    partnerMode = false;
    const q = artBox && artBox.querySelector("#artq"); if (q) { q.value = ""; q.placeholder = "Search any card name"; }
  }
  function sendPartner(n) {
    const me = P(mySeat()); if (!me) return;
    if (n && cmdName(n) === cmdName(waits.art ? waits.art.v : me.art)) { setNote("That card is already your main commander. Search the other one.", 4000); patchTop(); return; }
    if ((me.art2 || "") === n && !waits.art2) return;
    expect("art2", n, n ? "partner commander" : "commander list");
    send({ a: "art", k: "p", n });
    cmdSync(me);
  }
  // The "this is my commander" switch and the partner line, under the picture position.
  function cmdSync(me) {
    const box = artBox && artBox.querySelector("#artcmd"); if (!box) return;
    const art = waits.art ? waits.art.v : me && me.art || "";
    box.hidden = !art;
    if (!art) return;
    const on = waits.isCmd ? !!waits.isCmd.v : !!(me && me.isCmd);
    const cb = box.querySelector("#iscmd"); if (cb.checked !== on) cb.checked = on;
    const p2 = waits.art2 ? waits.art2.v : me && me.art2 || "";
    const row = box.querySelector("#partnerrow");
    const html = p2 ? '<div class="partner"><span>Partner: <b>' + esc(p2) + '</b></span><button data-partner-clear>Remove</button></div>' : (on ? '<button class="addpartner" data-partner>+ Add a partner commander</button>' : "");
    if (row.innerHTML !== html) row.innerHTML = html;
  }
  // Which part of the art shows: 0 is the top, 100 the bottom. The slider's value counts until the table has it.
  let yLocal = null, ySend = 0;
  function yOf(me) {
    // after a few seconds the table's value counts again, so a change that never arrived doesn't stick
    if (yLocal && (yLocal.seat !== mySeat() || Date.now() > yLocal.until || (me && me.artY === yLocal.v))) yLocal = null;
    if (yLocal) return yLocal.v;
    return me && me.artY != null ? me.artY : 30;
  }
  const posCss = (me) => { const y = yOf(me); return yLocal || (me && me.artY != null) ? y + "% " + y + "%" : "center 30%"; };
  // the partner's picture has its own position, the same way
  let yLocal2 = null, ySend2 = 0;
  function yOf2(me) {
    if (yLocal2 && (yLocal2.seat !== mySeat() || Date.now() > yLocal2.until || (me && me.artY2 === yLocal2.v))) yLocal2 = null;
    if (yLocal2) return yLocal2.v;
    return me && me.artY2 != null ? me.artY2 : 30;
  }
  const posCss2 = (me) => { const y = yOf2(me); return yLocal2 || (me && me.artY2 != null) ? y + "% " + y + "%" : "center 30%"; };
  const loadPrev = (prev, art) => {
    if (prev.dataset.art === art) return;
    prev.dataset.art = art; prev.style.backgroundImage = "";
    if (art && window.Scry) Scry.art(art, (img) => { if (img && prev.dataset.art === art) prev.style.backgroundImage = 'url("' + img.art + '")'; });
  };
  function posSync(me) {
    cmdSync(me); lookSync(me);
    const box = artBox && artBox.querySelector("#artpos"); if (!box) return;
    const art = waits.art ? waits.art.v : me && me.art || "";
    box.hidden = !art;
    if (!art) return;
    const ys = artBox.querySelector("#arty");
    if (document.activeElement !== ys && !yLocal) ys.value = yOf(me);
    loadPrev(artBox.querySelector("#artprev"), art);
    // with a partner, two pictures side by side, each with its own slider, like the two halves on the table
    const a2 = myArt2(me || {}), col2 = artBox.querySelector("#artcol2");
    col2.hidden = !a2; artBox.querySelector("#artprevs").classList.toggle("two", !!a2);
    if (a2) {
      const ys2 = artBox.querySelector("#arty2");
      if (document.activeElement !== ys2 && !yLocal2) ys2.value = yOf2(me);
      loadPrev(artBox.querySelector("#artprev2"), a2);
    }
    posPreview();
  }
  function posPreview() {
    const prev = artBox && artBox.querySelector("#artprev"), ys = artBox && artBox.querySelector("#arty");
    if (prev && ys) prev.style.backgroundPosition = ys.value + "% " + ys.value + "%";
    const prev2 = artBox && artBox.querySelector("#artprev2"), ys2 = artBox && artBox.querySelector("#arty2");
    if (prev2 && ys2) prev2.style.backgroundPosition = ys2.value + "% " + ys2.value + "%";
  }
  // The other arts of the picked card, as pictures to tap.
  const artCache = new Map();
  async function showArts(v, res) {
    clearTimeout(artTimer);   // a search still waiting from the last keystroke would replace the arts
    const seq = ++artSeq, name = Scry.artName(v);
    if (!Scry.state.enabled) return closeArt();
    const head = '<p class="artname">Pick an art for <b>' + esc(name) + "</b></p>";
    const draw = (list) => Scry.artIn(list, v, (cur) => {
      if (seq !== artSeq || !artBox) return;
      res.innerHTML = head + (list.length > 1 ? '<div class="artgrid">' + list.slice(0, 60).map((a) => '<button class="alt' + (a.v === cur ? " on" : "") + '" data-art-pick="' + esc(a.v) + '" style="background-image:url(&quot;' + esc(a.art) + '&quot;)"><i>' + esc(a.label) + "</i></button>").join("") + "</div>"
        : '<p class="mute small">This card has only one art.</p>');
    });
    if (artCache.has(name)) return draw(artCache.get(name));
    res.innerHTML = head + '<p class="mute small">Finding other arts…</p>';
    try { const list = await Scry.arts(name); artCache.set(name, list); draw(list); }
    catch (e) { if (seq === artSeq && artBox) res.innerHTML = head + '<p class="err small">Couldn\'t load other arts. Your pick still counts.</p>'; }
  }
  async function searchArt(v, res) {
    const seq = ++artSeq;
    if (window.Scry && Scry.state && !Scry.state.enabled) { res.innerHTML = '<p class="mute small">Card images are turned off on this phone, so the card search is off too.</p>'; return; }
    try {
      const r = await fetch("https://api.scryfall.com/cards/autocomplete?q=" + encodeURIComponent(v), { headers: { Accept: "application/json" } });
      if (!r.ok) throw new Error("HTTP " + r.status);
      const j = await r.json();
      if (seq !== artSeq || !artBox) return;
      const names = (j.data || []).slice(0, 10);
      res.innerHTML = names.length ? names.map((n) => '<button data-art-pick="' + esc(n) + '">' + esc(n) + "</button>").join("") : '<p class="mute small">No cards match that.</p>';
    } catch (e) {
      if (seq === artSeq && artBox) res.innerHTML = '<p class="err small">Couldn\'t reach the card search. Check your connection and try again.</p>';
    }
  }

  // The out-of-the-game look, and the death animation when it starts. A redraw mid-animation carries on where it was.
  let koSeen = null, dyingUntil = 0, dyingTimer = 0;
  function koFx(me) {
    const box = $(".me"); if (!box) return;
    const seat = mySeat(), now = Date.now();
    if (me.ko && koSeen && koSeen.seat === seat && !koSeen.ko) dyingUntil = now + 1800;
    koSeen = { seat, ko: !!me.ko };
    box.classList.toggle("ko", !!me.ko);
    const left = me.ko ? dyingUntil - now : 0;
    box.classList.toggle("dying", left > 0);
    if (left > 0) {
      box.style.setProperty("--dd", -(1800 - left) + "ms");
      clearTimeout(dyingTimer); dyingTimer = setTimeout(() => { const b = $(".me"); if (b) b.classList.remove("dying"); }, left);
    }
  }
  // Threat vote: tap who you think is the biggest threat, yourself included; tap them again to take your vote back.
  function threatRow(me) {
    if (me.ko) return "";
    const t = st().threat || {}, mine = t[me.id], opps = players().filter((q) => !q.ko);
    if (opps.length < 2) return "";
    return "<h2>Biggest threat?</h2><div class=\"threat\">" + opps.map((q) => '<button class="thb' + (mine === q.id ? " on" : "") + '" data-threat="' + q.id + '" style="--pc:' + q.color + '">🎯 ' + (q.id === me.id ? "Me" : esc(q.name)) + "</button>").join("") + "</div>";
  }
  // ---------- whispers ----------
  // A short note to one other player that shows only on their phone. The table passes it along.
  const WSEEN = "phone-whisper-seen-v1";   // { code, i }: the newest whisper this phone has alerted on
  const WREAD = "phone-whisper-read-v1";   // { code, base, m: { folder: newest whisper read } }: what the badges count from
  const WPAGE = 25;   // whispers per page in a folder
  let wBox = null, wTo = new Set(), wFresh = new Set(), wFreshTimer = 0;
  const wOpen = new Set(), wPage = {};   // which folders are open, and which page each one shows
  const myWhispers = (me) => (st().whispers || []).filter((w) => w && (w.to === me.id || w.f === me.id));
  // The players a whisper is with, as seen from this phone: the one other player, or for a group whisper everyone
  // else in it. Whispers with the same players share a folder.
  const wWith = (w, me) => {
    if (Array.isArray(w.all) && w.all.length > 1) return [...new Set(w.all.concat(w.f))].filter((id) => id !== me.id).sort((a, b) => a - b);
    return [w.to === me.id ? w.f : w.to];
  };
  function wFolders(me) {
    const seenG = new Set(), map = new Map();
    const get = (ids) => { const key = ids.join(","); if (!map.has(key)) map.set(key, { key, ids, list: [], deals: [] }); return map.get(key); };
    for (const w of myWhispers(me)) {
      if (w.f === me.id && w.g) { if (seenG.has(w.g)) continue; seenG.add(w.g); }   // a group whisper you sent shows once
      get(wWith(w, me)).list.push(w);
    }
    for (const x of myDeals(me)) get([x.a === me.id ? x.b : x.a]).deals.push(x);   // deals share the one-to-one folder
    return [...map.values()].map((f) => {
      f.list.sort((a, b) => b.i - a.i); f.deals.sort((a, b) => b.u - a.u);
      f.top = Math.max(f.list.length ? f.list[0].t || 0 : 0, f.deals.length ? f.deals[0].u : 0);
      return f;
    }).sort((a, b) => b.top - a.top);
  }
  function wRead() {
    const code = phone && phone.code, r = store.get(WREAD, null);
    if (r && r.code === code) return r;
    const top = (st().whispers || []).reduce((m, w) => Math.max(m, (w && w.i) || 0), 0);   // a new game or first look: old whispers count as read
    const fresh = { code, base: top, m: {} }; store.set(WREAD, fresh); return fresh;
  }
  // new whispers to you, and each deal waiting on your answer
  const unread = (f, me, r) => f.list.filter((w) => w.to === me.id && w.i > Math.max(r.base, r.m[f.key] || 0)).length + f.deals.filter((x) => dealWaitsOnMe(x, me)).length;
  function markRead(key) {
    const me = P(mySeat()); if (!me) return;
    const f = wFolders(me).find((x) => x.key === key); if (!f) return;
    const r = wRead(); if (f.list.length) { r.m[key] = Math.max(r.m[key] || 0, f.list[0].i); store.set(WREAD, r); }
    paintBadges(me);
  }
  const badge = (n, cls) => '<span class="wbadge' + (cls ? " " + cls : "") + '"' + (n ? "" : " hidden") + ">" + (n > 99 ? "99+" : n) + "</span>";
  // Updates the counts in place, so opening a folder doesn't redraw the page.
  function paintBadges(me) {
    const r = wRead(); let total = 0;
    for (const f of wFolders(me)) {
      const n = unread(f, me, r); total += n;
      const el = document.querySelector('[data-wf="' + f.key + '"] .wbadge'); if (el) { el.textContent = n > 99 ? "99+" : n; el.hidden = !n; }
    }
    const t = document.querySelector("#wtotal"); if (t) { t.textContent = total > 99 ? "99+" : total; t.hidden = !total; }
  }
  function whisperRow(me) {
    const nm = (id) => esc((P(id) || {}).name || "a player");
    const folders = wFolders(me), r = wRead();
    const total = folders.reduce((s, f) => s + unread(f, me, r), 0);
    const waiting = folders.filter((f) => f.deals.some((x) => dealWaitsOnMe(x, me)));
    return '<h2 class="wh">Whispers ' + badge(total, "tot").replace("<span", '<span id="wtotal"') + "</h2>" +
      waiting.map((f) => '<button class="dcue" data-dopen="' + f.key + '">🤝 ' + nm(f.ids[0]) + "'s deal is waiting on your answer</button>").join("") +
      '<button class="wsend" data-a="whisper">🤫 Send a whisper or make a deal</button>' +
      (folders.length ? '<div class="wlist">' + folders.map((f) => {
        const pages = Math.ceil(f.list.length / WPAGE), pg = Math.min(wPage[f.key] || 0, pages - 1);
        const shown = f.list.slice(pg * WPAGE, (pg + 1) * WPAGE), group = f.ids.length > 1;
        const name = (group ? "👥 " : "") + f.ids.map(nm).join(" & ");
        return '<details class="wfold" data-wf="' + f.key + '"' + (wOpen.has(f.key) ? " open" : "") + ' style="--pc:' + (group ? "#a98bff" : (P(f.ids[0]) || {}).color || "#888") + '">' +
          '<summary><span class="wname">' + name + "</span>" + (f.deals.some((x) => x.st === "open") ? '<span class="wdeal' + (f.deals.some((x) => dealWaitsOnMe(x, me)) ? " wait" : "") + '" aria-label="A deal is open">🤝</span>' : "") +
          (f.list.length ? '<span class="wcount">' + f.list.length + "</span>" : "") + badge(unread(f, me, r)) + "</summary>" +
          '<div class="wbody">' + (group ? "" : dealsHTML(f, me)) + shown.map((w) => w.to === me.id
            ? '<div class="wmsg in' + (wFresh.has(w.i) ? " new" : "") + '" data-wi="' + w.i + '" style="--pc:' + ((P(w.f) || {}).color || "#888") + '"><b>' + (group ? "From " + nm(w.f) : "From them") + "</b>" + esc(w.n) + "</div>"
            : '<div class="wmsg out"><b>' + (group ? "You, to everyone here" : "You") + "</b>" + esc(w.n) + "</div>").join("") +
          (pages > 1 ? '<div class="wpager"><button data-wpg="' + f.key + ':-1"' + (pg ? "" : " disabled") + '>‹ Newer</button><span>Page ' + (pg + 1) + " of " + pages + '</span><button data-wpg="' + f.key + ':1"' + (pg < pages - 1 ? "" : " disabled") + ">Older ›</button></div>" : "") +
          "</div></details>";
      }).join("") + "</div>"
      : '<p class="mute small">Only the players you pick see your whisper.</p>');
  }
  // ---------- deals ----------
  // An offer to one other player, who can accept, reject or counter. Deal steps make no sound or buzz on
  // either phone. Each side can tick "keep it secret": the tick stays on this phone and the table, never on the
  // other phone, so the other side can't tell. If both tick it nothing shows; if not, the table shows 🤝 with no names.
  const DSEC = "phone-deal-secret-v1";   // { code, m: { "id:t": true } }: this phone's "keep it secret" ticks
  const DISC = "Secret only if you both tick this. If not, the table plays a shush and shows 🤝, with no names.";
  const myDeals = (me) => ((st() || {}).deals || []).filter((x) => x && (x.a === me.id || x.b === me.id));
  const dealWaitsOnMe = (x, me) => x.st === "open" && x.by !== me.id;
  const dKey = (x) => x.i + ":" + x.t;
  const dVer = (x) => x.i + ":" + x.r;
  function dSec() { const code = phone && phone.code, r = store.get(DSEC, null); return r && r.code === code ? r : { code, m: {} }; }
  const secretOf = (x) => !!dSec().m[dKey(x)];
  function setSecret(x, v) { const r = dSec(); if (v) r.m[dKey(x)] = true; else delete r.m[dKey(x)]; store.set(DSEC, r); }
  let dPend = null;   // an offer just sent, whose tick waits until the table lists it: { to, v, after }
  const dSeen = new Set(), dFresh = new Set(); let dInit = false, dFreshTimer = 0;
  const secretBox = (id, on) => '<label class="dsec"><input type="checkbox" data-dsec="' + id + '"' + (on ? " checked" : "") + '><span><b>Keep it secret</b><small>' + DISC + "</small></span></label>";
  function dealCard(x, me) {
    const mine = x.by === me.id;
    if (x.st !== "open") {
      const lbl = x.st === "done" ? "🤝 Deal made" : x.st === "no" ? (mine ? "They rejected your offer" : "You rejected it")
        : x.st === "off" ? (mine ? "You took your offer back" : "They took their offer back") : "Replaced by a newer offer";
      return '<div class="deal shut ' + x.st + '"><b>' + lbl + (x.st === "done" && secretOf(x) ? " · you kept it secret" : "") + "</b>" + esc(x.n) + "</div>";
    }
    const k = dVer(x), head = "🤝 " + (mine ? "Your " : "Their ") + (x.r ? "counter" : "offer");
    return '<div class="deal open ' + (mine ? "mine" : "theirs") + (dFresh.has(k) ? " new" : "") + '" data-dk="' + k + '"><b>' + head + "</b><p>" + esc(x.n) + "</p>" +
      (mine ? '<div class="dwait">Waiting for their answer</div><div class="dbtns"><button data-dno="' + k + '">Take it back</button></div>'
        : '<div class="dbtns"><button class="dyes" data-dyes="' + k + '">Accept</button><button data-dctr="' + k + '">Counter</button><button data-dno="' + k + '">Reject</button></div>') +
      secretBox(k, secretOf(x)) + "</div>";
  }
  function dealsHTML(f, me) {
    const live = f.deals.filter((x) => x.st === "open"), past = f.deals.filter((x) => x.st !== "open" && x.st !== "void").slice(0, 3);
    return live.map((x) => dealCard(x, me)).join("") +
      (live.length ? "" : '<button class="dmake" data-dmake="' + f.ids[0] + '">🤝 Make a deal</button>') +
      past.map((x) => dealCard(x, me)).join("");
  }
  const findDeal = (k) => { const [i, r] = String(k).split(":").map(Number); return ((st() || {}).deals || []).find((x) => x.i === i && (r == null || x.r === r)); };
  // After each redraw: gives a just-sent offer its tick, and quietly highlights an offer that's new to this phone.
  function dealFx(me) {
    const mine = myDeals(me);
    if (dPend) {
      const x = mine.find((y) => y.i > dPend.after && y.a === me.id && y.b === dPend.to);
      if (x) { setSecret(x, dPend.v); dPend = null; if (x.st === "open") { const el = document.querySelector('[data-dsec="' + dVer(x) + '"]'); if (el) el.checked = secretOf(x); } }
    }
    const now = mine.filter((x) => dealWaitsOnMe(x, me)).map(dVer);
    if (!dInit) { dInit = true; now.forEach((k) => dSeen.add(k)); return; }   // the first look: nothing counts as new
    const fresh = now.filter((k) => !dSeen.has(k)); if (!fresh.length) return;
    fresh.forEach((k) => { dSeen.add(k); dFresh.add(k); const el = document.querySelector('[data-dk="' + k + '"]'); if (el) el.classList.add("new"); });
    clearTimeout(dFreshTimer);
    dFreshTimer = setTimeout(() => { dFresh.clear(); document.querySelectorAll(".deal.new").forEach((el) => el.classList.remove("new")); }, 20000);
  }
  function openCounter(x) {
    const me = P(mySeat()); if (!me || !x || x.st !== "open" || x.by === me.id) return;
    closeWhisper();
    wBox = document.createElement("div"); wBox.className = "artpick";
    wBox.innerHTML = '<div class="artcard" role="dialog" aria-label="Counter the deal"><label>🤝 Your counter to ' + esc((P(x.by) || {}).name || "them") + "</label>" +
      '<p class="mute small dwas">They offered: ' + esc(x.n) + "</p>" +
      '<textarea id="wtext" maxlength="150" rows="3"></textarea>' + secretBox("c", secretOf(x)) +
      '<div class="artfoot"><button data-wclose>Cancel</button><button data-dsend>Send counter</button></div></div>';
    document.body.appendChild(wBox);
    const ta = wBox.querySelector("#wtext"); ta.value = x.n;
    wBox.addEventListener("click", (e) => {
      if (e.target.closest("[data-wclose]")) return closeWhisper();
      if (!e.target.closest("[data-dsend]")) return;
      const n = cut(ta.value.trim(), 150); if (!n) { ta.focus(); return; }
      const sec = wBox.querySelector('[data-dsec="c"]').checked;
      setSecret(x, sec);
      send({ a: "counter", k: "dcounter", s: dVer(x), n, d: sec ? 1 : -1 }, true);
      closeWhisper();
    });
    ta.focus();
  }
  // ---------- reactions ----------
  // A boo or a fart for a move you don't like. It plays on the table, not on the phones.
  let reactUntil = 0;
  // ---------- dice: the table rolls, so everyone sees the same result ----------
  let rollUntil = 0;
  const DICE = [[2, "Coin flip"], [4, "d4"], [6, "d6"], [8, "d8"], [10, "d10"], [12, "d12"], [20, "d20"]];
  function rollText() {
    const r = (st() || {}).roll; if (!r) return "Rolls show on the table and on every phone.";
    const who = (P(r.by) || {}).name || "Someone";
    if (!r.sides) return esc(who) + " used the Randomizer: <b>" + esc((P(r.v) || {}).name || "?") + "</b>";
    return esc(who) + (r.sides === 2 ? " flipped a coin: <b>" + (r.v === 1 ? "Heads" : "Tails") : " rolled a d" + r.sides + ": <b>" + r.v) + "</b>";
  }
  const diceRow = () => { const off = Date.now() < rollUntil ? " disabled" : "";
    return '<h2>Dice</h2><div class="dice">' + DICE.map(([n, l]) => '<button data-roll="' + n + '"' + off + ">" + l + "</button>").join("") + '<button class="rnd" data-roll="p"' + off + '>🎯 Randomizer</button></div><p class="rollres" id="rollres">' + rollText() + "</p>"; };
  // ---------- game log, newest first ----------
  let logOpen = false;
  function logText() {
    const L = (st() || {}).log || [], name = (id) => esc((P(id) || {}).name || "?");
    if (!L.length) return '<p class="mute small">Nothing has happened yet.</p>';
    const label = (e) => e.kind === "life" ? "life " + (e.d > 0 ? "+" : "") + e.d + " → " + e.v
      : e.kind === "cmd" ? "commander damage from " + name(e.from) + " " + (e.d > 0 ? "+" : "") + e.d + " → " + e.v
      : e.kind === "counter" ? esc((COUNTERS.find((d) => d.k === e.k) || { label: e.k }).label) + (e.d ? " " + (e.d > 0 ? "+" : "") + e.d + " → " + e.v : e.v ? " gained" : " lost")
      : e.kind === "ko" ? (e.v ? "knocked out ☠" : "back in") : "";
    let out = "", key = "";
    for (const e of L.slice().reverse()) {
      const k = e.turn + ":" + e.active;
      if (k !== key) { key = k; out += '<div class="lgt">Turn ' + (e.turn || 1) + (e.active >= 0 ? " · " + name(e.active) : "") + "</div>"; }
      if (e.kind !== "turn") out += '<div class="lge"><b style="color:' + esc((P(e.pid) || {}).color || "inherit") + '">' + name(e.pid) + "</b> " + label(e) + "</div>";
    }
    return out;
  }
  const logRow = () => '<details class="glog" id="glog"' + (logOpen ? " open" : "") + '><summary>Game log</summary><div id="logbody">' + logText() + "</div></details>";
  // ---------- admin: only the phone the table marked as admin ----------
  const isAdmin = () => !!(phone && st() && st().admin && st().admin === phone.uid);
  function adminText() {
    const s = st() || {}, ideas = (s.ideas || []).slice().reverse();
    return '<label class="sw"><span><b>New phones can join</b><span class="mute small">Switch off once everyone is in.</span></span><input type="checkbox" class="switch" id="admjoin" role="switch"' + (s.join ? " checked" : "") + "></label>" +
      '<div class="admh">Suggestion box · ' + ideas.length + "</div>" +
      (ideas.length ? ideas.map((x) => '<div class="idea"><div><b>' + esc(x.who || "A player") + "</b> " + esc(x.text) + '</div><button data-idel="' + esc(String(x.t)) + '" aria-label="Delete this suggestion">✕</button></div>').join("") +
        '<div class="admbtns"><button data-icopy>Copy all</button><button data-iclr>Clear all</button></div>' : '<p class="mute small">No suggestions yet.</p>');
  }
  const adminRow = () => isAdmin() ? '<h2>★ Admin</h2><div class="admin" id="admin">' + adminText() + "</div>" : "";
  const reactRow = () => { const off = Date.now() < reactUntil ? " disabled" : ""; return '<h2>React</h2><div class="reacts"><button class="rbtn" data-react="boo"' + off + '>👎 Boo</button><button class="rbtn" data-react="fart"' + off + ">💨 Fart</button></div><p class=\"mute small\">Plays on the table.</p>"; };
  // Called after each redraw: a whisper that's new to this phone gets the turn sound or a buzz, and a highlight.
  function whisperFx(me) {
    const code = phone && phone.code; if (!code) return;
    const got = myWhispers(me).filter((w) => w.to === me.id), top = got.reduce((m, w) => Math.max(m, w.i || 0), 0);
    const seen = store.get(WSEEN, null);
    if (!seen || seen.code !== code || top < seen.i) { store.set(WSEEN, { code, i: top }); return; }   // a new game or first look: no alert for old ones
    const fresh = got.filter((w) => w.i > seen.i);
    if (!fresh.length) return;
    store.set(WSEEN, { code, i: top });
    fresh.forEach((w) => wFresh.add(w.i));
    if (alertOpts.sound) chime();
    if (alertOpts.buzz && canBuzz) { try { navigator.vibrate([60, 60, 60]); } catch (e) { /* not allowed */ } }
    haptic();
    clearTimeout(wFreshTimer);
    wFreshTimer = setTimeout(() => { wFresh.clear(); document.querySelectorAll(".wmsg.new").forEach((el) => el.classList.remove("new")); }, 20000);
    fresh.forEach((w) => { const el = document.querySelector('.wmsg[data-wi="' + w.i + '"]'); if (el) el.classList.add("new"); });
  }
  function closeWhisper() { if (wBox) wBox.remove(); wBox = null; wTo = new Set(); }
  function openWhisper(o) {
    o = o || {};
    const me = P(mySeat()); if (!me) return;
    closeWhisper();
    const opps = players().filter((q) => q.id !== me.id);
    if (!opps.length) return;
    if (opps.length === 1) wTo = new Set([opps[0].id]);
    if (o.to != null && P(o.to) && o.to !== me.id) wTo = new Set([o.to]);
    wBox = document.createElement("div");
    wBox.className = "artpick";
    wBox.innerHTML = '<div class="artcard" role="dialog" aria-label="Send a whisper"><label>Whisper to' + (opps.length > 1 ? " (pick one or more)" : "") + "</label>" +
      '<div class="threat wpick">' + opps.map((q) => '<button class="thb' + (wTo.has(q.id) ? " on" : "") + '" data-wto="' + q.id + '" aria-pressed="' + wTo.has(q.id) + '" style="--pc:' + q.color + '">' + esc(q.name) + "</button>").join("") +
      (opps.length > 2 ? '<button class="thb wall" data-wall>👥 Everyone</button>' : "") + "</div>" +
      '<label class="sw dmode"><span><b>🤝 Make it a deal</b><span class="mute small">They can accept, reject or counter. No sound or buzz on either phone.</span></span><input type="checkbox" class="switch" id="wdeal" role="switch"' + (o.deal ? " checked" : "") + "></label>" +
      '<textarea id="wtext" maxlength="150" rows="3" placeholder="Only they will see this"></textarea>' +
      '<div class="dnew">' + secretBox("new", false) + "</div>" +
      '<div class="artfoot"><button data-wclose>Cancel</button><button data-wgo>Send</button></div></div>';
    document.body.appendChild(wBox);
    const ta = wBox.querySelector("#wtext"), dsw = wBox.querySelector("#wdeal");
    // a deal goes to one player, so the switch shows only with one picked
    const dealMode = () => {
      const one = wTo.size === 1, on = one && dsw.checked;
      wBox.querySelector(".dmode").hidden = !one;
      wBox.querySelector(".dnew").hidden = !on;
      ta.placeholder = on ? "What's your offer?" : "Only they will see this";
      wBox.querySelector("[data-wgo]").textContent = on ? "Offer deal" : "Send";
      return on;
    };
    dealMode();
    dsw.addEventListener("change", dealMode);
    wBox.addEventListener("click", (e) => {
      if (e.target.closest("[data-wclose]")) return closeWhisper();
      const paint = () => { wBox.querySelectorAll("[data-wto]").forEach((b) => { const on = wTo.has(+b.dataset.wto); b.classList.toggle("on", on); b.setAttribute("aria-pressed", on); }); dealMode(); };
      const pick = e.target.closest("[data-wto]");
      if (pick) { const id = +pick.dataset.wto; if (wTo.has(id)) wTo.delete(id); else wTo.add(id); return paint(); }
      if (e.target.closest("[data-wall]")) { const all = wTo.size === opps.length; wTo = new Set(all ? [] : opps.map((q) => q.id)); return paint(); }
      if (e.target.closest("[data-wgo]")) {
        const n = cut(ta.value.trim(), 150), ids = [...wTo].filter((id) => P(id) && id !== me.id);
        if (!ids.length) { wBox.querySelector("label").textContent = "Pick who gets it"; return; }
        if (!n) { ta.focus(); return; }
        if (dealMode()) {   // no haptic: deal steps stay silent
          const all = (st().deals || []).reduce((m, x) => Math.max(m, x.i || 0), 0);
          dPend = { to: ids[0], v: wBox.querySelector('[data-dsec="new"]').checked, after: all };
          send({ a: "counter", k: "deal", from: ids[0], n, d: dPend.v ? 1 : -1 }, true);
          wOpen.add(String(ids[0]));
          return closeWhisper();
        }
        haptic();
        send(ids.length === 1 ? { a: "counter", k: "whisper", from: ids[0], n } : { a: "counter", k: "whisper", from: ids[0], s: ids.join(","), n });
        closeWhisper();
      }
    });
    if (wTo.size) ta.focus();
  }
  const lostHTML = (me, why) => me.ko
    ? '<div class="lost">☠ You\'re out of the game</div>' + (me.scoop ? '<div class="scoopmsg">I scooped because im a biggity bitch</div>' : "") + '<button class="kob back" data-a="revive">↩ Back in the game</button>'
    : (why.length ? '<button class="lostbtn" data-a="dead">☠ I\'m dead<small>' + esc(why[0][0]) + " · rule " + esc(why[0][1]) + "</small></button>" : "") +
      '<div class="korow"><button class="kob" data-a="die">☠ Dead</button><button class="kob" data-a="scoop">🏳 Scoop</button></div>';
  function hydrateArt() {
    if (!window.Scry) return;
    document.querySelectorAll(".me .bg[data-art], .me .bg2[data-art]").forEach((el) => {
      const v = el.dataset.art; if (!v) return;
      Scry.art(v, (img) => { if (img && el.dataset.art === v) el.style.backgroundImage = 'url("' + img.art + '")'; });
    });
  }

  // Running total of your last few taps, shown next to the life number until the table catches up.
  const pend = { v: 0, t: 0 };
  function bump(d) {
    pend.v += d; clearTimeout(pend.t);
    const el = $("#delta"); if (el) { el.textContent = (pend.v > 0 ? "+" : "") + pend.v; el.className = "delta on" + (pend.v < 0 ? " neg" : ""); }
    pend.t = setTimeout(() => { pend.v = 0; const e = $("#delta"); if (e) e.className = "delta"; }, 1600);
  }
  // A counter or commander damage tap shows on this phone straight away, before the table answers.
  // The phone keeps showing what it asked for until the table reaches it. If the table's number moves
  // outside the range from where it started to what was asked for, someone else changed it too, so the
  // table's number wins. Taps that cancel out (on then off) show for a moment and need no answer.
  // If the table hasn't answered after 20 seconds, the phone goes back to the table's number and says so.
  const ovr = {};   // "ct:poison" or "cmd:2:0" -> { v, base, seat, timer }
  function dropOvr(key) { const o = ovr[key]; if (o) { clearTimeout(o.timer); delete ovr[key]; } }
  function shown(key, real) {
    const o = ovr[key];
    if (!o) return real;
    if (o.seat !== mySeat()) { dropOvr(key); return real; }
    if (o.v === o.base) return o.v;   // net zero: the table's in-between number would only flicker
    if (real === o.v || real < Math.min(o.base, o.v) || real > Math.max(o.base, o.v)) { dropOvr(key); return real; }
    return o.v;
  }
  function want(key, v, real) {
    const old = ovr[key], base = old ? old.base : real;
    if (old) clearTimeout(old.timer);
    const o = ovr[key] = { v, base, seat: mySeat(), timer: 0 };
    const redraw = () => { if (view === "game" && $("#life") && P(mySeat())) { patch(); patchTop(); } };
    if (v === base) { o.timer = setTimeout(() => { if (ovr[key] === o) { delete ovr[key]; redraw(); } }, 1500); return; }
    const check = () => {
      if (ovr[key] !== o) return;
      // offline: the tap is still queued and goes through once the phone reconnects
      if (!online) { o.timer = setTimeout(check, 3000); return; }
      delete ovr[key];
      if (view === "game" && $("#life") && P(mySeat())) setNote("The table hasn't shown that change yet. Check that Play is open on the table.", 9000);
      redraw();
    };
    o.timer = setTimeout(check, 20000);
  }
  const clearOvr = () => Object.keys(ovr).forEach(dropOvr);
  const ctShown = (c, k) => shown("ct:" + k, (COUNTERS.find((d) => d.k === k) || {}).flag ? (c[k] ? 1 : 0) : (c[k] || 0));
  const cmdShown = (me, from, slot) => shown("cmd:" + from + ":" + slot, cmdOf(me, from)[slot]);
  function ctTap(k, d) {
    const me = P(mySeat()), def = COUNTERS.find((x) => x.k === k);
    if (me && def) {
      const c = me.c || {}, real = def.flag ? (c[k] ? 1 : 0) : (c[k] || 0), now = ctShown(c, k);
      want("ct:" + k, def.flag ? (now ? 0 : 1) : Math.max(0, now + d * (def.step || 1)), real);
      if ($("#life")) patch();
    }
    return send({ a: "counter", k, d });
  }
  function cmdTap(from, slot, d) {
    const me = P(mySeat());
    if (me) {
      const now = cmdShown(me, from, slot);
      if (now + d >= 0) { want("cmd:" + from + ":" + slot, now + d, cmdOf(me, from)[slot]); bump(-d); if ($("#life")) patch(); }   // commander damage also costs life
    }
    return send({ a: "cmd", from, slot, d });
  }

  // Shows a name or background change on this phone straight away, and says when the table has it.
  const anyWait = () => Object.keys(waits).length > 0;
  const noteHTML = () => '<p class="note' + (anyWait() ? " pending" : "") + '" id="pnote" role="status">' + esc(note) + "</p>";
  // Changes the note, the name and the background in place, so a finger on another button doesn't lose its tap.
  function patchTop() {
    if (view !== "game" || !$("#life")) return;
    const me = P(mySeat()); if (!me) return;
    const nm = $(".me .name"); if (nm) nm.textContent = (waits.name ? waits.name.v : me.name) + " ✎";
    // A new or removed partner, or the commander switch, changes the layout: redraw it all rather than
    // mark the layout as drawn when it isn't (that was why a partner set from the phone didn't show there).
    const bg2 = $(".me .bg2"), mc = $(".mycmd");
    if ((bg2 ? bg2.dataset.art : "") !== myArt2(me) || (mc ? mc.textContent : "") !== myCmdLine(me)) return renderPlayer(me);
    if (bg2) bg2.style.backgroundPosition = posCss2(me);
    const bg = $(".me .bg"), art = waits.art ? waits.art.v : me.art || "";
    if (bg && bg.dataset.art !== art) { bg.dataset.art = art; bg.style.backgroundImage = ""; hydrateArt(); }
    if (bg) bg.style.backgroundPosition = posCss(me);
    posSync(me);
    const old = $("#pnote");
    if (note) { if (old) old.outerHTML = noteHTML(); else { const m = $("#pmsg") || $(".liferow"); m.insertAdjacentHTML("afterend", noteHTML()); } }
    else if (old) old.remove();
    shape = shapeKey();
  }
  function setNote(t, ms) {
    note = t; noteSeat = mySeat(); clearTimeout(setNote.t);
    if (ms) setNote.t = setTimeout(() => { if (note === t) { note = ""; patchTop(); } }, ms);
  }
  function clearWaits() {
    clearOvr();
    Object.keys(waits).forEach((k) => { clearTimeout(waits[k].timer); delete waits[k]; });
    clearTimeout(setNote.t); note = "";
  }
  function expect(k, v, label) {
    if (waits[k]) clearTimeout(waits[k].timer);
    const w = waits[k] = { v, label, timer: 0 };
    const check = () => {
      if (waits[k] !== w) return;
      if (!online) { setNote("You're offline. Your new " + label + " goes to the table once you're back online."); w.timer = setTimeout(check, 3000); return patchTop(); }
      delete waits[k];
      setNote("The table hasn't shown your new " + label + " yet. Check that Play is open on the table, then try again.", 9000);
      patchTop();
    };
    w.timer = setTimeout(check, 7000);
    setNote("Sending your new " + label + " to the table…");
    patchTop();
  }
  function checkWait() {
    if (noteSeat != null && mySeat() !== noteSeat) { clearWaits(); return; }   // a different player now: the old change isn't this one's
    const me = mySeat() == null ? null : P(mySeat()); if (!me) return;
    let done = null;
    Object.keys(waits).forEach((k) => {
      if ((me[k] || "") !== waits[k].v) return;
      clearTimeout(waits[k].timer); done = waits[k].label; delete waits[k];
    });
    if (done && !anyWait()) setNote("✓ The table shows your new " + done + ".", 3000);
  }
  // Card and player names are cut by characters, not code units, so an emoji is never split in half.
  const cut = (t, n) => Array.from(t).slice(0, n).join("");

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
      clearWaits();
      if (view === "game") { view = "join"; room = null; msg = why === "gone" ? "This game has ended, or the table disconnected this phone." : ""; store.set(KEY, null); render(); }
      return;
    }
    const before = mySeat();
    room = r;
    if (before != null && mySeat() == null && !picking) msg = "The table freed your player. Pick again.";
    checkWait();
    turnCheck();
    if (view === "game" && mySeat() != null && !picking && $("#life") && sameShape()) return patch();
    render();
  }
  // Rebuilding the page while a finger is on a button can lose that tap, so when only numbers changed
  // (the usual case: life, counters, commander damage) they are updated in place.
  let shape = "";
  function shapeKey() {
    const s = st(), me = mySeat();
    return JSON.stringify([me, online, msg, note, picking, players().map((p) => [p.id, p.name, p.color, p.art, p.art2, !!p.isCmd, p.ci]), room.seats || {}, s.clock || {}, s.threat || {}, isAdmin(), P(me) ? myWhispers(P(me)).map((w) => w.i) : [], P(me) ? myDeals(P(me)).map((x) => [x.i, x.r, x.st]) : []]);
  }
  const sameShape = () => shapeKey() === shape;
  function patch() {
    const me = P(mySeat());
    $("#life").textContent = me.life;
    const lh = lostHTML(me, losses(me, players())), lb = $("#lost"); if (lb.innerHTML !== lh) lb.innerHTML = lh;   // rewriting it would lose a tap mid-press
    koFx(me);
    const bg = $(".me .bg"); if (bg) bg.style.backgroundPosition = posCss(me);
    const bg2 = $(".me .bg2"); if (bg2) bg2.style.backgroundPosition = posCss2(me);
    posSync(me);
    document.querySelectorAll("[data-cv]").forEach((el) => {
      const [from, slot] = el.dataset.cv.split(":").map(Number), v = cmdShown(me, from, slot);
      el.textContent = v; el.parentElement.classList.toggle("lethal", v >= 21);
    });
    const c = me.c || {};
    document.querySelectorAll("[data-ctv]").forEach((el) => { const v = ctShown(c, el.dataset.ctv); el.textContent = v; el.parentElement.classList.toggle("on", !!v); });
    document.querySelectorAll(".ct.flag").forEach((el) => el.classList.toggle("on", !!ctShown(c, el.dataset.ct.split(":")[0])));
    const rr = $("#rollres"), rt = rollText(); if (rr && rr.innerHTML !== rt) rr.innerHTML = rt;
    const lb2 = $("#logbody"), lt = logText(); if (lb2 && lb2.innerHTML !== lt) lb2.innerHTML = lt;
    const ad = $("#admin"); if (ad) { const at = adminText(); if (ad.dataset.h !== at) { ad.innerHTML = at; ad.dataset.h = at; } }
    document.querySelectorAll("[data-tl]").forEach((el) => { const q = P(+el.dataset.tl); if (q) { el.textContent = q.life; el.parentElement.classList.toggle("ko", !!q.ko); } });
  }
  // quiet: a deal step, which makes no buzz so nobody at the table can tell who's dealing
  function send(op, quiet) {
    if (!phone || mySeat() == null) return;
    if (!quiet) haptic();
    phone.send(op).catch(() => {
      clearWaits();
      const m = msg = "That change didn't go through. Try again."; render();
      setTimeout(() => { if (msg === m) { msg = ""; render(); } }, 5000);   // it belongs to this tap, so it doesn't linger
    });
  }
  // Holding a button repeats it, like the table: life − / + go by 10 every 0.6 seconds,
  // and commander damage and counters go by 1 several times a second. Lifting a held finger adds nothing more.
  let hold = null, swallow = null;   // one held finger at a time; a second finger's taps count as usual
  function step(b) {
    if (b.dataset.d) { const d = +b.dataset.d * 10; bump(d); return send({ a: "life", d }); }
    if (b.dataset.cmd) { const [from, slot, d] = b.dataset.cmd.split(":").map(Number); return cmdTap(from, slot, d); }
    if (b.dataset.ct) { const [k, d] = b.dataset.ct.split(":"); return ctTap(k, +d); }
  }
  function endHold(e) {
    if (!hold || (e && e.pointerId !== hold.id)) return;
    clearTimeout(hold.timer);
    if (hold.held) swallow = { key: hold.key, t: Date.now() };   // the click that follows a held press was already counted
    hold = null;
  }
  app.addEventListener("pointerdown", (e) => {
    if (hold) return;
    const b = e.target.closest("button.lb, [data-cmd], [data-ct]:not(.flag)");
    if (!b || b.disabled || (e.button && e.button !== 0)) return;
    const life = !!b.dataset.d, first = 450, every = life ? 600 : 150;
    // the page can be redrawn under a finger (a name or seat changed), so the button is found again by what it does
    const key = life ? '.lb[data-d="' + b.dataset.d + '"]' : b.dataset.cmd ? '[data-cmd="' + b.dataset.cmd + '"]' : '[data-ct="' + b.dataset.ct + '"]';
    const start = Date.now();
    hold = { id: e.pointerId, key, held: false, timer: setTimeout(function rep() {
      if (!hold) return;
      if (Date.now() - start > 20000) return endHold();   // a lost finger-up never leaves it running
      const now = b.isConnected ? b : app.querySelector(key);
      if (!now) { clearTimeout(hold.timer); hold = null; return; }
      hold.held = true; step(now);
      hold.timer = setTimeout(rep, every);
    }, first) };
  });
  ["pointerup", "pointercancel"].forEach((t) => document.addEventListener(t, endHold));
  document.addEventListener("visibilitychange", () => endHold());
  // A whisper folder opening or closing: remember it across redraws, and opening it reads its whispers.
  app.addEventListener("toggle", (e) => {
    const d = e.target; if (!d.matches || !d.matches("details[data-wf]")) return;
    const k = d.dataset.wf;
    if (d.open) { wOpen.add(k); markRead(k); } else wOpen.delete(k);
  }, true);
  app.addEventListener("contextmenu", (e) => { if (e.target.closest("button")) e.preventDefault(); });

  app.addEventListener("toggle", (e) => { if (e.target.id === "glog") logOpen = e.target.open; }, true);
  app.addEventListener("change", (e) => {
    if (e.target.id === "admjoin") send({ a: "counter", k: "adm-lock", d: e.target.checked ? 1 : 0 });
    if (e.target.dataset && e.target.dataset.dsec) {   // a deal's "keep it secret" tick, kept on this phone and the table
      const x = findDeal(e.target.dataset.dsec); if (!x || x.st !== "open") return;
      setSecret(x, e.target.checked);
      send({ a: "counter", k: "dsecret", s: dVer(x), d: e.target.checked ? 1 : -1 }, true);
    }
  });
  app.addEventListener("click", async (e) => {
    if (swallow) {
      const sw = swallow; swallow = null;
      if (Date.now() - sw.t < 1000 && e.target.closest(sw.key)) return;
    }
    const b = e.target.closest("button"); if (!b || b.disabled) return;
    if (b.dataset.d) { const d = +b.dataset.d; bump(d); return send({ a: "life", d }); }
    if (b.dataset.cmd) { const [from, slot, d] = b.dataset.cmd.split(":").map(Number); return cmdTap(from, slot, d); }
    if (b.dataset.ct) { const [k, d] = b.dataset.ct.split(":"); return ctTap(k, +d); }
    if (b.dataset.seat) {
      const pid = +b.dataset.seat, who = (players().find((q) => q.id === pid) || {}).name || "that player";
      const held = () => "Another phone or browser still has " + who + ". If that's you, open the table, tap 📱 at the top, tap Free next to " + who + ", then tap " + who + " here again.";
      if (b.dataset.taken) { msg = held(); return render(); }   // usually the same person on a new browser or a private tab
      try { await phone.claim(pid, room); picking = false; msg = ""; haptic(); }
      catch (err) { msg = held(); }
      return render();
    }
    const a = b.dataset.a;
    if (a === "join") return join($("#code").value);
    if (a === "clock") return send({ a: "clock" });
    if (a === "dead") { if (!confirm("Mark yourself as out of the game?")) return; haptic(); return send({ a: "counter", k: "ko" }); }
    if (b.dataset.threat) { haptic(); return send({ a: "counter", k: "threat", from: +b.dataset.threat }); }
    if (a === "die") { if (!confirm("Mark yourself dead?")) return; haptic(); return send({ a: "counter", k: "die" }); }
    if (a === "scoop") { if (!confirm("Scoop and leave the game?")) return; haptic(); return send({ a: "counter", k: "scoop" }); }
    if (a === "revive") { if (!confirm("Come back into the game?")) return; haptic(); return send({ a: "counter", k: "revive" }); }
    if (a === "undo") { haptic(); selfTurnAt = Date.now(); return send({ a: "clock", k: "undo" }); }   // takes back a turn passed by mistake
    if (a === "tsound") { alertOpts.sound = !alertOpts.sound; store.set(ALERT, alertOpts); unlockAudio(); if (alertOpts.sound) setTimeout(chime, 60); return render(); }
    if (a === "tbuzz") { alertOpts.buzz = !alertOpts.buzz; store.set(ALERT, alertOpts); if (alertOpts.buzz && canBuzz) { try { navigator.vibrate(120); } catch (e) { /* not allowed */ } } return render(); }
    if (a === "seats") { picking = true; msg = ""; return render(); }
    if (a === "back") { picking = false; msg = ""; return render(); }
    if (a === "art") return openArt();
    if (a === "whisper") return openWhisper();
    // deal buttons: no haptic, so the phone stays silent
    if (b.dataset.dmake) return openWhisper({ to: +b.dataset.dmake, deal: true });
    if (b.dataset.dopen) { wOpen.add(b.dataset.dopen); render(); const el = document.querySelector('[data-wf="' + b.dataset.dopen + '"]'); if (el) el.scrollIntoView({ block: "start", behavior: "smooth" }); return; }
    if (b.dataset.dctr) return openCounter(findDeal(b.dataset.dctr));
    if (b.dataset.dyes || b.dataset.dno) {
      const k = b.dataset.dyes || b.dataset.dno, x = findDeal(k), me = P(mySeat()); if (!x || !me || x.st !== "open") return;
      const yes = !!b.dataset.dyes;
      if (!confirm(yes ? "Accept this deal?" : x.by === me.id ? "Take your offer back?" : "Reject this deal?")) return;
      const sec = document.querySelector('[data-dsec="' + k + '"]');
      if (yes && sec) setSecret(x, sec.checked);
      return send(yes ? { a: "counter", k: "daccept", s: k, d: secretOf(x) ? 1 : -1 } : { a: "counter", k: "dreject", s: k }, true);
    }
    if (b.dataset.wpg) {
      const i = b.dataset.wpg.lastIndexOf(":"), key = b.dataset.wpg.slice(0, i);
      wPage[key] = Math.max(0, (wPage[key] || 0) + +b.dataset.wpg.slice(i + 1)); haptic(); return render();
    }
    if (b.dataset.roll) {
      const now = Date.now(); if (now < rollUntil) return;
      rollUntil = now + 1500; haptic();
      send(b.dataset.roll === "p" ? { a: "counter", k: "rollp" } : { a: "counter", k: "roll", d: +b.dataset.roll });
      document.querySelectorAll("[data-roll]").forEach((x) => { x.disabled = true; setTimeout(() => { x.disabled = false; }, 1500); });
      return;
    }
    if (b.dataset.idel) return send({ a: "counter", k: "adm-idel", s: b.dataset.idel });
    if (b.dataset.iclr !== undefined) { if (confirm("Delete every suggestion?")) send({ a: "counter", k: "adm-iclr" }); return; }
    if (b.dataset.icopy !== undefined) {
      const text = "Suggestions from the Play phone remotes:\n" + ((st() || {}).ideas || []).map((x) => "- " + (x.who ? x.who + ": " : "") + x.text.replace(/\s+/g, " ").trim()).join("\n");
      try { await navigator.clipboard.writeText(text); b.textContent = "✓ Copied"; } catch (err) { b.textContent = "Couldn't copy"; }
      setTimeout(() => { if (b.isConnected) b.textContent = "Copy all"; }, 2000);
      return;
    }
    if (b.dataset.react) {
      const now = Date.now(); if (now < reactUntil) return;
      reactUntil = now + 3000; haptic(); send({ a: "counter", k: b.dataset.react });
      document.querySelectorAll("[data-react]").forEach((x) => { x.disabled = true; setTimeout(() => { x.disabled = false; }, 3000); });
      return;
    }
    if (a === "rename") {
      const me = P(mySeat()); if (!me) return;
      const n = prompt("Your name", me.name);
      const v = n && cut(n.trim(), 40);
      if (!v || v === me.name) return;
      expect("name", v, "name");
      send({ a: "name", s: v });
      return;
    }
    if (a === "leave") {
      if (!confirm("Leave this game on this phone?")) return;
      await phone.leave(room); room = null; view = "join"; msg = ""; picking = false; clearWaits(); store.set(KEY, null);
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
