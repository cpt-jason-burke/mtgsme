(function () {
  "use strict";
  const $ = (s, r) => (r || document).querySelector(s);
  const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const store = {
    get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* storage can be blocked */ } },
  };

  let CARDS = [], CR = null, RULINGS = null, hay = [], DATA_DATE = "", DATA_V = "";
  const byNorm = new Map();
  const card = (n) => byNorm.get(MTGDeck.norm(n));
  const anCache = new Map();
  const state = {
    ci: new Set(), type: "", legal: false, gc: false, shown: 50,
    picked: store.get("picked", []),
    board: store.get("board", null) || { o: {}, uses: [], assume: {}, values: {} },
    deck: store.get("deck", null), pane: "list", importNote: "", suggestions: null,
  };
  const TITLES = { search: "Search", interact: "Interact", decks: "Decks", sets: "Sets", play: "Play", rules: "Rules" };
  const ART = { W: "#cdbf9a", U: "#3d6a8f", B: "#4a3f4f", R: "#9a3d24", G: "#3f6b3a" };
  const artColor = (c) => (c.ci.length === 1 ? ART[c.ci] : c.ci.length ? "#8a6d2b" : "#6b6b6b");

  // ---------- text helpers ----------
  function mana(s) {
    return esc(s).replace(/\{([^}]+)\}/g, (m, x) => {
      x = x.toUpperCase();
      return '<i class="ms ' + (/^[WUBRGC]$/.test(x) ? x : "") + '">' + esc(x.replace("/", "")) + "</i>";
    });
  }
  function linkRules(html) {
    return html.replace(/\b(rules?\s+)?(\d{3}(?:\.\d+[a-z]?)?)\b/g, (m, pre, num) => {
      if (!CR || !CR.rules[num] || (!pre && !num.includes("."))) return m;
      return (pre || "") + '<a class="rl" data-rule="' + num + '">' + num + "</a>";
    });
  }
  const ruleChip = (n) => '<button class="chip rule" data-rule="' + esc(n) + '">CR ' + esc(n) + "</button>";
  const cites = (a) => (a || []).map(ruleChip).join(" ");

  // Images: any element with data-img="name" and data-kind="art|small|normal" gets its picture when Scryfall answers.
  function hydrate(root) {
    (root || document).querySelectorAll("[data-img]:not([data-done])").forEach((el) => {
      el.dataset.done = "1";
      Scry.get(el.dataset.img, (img) => { if (img && img[el.dataset.kind || "art"]) el.style.backgroundImage = "url(\"" + img[el.dataset.kind || "art"] + "\")"; });
    });
  }

  // 3D tilt that follows a mouse, pen or finger.
  function tilt(el) {
    const move = (e) => {
      const r = el.getBoundingClientRect(), x = (e.clientX - r.left) / r.width - 0.5, y = (e.clientY - r.top) / r.height - 0.5;
      el.style.setProperty("--ty", x * 26 + "deg"); el.style.setProperty("--tx", -y * 26 + "deg");
      el.style.boxShadow = -x * 20 + "px " + (16 - y * 20) + "px 36px rgba(0,0,0,.6)" + (el.classList.contains("focus") ? ",0 0 0 1px rgba(208,106,38,.5),0 0 34px rgba(208,106,38,.2)" : "");
    };
    const reset = () => { el.style.setProperty("--ty", "0deg"); el.style.setProperty("--tx", "0deg"); el.style.boxShadow = ""; };
    el.addEventListener("pointermove", (e) => { if (e.pointerType !== "touch" || e.buttons) move(e); });
    el.addEventListener("pointerdown", move);
    ["pointerleave", "pointerup", "pointercancel"].forEach((t) => el.addEventListener(t, reset));
  }

  // Full-screen card preview. Any element with data-zoom="name" opens it; without a picture it opens the card page instead.
  function zoom(name) {
    const c = card(name);
    Scry.get(name, (img) => {
      if (!img) { if (c) openSheet({ type: "card", card: c }); return; }
      lightbox(img.large || img.normal, img.normal, name, "");
    });
  }
  function lightbox(url, fallback, name, sub) {
    {
      const lb = document.createElement("div");
      lb.className = "lightbox";
      lb.innerHTML = '<div class="lb-card" role="img" aria-label="' + esc(name) + '" style="background-image:url(&quot;' + esc(url) + '&quot;),url(&quot;' + esc(fallback || url) + '&quot;)"></div><div class="lb-cap"><b>' + esc(name) + "</b>" + (sub ? esc(sub) + "<br>" : "") + "Tap anywhere to close</div>";
      document.body.appendChild(lb);
      navPush({ lb: 1 });
      const el = lb.firstChild;
      const move = (e) => {
        const r = el.getBoundingClientRect(), x = (e.clientX - r.left) / r.width, y = (e.clientY - r.top) / r.height;
        el.style.setProperty("--ry", (x - 0.5) * 30 + "deg"); el.style.setProperty("--rx", (0.5 - y) * 30 + "deg");
        el.style.setProperty("--gx", x * 100 + "%"); el.style.setProperty("--gy", y * 100 + "%");
      };
      el.addEventListener("pointermove", move); el.addEventListener("pointerdown", move);
      ["pointerleave", "pointercancel"].forEach((t) => el.addEventListener(t, () => { el.style.setProperty("--rx", "0deg"); el.style.setProperty("--ry", "0deg"); }));
      let downAt = 0;
      lb.addEventListener("pointerdown", () => { downAt = Date.now(); });
      lb.addEventListener("click", () => { if (Date.now() - downAt < 400 || !downAt) history.back(); });
      const esc2 = (e) => { if (e.key === "Escape") { document.removeEventListener("keydown", esc2); if (document.contains(lb)) history.back(); } };
      document.addEventListener("keydown", esc2);
    }
  }
  document.addEventListener("click", (e) => {
    const z = e.target.closest("[data-zoom]");
    if (z && Scry.state.enabled) { e.stopPropagation(); e.preventDefault(); zoom(z.dataset.zoom); }
  }, true);

  const setHH = () => document.documentElement.style.setProperty("--hh", $("header.top").offsetHeight + "px");
  window.addEventListener("resize", setHH); setHH();
  if (window.ResizeObserver) new ResizeObserver(setHH).observe($("header.top"));

  // ---------- loading ----------
  async function load() {
    try {
      const stamp = await fetch("data/built-at.txt", { cache: "no-store" }).then((x) => (x.ok ? x.text() : "")).catch(() => "");
      DATA_V = "?v=" + encodeURIComponent(stamp.trim());
      const [c, r] = await Promise.all([fetch("data/cards.json" + DATA_V).then((x) => x.json()), fetch("data/cr.json" + DATA_V).then((x) => x.json())]);
      CARDS = c; CR = r;
      MTGLayers.init(CR);
      const dl = $("#ctypes"); if (dl) dl.innerHTML = [...MTGEffects.SUB.creature].sort().map((t) => '<option value="' + esc(t) + '">').join("");
      CARDS.forEach((cd, i) => { byNorm.set(MTGDeck.norm(cd.n), cd); hay[i] = (cd.n + " " + cd.t + " " + cd.o).toLowerCase(); });
      $("#status").textContent = CARDS.length.toLocaleString() + " cards";
      Promise.resolve(stamp).then((t) => {
        const d = new Date(t.trim()); if (isNaN(d)) return;
        $("#status").innerHTML = CARDS.length.toLocaleString() + ' cards<span class="upd"> · updated ' + esc(d.toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })) + "</span>";
      }).catch(() => {});
      initSearch(); initInteract(); initDecks(); initRules();
      window.MTGSME = { CARDS: () => CARDS, card, CR: () => CR, deck: () => state.deck };
      if (window.MTGPlay) MTGPlay.init();
      loadHome();
      renderResults(); renderInteract(); renderDeck(); rulesSearch();
      if (curTab === "sets") ensureSets();
      await restoreNav();
      fetch("data/rulings.json" + DATA_V).then((x) => x.json()).then((j) => { RULINGS = j; renderAnalysis(); }).catch(() => {});
      fetch("data/source-date.txt").then((x) => (x.ok ? x.text() : "")).then((t) => { DATA_DATE = t.trim(); }).catch(() => {});
    } catch (e) {
      $("#status").textContent = "";
      $("#results").innerHTML = '<div class="panel item">Could not load the data files. Open this page from its web address instead of as a saved file.</div>';
    }
  }

  // ---------- tabs ----------
  let curTab = null;
  function showTab(t, opts) {
    opts = opts || {};
    const changed = curTab !== t;
    curTab = t;
    document.querySelectorAll("nav.tabbar [data-tab]").forEach((b) => b.setAttribute("aria-selected", b.dataset.tab === t));
    Object.keys(TITLES).forEach((x) => { $("#tab-" + x).classList.toggle("hidden", x !== t); $("#tb-" + x).classList.toggle("hidden", x !== t); });
    $("#title").textContent = TITLES[t];
    $("#homeBtn").classList.toggle("hidden", t === "search");
    if (t === "interact") requestAnimationFrame(updateCarousel);
    if (t === "sets" && CR) ensureSets();
    if (t === "play" && CR && window.MTGPlay) MTGPlay.render();
    if (t === "decks" && CR) renderCombos();
    if (changed && !opts.silent) navPush();
    if (changed) window.scrollTo(0, 0);
    saveNav();
  }
  document.querySelectorAll("nav.tabbar [data-tab]").forEach((b) => b.addEventListener("click", () => showTab(b.dataset.tab)));
  $("#homeBtn").addEventListener("click", () => showTab("search"));

  // ---------- navigation history: phone back gestures and Safari's back button step back one level ----------
  function navPush(extra) { history.pushState(Object.assign({ m: 1, tab: curTab, depth: stack.length }, extra || {}), ""); }
  window.addEventListener("popstate", (e) => {
    const lb = document.querySelector(".lightbox"); if (lb) { lb.remove(); return; }
    if (TREK) { const t = TREK; TREK = null; t.byBack = true; t.h.close(); return; }
    const st = e.state || { tab: "search", depth: 0 };
    if (st.tab && st.tab !== curTab) showTab(st.tab, { silent: true });
    if (stack.length > (st.depth || 0)) { stack.length = st.depth || 0; if (stack.length) drawSheet(); else closeLocal(); }
    saveNav();
  });

  // Where you are (tab, search, filters, open pages) survives a reload, such as Safari's pull-to-refresh.
  function readNav() { try { return JSON.parse(sessionStorage.getItem("nav") || "null"); } catch (e) { return null; } }
  function saveNav() {
    if (!CR) return;
    const ser = (v) => (v.type === "card" ? { type: "card", n: v.card.n } : v.type === "precons" ? { type: "precons", q: v.q, set: v.set, year: v.year, sort: v.sort, ci: v.ci }
      : v.type === "timeline" ? { type: "timeline", from: v.from, to: v.to, sl: v.sl, ce: v.ce, q: v.q, yr: v.yr }
      : v.type === "gamechangers" ? { type: "gamechangers", ci: v.ci, sort: v.sort }
      : v.type === "upgrade" ? { type: "upgrade", manual: v.manual || {} } : { type: v.type, rule: v.rule, code: v.code, i: v.i, year: v.year, view: v.view, sort: v.sort, key: v.key });
    try {
      sessionStorage.setItem("nav", JSON.stringify({ tab: curTab, q: $("#q").value, ci: [...state.ci], type: state.type, legal: state.legal, gc: state.gc, kw: state.kw || "", theme: state.theme || "",
        sheets: stack.filter((v) => v.type !== "settings").map(ser) }));
    } catch (e) { /* storage blocked: nothing to restore later */ }
  }
  async function restoreNav() {
    const n = readNav();
    if (!n) return;
    $("#q").value = n.q || "";
    (n.ci || []).forEach((c) => { state.ci.add(c); const b = $('#filters [data-ci="' + c + '"]'); if (b) b.classList.add("on"); });
    state.type = n.type || ""; $("#type").value = state.type;
    state.legal = !!n.legal; $("#legal").classList.toggle("on", state.legal);
    state.gc = !!n.gc; $("#gc").classList.toggle("on", state.gc);
    state.kw = n.kw || ""; $("#kwsel").value = state.kw;
    state.theme = n.theme || ""; $("#themesel").value = state.theme;
    renderResults();
    for (const sv of n.sheets || []) {
      if (["set", "deck", "sld", "slhub"].includes(sv.type)) await ensureSets();
      if (["headliners", "headliner"].includes(sv.type)) await ensureHL();
      if (sv.type === "sealed") await ensureSealed().catch(() => {});
      const v = sv.type === "card" ? (card(sv.n) ? { type: "card", card: card(sv.n) } : null) : sv;
      if (v) { stack.push(v); navPush(); }
    }
    if (stack.length) drawSheet();
  }
  showTab((readNav() || {}).tab || "search", { silent: true });
  history.replaceState({ m: 1, tab: curTab, depth: 0 }, "");

  // ---------- sheet ----------
  const stack = [];
  function openSheet(v) { stack.push(v); drawSheet(); navPush(); saveNav(); }
  // Close every open page; goes back through history so the back gesture stays in step.
  function closeSheet() { if (stack.length) history.go(-stack.length); }
  function closeLocal() { stack.length = 0; $("#sheet-root").innerHTML = ""; document.body.classList.remove("locked"); }
  // Close pages before jumping somewhere else in the app.
  function leaveSheets() { closeLocal(); history.replaceState({ m: 1, tab: curTab, depth: 0 }, ""); saveNav(); }
  let sheetSeq = 0;
  const VIEWS = {
    card: [(v) => v.card.n, (v) => cardView(v.card) + printingsHTML()],
    settings: [() => "Settings", settingsView],
    keywords: [() => "Keywords & themes", keywordsView],
    set: [(v) => (SETS.data.byCode.get(v.code) || {}).n || "Set", setView],
    sld: [(v) => "Secret Lair · " + v.year, sldView],   // v.year holds a release date (or a year, from older saved pages)
    slhub: [() => "Secret Lair", slhubView],
    deck: [(v) => SETS.data.precons[v.i].n, deckView],
    rule: [(v) => (v.rule.startsWith("gloss:") ? "Glossary" : "Rule " + v.rule), (v) => ruleView(v.rule)],
    headliners: [() => "Headliners", hlView],
    sealed: [() => "Sealed deals", sealedView],
    headliner: [(v) => (hlCard(v.key) || {}).name || "Headliner", hlCardView],
    precons: [() => "Load a precon", preconsView],
    timeline: [() => "Precon timeline", timelineView],
    gamechangers: [() => "Game Changers", gcView],
    upgrade: [() => "Upgrade printings", upgradeView],
  };
  function drawSheet() {
    const v = stack[stack.length - 1];
    if (!v) return closeLocal();
    v.id = v.id || ++sheetSeq;
    const prev = $("#sheet-root .sheet");
    const keep = prev && +prev.dataset.vid === v.id ? prev.scrollTop : 0;
    const [title, body] = VIEWS[v.type];
    const under = stack[stack.length - 2];
    const backTo = under ? VIEWS[under.type][0](under) : TITLES[curTab];
    $("#sheet-root").innerHTML = '<div class="sheet-bg"><div class="sheet" data-vid="' + v.id + '"><div class="grabzone"><div class="grab"></div></div><div class="sheet-top">' +
      '<button class="btn small backbtn" data-act="back" aria-label="Back to ' + esc(backTo) + '">‹ ' + esc(backTo) + '</button><div class="t">' + esc(title(v)) + '</div><button class="btn small" data-act="close" aria-label="Close">✕</button></div>' + body(v) + "</div></div>";
    document.body.classList.add("locked");
    const sheet = $("#sheet-root .sheet");
    swipeClose(sheet);
    sheet.scrollTop = keep;
    hydrate(sheet);
    lazyPrints(sheet);
    const img = $("#sheet-root .cardimg"); if (img) tiltFlat(img);
    if (v.type === "card") { loadPrintings(v); synPaintCard(v); }
    if (v.type === "deck") deckValue(v);
    if (v.type === "set" || v.type === "deck") renderTop25(v);
    if (v.type === "set") { renderChase(v); renderSealed(v); }
    if (v.type === "precons") preOpen($("#prebox"), v);
    if (v.type === "timeline") tlOpen($("#tlbox"), v);
    if (v.type === "upgrade") ensureUpgrade(v);
    saveNav();
  }
  // Drag the top bar down to go back one level.
  function swipeClose(sheet) {
    let y0 = null, dy = 0;
    [sheet.querySelector(".grabzone"), sheet.querySelector(".sheet-top")].forEach((z) => {
      z.addEventListener("pointerdown", (e) => { if (e.target.closest("button")) return; y0 = e.clientY; dy = 0; sheet.style.transition = "none"; try { z.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ } });
      z.addEventListener("pointermove", (e) => { if (y0 == null) return; dy = Math.max(0, e.clientY - y0); sheet.style.transform = "translateY(" + dy + "px)"; });
      const end = () => {
        if (y0 == null) return;
        y0 = null; sheet.style.transition = "";
        if (dy > 90) { sheet.style.transform = "translateY(100%)"; setTimeout(() => history.back(), 160); } else sheet.style.transform = "";
      };
      z.addEventListener("pointerup", end); z.addEventListener("pointercancel", end);
    });
  }
  function tiltFlat(el) {
    el.addEventListener("pointermove", (e) => { const r = el.getBoundingClientRect(), x = (e.clientX - r.left) / r.width - 0.5, y = (e.clientY - r.top) / r.height - 0.5;
      el.style.transform = "perspective(900px) rotateY(" + x * 24 + "deg) rotateX(" + -y * 24 + "deg)"; el.style.boxShadow = -x * 24 + "px " + (22 - y * 22) + "px 44px rgba(0,0,0,.65)"; });
    ["pointerleave", "pointerup", "pointercancel"].forEach((t) => el.addEventListener(t, () => { el.style.transform = ""; el.style.boxShadow = ""; }));
  }
  $("#sheet-root").addEventListener("click", (e) => {
    const t = e.target;
    if (t.classList.contains("sheet-bg")) return closeSheet();
    const a = t.closest("[data-act]");
    if (a) {
      const act = a.dataset.act, n = a.dataset.name;
      if (act === "close") return closeSheet();
      if (act === "back") return history.back();
      if (act === "interact") { addPicks([n]); leaveSheets(); showTab("interact"); return; }
      if (act === "deck-add") { deckAdd(n, 1); return drawSheet(); }
      if (act === "deck-sub") { deckAdd(n, -1); return drawSheet(); }
      if (act === "deck-cmd") { setCommander(n); return drawSheet(); }
      if (act === "images") { Scry.setEnabled(!Scry.state.enabled); drawSheet(); return; }
      if (act === "test") return runTest();
      if (act === "trek") return openTrek();
      if (act === "hlzoom") { const c = hlCard(a.dataset.key); if (c && c.img) lightbox(c.img.l || c.img.n, c.img.n, c.name, c.set + " #" + c.num + (c.signer ? " \u00B7 signed by " + c.signer : "")); return; }
      const v = stack[stack.length - 1];
      if (act === "synrun") {   // "Find synergies" at the top of a card page also scrolls down to the block
        runSyn(v.syn || (v.syn = newSyn()), () => [v.card], () => synPaintCard(v));
        if (a.dataset.jump) { const el = $("#synsheet"); if (el) el.scrollIntoView({ block: "start", behavior: "smooth" }); }
        return;
      }
      if (act === "glci") { const x = a.dataset.v; v.ci = v.ci.includes(x) ? v.ci.replace(x, "") : x === "C" ? "C" : v.ci.replace("C", "") + x; return drawSheet(); }   // Game Changers list: color buttons
      if (act === "kw") { leaveSheets(); showTab("search"); setKeyword(a.dataset.v); return; }
      if (act === "theme") { leaveSheets(); showTab("search"); setTheme(a.dataset.v); return; }
      if (act === "pfin") { v.fin = a.dataset.v; store.set("fin", v.fin); return renderPrintings(v, printCache.get(v.card.n) || []); }
      if (act === "pzoom") { if (a.dataset.url) lightbox(a.dataset.url, a.dataset.url, v.card.n, a.dataset.cap); return; }
      if (act === "view") { v.view = a.dataset.v; store.set("gridview", v.view); return drawSheet(); }
      if (act === "match") { v.all = !v.all; return drawSheet(); }
      if (act === "more") { v.limit = (v.limit || 90) + 90; return drawSheet(); }
      if (act === "copydeck") return copyPrecon(v.i);
      if (act === "t25all") { v.t25all = true; return renderTop25(v); }
      if (act === "slall") { v.slall = true; return v.type === "sealed" ? drawSheet() : renderSealed(v); }
      if (act === "sxnews") { v.newsAll = true; return drawSheet(); }
      if (act === "sxcmd") return openSheet(Object.assign(newTimeline(), { sl: "only" }));
      if (act === "usep") return usePrinting(v, a.dataset.p, a.dataset.f);
      if (act === "ringall") { v.ringAll = true; return renderRing(v, printCache.get(v.card.n) || []); }
      if (act === "upmode") { UPS.mode = a.dataset.v; store.set("upgrade", UPS); return drawSheet(); }
      if (act === "uptype") { const k = a.dataset.v; UPS.types = UPS.types.includes(k) ? UPS.types.filter((x) => x !== k) : UPS.types.concat(k); store.set("upgrade", UPS); return drawSheet(); }
      if (act === "updir") { UPS.dir = a.dataset.v; store.set("upgrade", UPS); return drawSheet(); }
      if (act === "upall") { UPS.all = !UPS.all; store.set("upgrade", UPS); return drawSheet(); }
      if (act === "upreset") { v.manual = {}; return drawSheet(); }
      if (act === "upapply") return applyUpgrade(v);
    }
    const dk = t.closest("[data-deck]"); if (dk) return openSheet({ type: "deck", i: +dk.dataset.deck });
    const sy = t.closest("[data-sld]"); if (sy) return openSheet({ type: "sld", year: sy.dataset.sld });
    const hc = t.closest("[data-hlcard]"); if (hc) return openSheet({ type: "headliner", key: hc.dataset.hlcard });
    const r = t.closest("[data-rule]"); if (r) return openSheet({ type: "rule", rule: r.dataset.rule });
    const cd = t.closest("[data-card]"); if (cd && card(cd.dataset.card)) return openSheet({ type: "card", card: card(cd.dataset.card) });
    const g = t.closest("[data-gloss]"); if (g) return openSheet({ type: "rule", rule: "gloss:" + g.dataset.gloss });
  });
  $("#sheet-root").addEventListener("change", (e) => {
    const t = e.target, v = stack[stack.length - 1];
    if (t.dataset.act === "glsort" && v && v.type === "gamechangers") { v.sort = t.value; drawSheet(); }
    if (t.dataset.act === "syncolors" && v && v.type === "card") { (v.syn || (v.syn = newSyn())).colors = t.value; synPaintCard(v); }
    if (t.dataset.act === "psort") { v.psort = t.value; renderPrintings(v, printCache.get(v.card.n) || []); }
    if (t.dataset.act === "ssort") { v.sort = t.value; drawSheet(); }
  });
  $("#settingsBtn").addEventListener("click", () => openSheet({ type: "settings" }));

  // ---------- printings and prices (Scryfall, on this device) ----------
  const printCache = new Map();
  const FIN = { nonfoil: ["Non-foil", "usd"], foil: ["Foil", "usd_foil"], etched: ["Etched", "usd_etched"] };
  const priceOf = (p, fin) => { const x = p.prices[FIN[fin][1]]; return x ? +x : null; };
  const money = (x) => "$" + (x >= 100 ? Math.round(x).toLocaleString() : x.toFixed(2));
  function printingsHTML() {
    return '<section class="block"><h2>Printings &amp; prices</h2><div id="prints">' + (Scry.state.enabled ? '<div class="d">Loading printings and prices from Scryfall…</div>' : '<div class="d">Turn on card images in Settings to see printings and prices.</div>') + "</div></section>";
  }
  async function loadPrintings(v) {
    if (!Scry.state.enabled) return;
    let list = printCache.get(v.card.n);
    if (!list) {
      try { list = await Scry.printings(v.card.n); printCache.set(v.card.n, list); }
      catch (e) { const el = $("#prints"); if (el && stack[stack.length - 1] === v) el.innerHTML = '<div class="d">Could not load printings: ' + esc(e.message || e) + "</div>"; return; }
    }
    if (stack[stack.length - 1] === v) { if (useRing(list)) renderRing(v, list); else renderTopSwipe(v, list); renderPrintings(v, list); }
  }
  // Swipe the big picture to see every printing, with its set and prices underneath.
  function renderTopSwipe(v, list) {
    const el = $("#pswipe"), shown = list.filter((p) => p.img);
    if (!el || !shown.length) return;
    el.innerHTML = shown.map((p) => '<div class="pslide"><div class="cardimg" data-act="pzoom" data-url="' + esc(p.img.large) + '" data-cap="' + esc(p.setName + " · #" + p.num) + '" data-bg="' + esc(p.img.normal) + '"></div></div>').join("");
    const imgs = [...el.querySelectorAll(".cardimg")];
    imgs.forEach(tiltFlat);
    let last = -1;
    const update = () => {
      const i = Math.max(0, Math.min(shown.length - 1, Math.round(el.scrollLeft / el.clientWidth)));
      for (const j of [i - 1, i, i + 1]) if (imgs[j] && imgs[j].dataset.bg) { imgs[j].style.backgroundImage = 'url("' + imgs[j].dataset.bg + '")'; delete imgs[j].dataset.bg; }
      if (i === last) return;
      last = i;
      const p = shown[i];
      const prices = Object.keys(FIN).filter((f) => p.finishes.includes(f)).map((f) => { const x = priceOf(p, f); return x == null ? "" : '<span class="price">' + money(x) + "</span> " + FIN[f][0].toLowerCase(); }).filter(Boolean).join(" · ");
      $("#pcap").innerHTML = "<b>" + esc(p.setName) + "</b> · #" + esc(p.num) + " · " + esc((p.date || "").slice(0, 4)) + " · " + (i + 1) + " of " + shown.length + "<br>" + (p.date > TODAY ? '<span class="price">Upcoming \u00B7 releases ' + esc(shortDate(p.date)) + "</span>" : prices || "no price") + (shown.length > 1 && i === 0 ? ' · <span style="opacity:.7">swipe for more ›</span>' : "");
    };
    el.addEventListener("scroll", () => requestAnimationFrame(update), { passive: true });
    update();
  }
  // The 3D ring of printings; with Reduce Motion, or one or two printings, the flat swipe stays.
  const useRing = (list) => window.Ring && list.filter((p) => p.img).length >= 3 && !matchMedia("(prefers-reduced-motion: reduce)").matches;
  const pkey = (p) => (p.set + "/" + p.num).toLowerCase();
  function inDeck(n) { const dk = state.deck; return !!dk && (dk.commanders.includes(n) || dk.cards.some((x) => x.n === n) || (dk.companions || []).includes(n)); }
  function renderRing(v, list) {
    const host = $("#pswipe"); if (!host) return;
    let shown = list.filter((p) => p.img);
    const total = shown.length;
    // the printing the deck holds (or the upgrade picked) goes in front
    const under = stack[stack.length - 2], fromUp = under && under.type === "upgrade";
    const cur = fromUp ? upChoice(under, v.card.n) : deckPrint(v.card.n);
    let start = cur ? shown.findIndex((p) => pkey(p) === cur.p.toLowerCase()) : 0;
    if (!v.ringAll && total > 24) { const keep = start >= 24 ? shown[start] : null; shown = shown.slice(0, keep ? 23 : 24).concat(keep ? [keep] : []); if (keep) start = 23; }
    v.ring = shown;
    host.className = "pring";
    Ring.mount(host, shown.map((p) => ({ img: p.img.normal, thumb: p.img.small, label: p.setName + " #" + p.num })), {
      start: Math.max(0, start),
      onFront: (i) => { v.front = i; ringCap(v, total); },
      onTap: (i) => { const p = shown[i]; lightbox(p.img.large, p.img.normal, v.card.n, p.setName + " \u00B7 #" + p.num); },
    });
  }
  function ringCap(v, total) {
    const el = $("#pcap"), p = v.ring && v.ring[v.front || 0]; if (!el || !p) return;
    const under = stack[stack.length - 2], fromUp = under && under.type === "upgrade";
    const cur = fromUp ? upChoice(under, v.card.n) : deckPrint(v.card.n);
    const fins = Object.keys(FIN).filter((f) => p.finishes.includes(f));
    const prices = fins.map((f) => { const x = priceOf(p, f); return x == null ? "" : '<span class="price">' + money(x) + "</span> " + FIN[f][0].toLowerCase(); }).filter(Boolean).join(" · ");
    let h = "<b>" + esc(p.setName) + "</b> · #" + esc(p.num) + " · " + esc((p.date || "").slice(0, 4)) + " · " + ((v.front || 0) + 1) + " of " + v.ring.length + "<br>" +
      (p.date > TODAY ? '<span class="price">Upcoming \u00B7 releases ' + esc(shortDate(p.date)) + "</span>" : prices || "no price") +
      '<br><span style="opacity:.7">' + (v.ring.length > 1 ? "Drag to turn · " : "") + "tap the front card to zoom</span>";
    if (fromUp || inDeck(v.card.n)) {
      h += '<div class="chips" style="justify-content:center">' + fins.map((f) => {
        const on = cur && cur.p.toLowerCase() === pkey(p) && (cur.f || "nonfoil") === f;
        return '<button class="btn small' + (on ? "" : " primary") + '" data-act="usep" data-p="' + esc(p.set + "/" + p.num) + '" data-f="' + f + '"' + (on ? " disabled>\u2713 " + (fromUp ? "Picked" : "In your deck") : ">Use " + FIN[f][0].toLowerCase()) + "</button>";
      }).join("") + "</div>";
    }
    if (total > v.ring.length) h += '<div class="chips" style="justify-content:center"><button class="btn small" data-act="ringall">Show all ' + total + " printings</button></div>";
    el.innerHTML = h;
  }
  function usePrinting(v, p, f) {
    const under = stack[stack.length - 2];
    const val = Object.assign({ p }, f && f !== "nonfoil" ? { f } : {});
    if (under && under.type === "upgrade") { under.manual = under.manual || {}; under.manual[v.card.n] = val; }
    else if (state.deck) { state.deck.prints = Object.assign({}, state.deck.prints, { [v.card.n]: val }); saveDeck(); }
    ringCap(v, (printCache.get(v.card.n) || []).filter((x) => x.img).length);
  }
  const deckPrint = (n) => (state.deck && state.deck.prints && state.deck.prints[n]) || null;
  function renderPrintings(v, list) {
    const el = $("#prints"); if (!el) return;
    if (!list.length) { el.innerHTML = '<div class="d">Scryfall has no paper printings for this card.</div>'; return; }
    const avail = Object.keys(FIN).filter((f) => list.some((p) => p.finishes.includes(f)));
    v.fin = avail.includes(v.fin) ? v.fin : avail.includes(store.get("fin", "nonfoil")) ? store.get("fin", "nonfoil") : avail[0];
    v.psort = v.psort || "new";
    const rows = list.filter((p) => p.finishes.includes(v.fin));
    if (v.psort === "low") rows.sort((a, b) => (priceOf(a, v.fin) ?? 1e9) - (priceOf(b, v.fin) ?? 1e9));
    if (v.psort === "high") rows.sort((a, b) => (priceOf(b, v.fin) ?? -1) - (priceOf(a, v.fin) ?? -1));
    const priced = rows.map((p) => priceOf(p, v.fin)).filter((x) => x != null);
    const lo = priced.length ? Math.min(...priced) : null, hi = priced.length ? Math.max(...priced) : null;
    let h = '<div class="pctl">' + avail.map((f) => '<button class="chip' + (f === v.fin ? " on" : "") + '" data-act="pfin" data-v="' + f + '">' + FIN[f][0] + " · " + list.filter((p) => p.finishes.includes(f)).length + "</button>").join("") +
      '<select class="sel" data-act="psort"><option value="new"' + (v.psort === "new" ? " selected" : "") + '>Newest</option><option value="low"' + (v.psort === "low" ? " selected" : "") + '>Cheapest</option><option value="high"' + (v.psort === "high" ? " selected" : "") + ">Priciest</option></select></div>";
    h += '<div class="d">' + rows.length + " " + FIN[v.fin][0].toLowerCase() + " printing" + (rows.length === 1 ? "" : "s") + (lo != null ? " · " + money(lo) + (hi > lo ? " to " + money(hi) : "") : "") + "</div>";
    h += '<div class="pcar">' + rows.map((p) => {
      const pr = priceOf(p, v.fin);
      return '<div class="ptile" data-act="pzoom" data-url="' + esc(p.img ? p.img.large : "") + '" data-cap="' + esc(p.setName + " · #" + p.num) + '"><div class="im" style="background-image:url(&quot;' + esc(p.img ? p.img.normal : "") + '&quot;)"></div>' +
        '<div class="cap"><b>' + esc(p.setName) + "</b>#" + esc(p.num) + " · " + esc((p.rarity || "?")[0].toUpperCase()) + " · " + esc((p.date || "").slice(0, 4)) + (p.frame ? " · " + esc(p.frame) : "") +
        '<br><span class="price' + (pr == null ? " none" : "") + '">' + (p.date > TODAY ? "Upcoming \u00B7 " + esc(shortDate(p.date)) : pr == null ? "no price" : money(pr)) + "</span>" + (p.prices.eur && v.fin === "nonfoil" ? " · €" + esc(p.prices.eur) : "") + (p.prices.tix ? " · " + esc(p.prices.tix) + " tix" : "") + "</div></div>";
    }).join("") + "</div>";
    h += '<div class="d" style="font-size:12px">From Scryfall: USD is the TCGplayer market price, EUR is Cardmarket, tix is MTGO. Updated about once a day. These are market prices, not what a store will pay.</div>';
    el.innerHTML = h;
  }

  // Grid tiles with data-print="set/number" get the exact printing's picture when they scroll into view.
  function lazyPrints(root) {
    const els = root.querySelectorAll("[data-print]:not([data-done])");
    if (!els.length) return;
    const io = new IntersectionObserver((entries) => {
      for (const en of entries) {
        if (!en.isIntersecting) continue;
        const el = en.target; io.unobserve(el); el.dataset.done = "1";
        const i = el.dataset.print.indexOf("/"), set = el.dataset.print.slice(0, i), num = el.dataset.print.slice(i + 1);
        const apply = (img) => { if (img) { el.style.backgroundImage = "url(\"" + img.normal + "\")"; el.classList.add("loaded"); } };
        if (i < 1) Scry.get(el.dataset.card, apply);
        else Scry.getPrint(set, num, (p) => (p && p.img ? apply(p.img) : Scry.get(el.dataset.card, apply)));
      }
    }, { root: root.classList.contains("sheet") ? root : null, rootMargin: "300px" });
    els.forEach((el) => io.observe(el));
  }

  function flags(c, skipGc) {   // skipGc: the Game Changers list leaves the badge off, since every row on it has one
    return (c.u && c.u > TODAY ? '<span class="badge up">Upcoming \u00B7 ' + esc(shortDate(c.u)) + "</span>" : "") + (c.s ? '<span class="badge ' + (c.s === "banned" ? "bad" : "warn") + '">' + esc(c.s.replace(/_/g, " ")) + "</span>" : "") + (c.g && !skipGc ? '<span class="badge warn">Game Changer</span>' : "");
  }
  function cardView(c) {
    let h = Scry.state.enabled ? '<div class="pswipe" id="pswipe"><div class="pslide"><div class="cardimg" data-img="' + esc(c.n) + '" data-kind="normal" data-zoom="' + esc(c.n) + '"></div></div></div><div class="pcap" id="pcap"></div>' : "";
    h += '<div class="panel item"><h3 style="margin:0">' + esc(c.n) + " " + (c.m ? mana(c.m) : "") + "</h3>" + flags(c) +
      '<div class="d">' + esc(c.t) + (c.pt ? " · " + esc(c.pt) : "") + (c.ly ? " · loyalty/defense " + esc(c.ly) : "") + " · identity " + (mana([...c.ci].map((x) => "{" + x + "}").join("")) || "colorless") + (c.f ? " · " + esc(c.f.join(" // ")) : "") + "</div>" +
      '<div class="oracle">' + linkRules(mana(c.o)) + "</div></div>";
    const inDeck = state.deck && (state.deck.cards.find((x) => x.n === c.n) || state.deck.commanders.includes(c.n) || (state.deck.companions || []).includes(c.n));
    h += '<div class="chips"><button class="btn primary small" data-act="interact" data-name="' + esc(c.n) + '">Add to Interact</button>' +
      '<button class="btn small" data-act="synrun" data-jump="1">Find synergies</button>' +
      '<button class="btn small" data-act="deck-add" data-name="' + esc(c.n) + '">' + (inDeck ? "+1 in deck" : "Add to deck") + "</button>" +
      (inDeck ? '<button class="btn small" data-act="deck-sub" data-name="' + esc(c.n) + '">Remove one</button>' : "") +
      (MTGDeck.canBeCommander(c) || MTGDeck.isBackground(c) ? '<button class="btn small" data-act="deck-cmd" data-name="' + esc(c.n) + '">Make commander</button>' : "") + "</div>";
    h += '<section class="block" id="synsheet"></section>';   // "Cards that work with this card", filled in by synPaintCard
    if (c.k && c.k.length) h += '<section class="block"><h2>Keywords, from the rules</h2><div class="chips" style="flex-wrap:wrap">' + c.k.map((k) => {
      const n = CR.kw[k.toLowerCase()];
      return n ? '<button class="chip rule" data-rule="' + n + '">' + esc(k) + " → CR " + n + "</button>" : '<span class="chip">' + esc(k) + "</span>";
    }).join("") + "</div></section>";
    const w = MTGEngine.wording([c], { cr: CR });
    if (w.length) h += '<section class="block"><h2>Said · not said</h2>' + w.map(wordItem).join("") + "</section>";
    h += '<section class="block"><h2>Official rulings</h2>';
    if (!RULINGS) h += '<div class="d">Rulings are still loading…</div>';
    else {
      const list = (RULINGS.by[c.n] || []).slice().sort((a, b) => (a[0] < b[0] ? 1 : -1));
      h += list.length ? list.map(([d, i]) => '<div class="panel item"><div class="d">' + esc(d) + "</div>" + linkRules(mana(RULINGS.texts[i])) + "</div>").join("") : '<div class="d">No official rulings for this card.</div>';
    }
    return h + "</section>";
  }
  const wordItem = (w) => '<div class="panel item"><span class="tag ' + (w.said ? "said" : "not") + '">' + (w.said ? "SAYS" : "DOESN'T SAY") + "</span><b>" + esc(w.title) + '</b><div class="d">' + esc(w.card) + " · " + esc(w.detail) + "</div>" + (w.cites.length ? '<div style="margin-top:6px">' + cites(w.cites) + "</div>" : "") + "</div>";

  function ruleView(id) {
    if (id.startsWith("gloss:")) {
      const t = id.slice(6);
      return '<div class="panel item"><h3 style="margin:0 0 6px">' + esc(t) + "</h3>" + linkRules(esc(CR.glossary[t] || "").replace(/\u2028/g, "<br>")) + "</div>";
    }
    if (!CR.rules[id]) return '<div class="panel item">Rule ' + esc(id) + " not found.</div>";
    const section = /^\d{3}$/.test(id), sub = /[a-z]$/.test(id);
    const items = section ? CR.order.filter((n) => n === id || (/^\d{3}\.\d+$/.test(n) && n.startsWith(id + ".")))
      : CR.order.filter((n) => n === id || (n.startsWith(id) && /^[a-z]+$/.test(n.slice(id.length))));
    let h = items.map((n) => {
      const r = CR.rules[n], depth = /[a-z]$/.test(n) && n !== id ? 1 : 0;
      return '<div class="rule-item" style="--d:' + depth + '"><a class="rl n" data-rule="' + n + '">' + n + "</a>" + linkRules(esc(r.t)) +
        (r.ex ? r.ex.map((x) => '<div class="ex">Example: ' + linkRules(esc(x)) + "</div>").join("") : "") + "</div>";
    }).join("");
    const parent = sub ? id.replace(/[a-z]+$/, "") : "";
    if (parent) h += '<div class="chips"><button class="chip rule" data-rule="' + parent + '">Whole rule ' + parent + "</button></div>";
    if (id.length > 3) { const up = id.slice(0, 3); h += '<div class="chips"><button class="chip rule" data-rule="' + up + '">Section ' + up + (CR.rules[up] ? " · " + esc(CR.rules[up].t) : "") + "</button></div>"; }
    return h;
  }

  function settingsView() {
    const s = Scry.state;
    return '<div class="panel toggle"><div><b>Card images</b><div class="d">Pictures load from Scryfall on this device. Card text always comes from this app\'s own data.</div></div><button class="switch ' + (s.enabled ? "on" : "") + '" data-act="images" aria-label="Card images"></button></div>' +
      '<div class="panel item" style="margin-top:10px"><b>Scryfall connection</b><div class="d" id="testout">' + (s.failed ? "Last attempt failed: " + esc(s.lastError) : "Not tested yet.") + '</div><div class="chips"><button class="btn small" data-act="test">Test connection</button></div><div id="testimg"></div></div>' +
      '<section class="block"><h2>About</h2><div class="panel item">MTGSME is a pocket Commander rules tool. Card text, rulings and rules come from the open-source mtg.wtf data (github.com/taw/magic-search-engine), built into this site; the rules are effective ' + esc(CR.effective) + ". Known combos come from Commander Spellbook (commanderspellbook.com)." + (DATA_DATE ? " Card data is from mtg.wtf as of " + esc(DATA_DATE) + ", and is checked for updates daily." : "") + "<br><br>" +
      '<b>Limits.</b> The Interact tab reads card wording with fixed patterns. It is a fast first pass, not a judge, so check the card text it shows. Commander legality is approximate. Magic: The Gathering belongs to Wizards of the Coast.<br><br>Source: github.com/cpt-jason-burke/mtgsme</div></section>';
  }
  async function runTest() {
    const out = $("#testout"); if (!out) return;
    out.textContent = "Testing…";
    try {
      const r = await Scry.test();
      out.innerHTML = '<span style="color:var(--good)">Connected.</span> Scryfall answered in ' + r.ms + " ms.";
      if (r.img) $("#testimg").innerHTML = '<img alt="Sol Ring" src="' + esc(r.img.small) + '" style="width:120px;border-radius:6px;margin-top:8px">';
    } catch (e) { out.innerHTML = '<span style="color:var(--bad)">Could not reach Scryfall.</span> ' + esc(e.message || e) + ". Text features still work; only pictures are affected."; }
  }

  // ---------- search ----------
  function rowHTML(c, extra, why, skipGc) {
    return '<div class="panel row" data-card="' + esc(c.n) + '"><div class="thumb" style="--cc:' + artColor(c) + '" data-img="' + esc(c.n) + '" data-kind="art" data-zoom="' + esc(c.n) + '"></div><div class="body"><h4>' + esc(c.n) + " " + (c.m ? mana(c.m) : "") + flags(c, skipGc) + '</h4><div class="ty">' + esc(c.t) + (c.pt ? " · " + esc(c.pt) : "") + "</div>" + (why ? '<div class="why">' + esc(why) + "</div>" : "") + '<div class="tx">' + mana(c.o).replace(/\n/g, " · ") + "</div></div>" + (extra || "") + "</div>";
  }
  // Themes span several keywords or plain wording.
  const THEMES = {
    poison: ["Poison counters", (c) => (c.k || []).some((k) => /^(infect|toxic|poisonous)$/.test(k)) || /poison counter/i.test(c.o)],
    counters: ["+1/+1 counters", (c) => /\+1\/\+1 counter/i.test(c.o)],
    tokens: ["Tokens", (c) => /\bcreate[^.]*\btokens?\b/i.test(c.o)],
    lands: ["Lands matter", (c) => (c.k || []).includes("landfall") || /\bwhenever (?:a|one or more) lands?\b|play an additional land|land cards? (?:from your graveyard )?onto the battlefield/i.test(c.o)],
    sacrifice: ["Sacrifice", (c) => /\bsacrifices? (?:a|an|another|one or more)\b/i.test(c.o)],
    graveyard: ["Graveyard", (c) => /\bfrom (?:your|a|their) graveyard\b/i.test(c.o)],
    lifegain: ["Life gain", (c) => /\b(?:you )?gains? (?:\d+|x|that much)?\s*life\b|whenever you gain life/i.test(c.o) || (c.k || []).includes("lifelink")],
    draw: ["Card draw", (c) => /\bdraws? (?:a|two|three|four|x|that many) cards?\b/i.test(c.o)],
    spells: ["Instants & sorceries", (c) => /\binstant or sorcery\b/i.test(c.o)],
    blink: ["Blink", (c) => /\bexile [^.]*\bthen return\b|\breturn (?:it|that card|them|those cards) to the battlefield\b/i.test(c.o)],
    voltron: ["Equipment & auras", (c) => /\b(?:equipped|enchanted) creature\b/i.test(c.o)],
    wheels: ["Wheels & discard", (c) => /\beach player discards their hand\b|\bdiscards? (?:their|your) hand\b/i.test(c.o)],
  };
  const KW_GROUPS = {
    Evasion: ["flying", "menace", "trample", "shadow", "horsemanship", "fear", "intimidate", "skulk", "forestwalk", "islandwalk", "swampwalk", "mountainwalk", "plainswalk", "landwalk"],
    Combat: ["first strike", "double strike", "deathtouch", "vigilance", "lifelink", "reach", "haste", "defender", "flanking", "bushido", "exalted", "battle cry", "annihilator", "myriad", "melee", "provoke", "afflict"],
    Protection: ["hexproof", "shroud", "ward", "protection", "indestructible", "regenerate"],
    "Poison & counters": ["infect", "toxic", "poisonous", "proliferate", "wither", "persist", "undying", "modular", "evolve", "adapt", "bolster", "outlast", "graft", "fabricate", "training", "mentor", "backup"],
    Graveyard: ["flashback", "unearth", "escape", "dredge", "delve", "embalm", "eternalize", "jump-start", "aftermath", "retrace", "disturb", "scavenge", "encore", "mill", "surveil"],
    Casting: ["flash", "cycling", "kicker", "multikicker", "convoke", "affinity", "cascade", "storm", "madness", "suspend", "foretell", "evoke", "emerge", "overload", "miracle", "prowess", "discover", "plot", "spree"],
    Lands: ["landfall", "earthbend", "domain", "landcycling"],
    "Tokens & bodies": ["changeling", "populate", "investigate", "amass", "incubate", "partner"],
  };
  const KW = new Map();   // keyword -> count
  const title = (s) => s.replace(/\b\w/g, (m) => m.toUpperCase());
  function initSearch() {
    for (const c of CARDS) for (const k of c.k || []) KW.set(k, (KW.get(k) || 0) + 1);
    const types = ["Creature", "Instant", "Sorcery", "Artifact", "Enchantment", "Planeswalker", "Land", "Battle", "Legendary"];
    const kws = [...KW.entries()].sort((a, b) => a[0].localeCompare(b[0]));
    $("#filters").innerHTML = ["W", "U", "B", "R", "G", "C"].map((c) => '<button class="chip" data-ci="' + c + '" aria-label="' + c + '"><i class="ms ' + c + '">' + c + "</i></button>").join("") +
      '<select class="sel" id="type"><option value="">Any type</option>' + types.map((t) => "<option>" + t + "</option>").join("") + "</select>" +
      '<select class="sel" id="kwsel"><option value="">Any keyword</option>' + kws.map(([k, n]) => '<option value="' + esc(k) + '">' + esc(title(k)) + " (" + n.toLocaleString() + ")</option>").join("") + "</select>" +
      '<select class="sel" id="themesel"><option value="">Any theme</option>' + Object.entries(THEMES).map(([k, v]) => '<option value="' + k + '">' + esc(v[0]) + "</option>").join("") + "</select>" +
      '<button class="chip" id="legal">Commander legal</button><button class="chip" id="gc">Game Changer</button><button class="chip" id="gclist">Game Changer list</button><button class="chip" id="kwbrowse">Browse keywords</button>';
    let timer;
    $("#q").addEventListener("input", () => { clearTimeout(timer); timer = setTimeout(() => { state.shown = 50; renderResults(); }, 160); });
    $("#q").addEventListener("keydown", (e) => { if (e.key === "Enter") $("#q").blur(); });
    $("#filtbtn").addEventListener("click", () => $("#filters").classList.toggle("hidden"));
    $("#filters").addEventListener("click", (e) => {
      const b = e.target.closest("button"); if (!b) return;
      if (b.id === "kwbrowse") return openSheet({ type: "keywords" });
      if (b.id === "gclist") return openSheet(newGcList());
      if (b.dataset.ci) { const c = b.dataset.ci; state.ci.has(c) ? state.ci.delete(c) : state.ci.add(c); b.classList.toggle("on"); }
      if (b.id === "legal") { state.legal = !state.legal; b.classList.toggle("on", state.legal); }
      if (b.id === "gc") { state.gc = !state.gc; b.classList.toggle("on", state.gc); }
      state.shown = 50; renderResults();
    });
    $("#type").addEventListener("change", (e) => { state.type = e.target.value; state.shown = 50; renderResults(); });
    $("#kwsel").addEventListener("change", (e) => { setKeyword(e.target.value); });
    $("#themesel").addEventListener("change", (e) => { state.theme = e.target.value; state.shown = 50; renderResults(); });
    $("#results").addEventListener("click", (e) => {
      if (e.target.closest("[data-more]")) { state.shown += 50; return renderResults(); }
      if (e.target.closest("[data-sxhub]")) return openSXHub();
      const sx = e.target.closest("[data-sxdate]"); if (sx) return sx.dataset.sxlisted === "1" ? ensureSets().then(() => openSheet({ type: "sld", year: sx.dataset.sxdate })) : openSXHub();
      const hs = e.target.closest("[data-hset]"); if (hs) { ensureSets().then(() => openSheet({ type: "set", code: hs.dataset.hset })); return; }
      const sp = e.target.closest("[data-spoil]"); if (sp) { const c = card(sp.dataset.spoil); if (c) openSheet({ type: "card", card: c }); else if (sp.dataset.url) lightbox(sp.dataset.url, sp.dataset.url, sp.dataset.spoil, sp.dataset.sset); return; }
      const nt = e.target.closest("[data-ntab]"); if (nt) { HOME.tab = nt.dataset.ntab; return renderHome(); }
      if (e.target.closest("[data-leaks]")) { HOME.leaks = !HOME.leaks; return renderHome(); }
      const r = e.target.closest("[data-rule]"); if (r) return openSheet({ type: "rule", rule: r.dataset.rule });
      const d = e.target.closest("[data-card]"); if (d) openSheet({ type: "card", card: card(d.dataset.card) });
    });
  }
  function filterLabel() {
    const n = state.ci.size + (state.type ? 1 : 0) + (state.kw ? 1 : 0) + (state.theme ? 1 : 0) + (state.legal ? 1 : 0) + (state.gc ? 1 : 0);
    $("#filtbtn").textContent = n ? "Filters · " + n : "Filters";
    $("#filtbtn").classList.toggle("on", !!n);
  }
  function setKeyword(k) { state.kw = k; $("#kwsel").value = k; state.shown = 50; renderResults(); }
  function setTheme(k) { state.theme = k; $("#themesel").value = k; state.shown = 50; renderResults(); }
  // Text search plus kw:flying and theme:poison (use quotes or _ for spaces: kw:"first strike", kw:first_strike).
  function parseQuery(q) {
    const opt = {};
    q = q.replace(/\b(kw|keyword|theme):(?:"([^"]+)"|(\S+))/gi, (m, key, a, b) => { const v = (a || b).replace(/_/g, " ").toLowerCase(); if (/^theme$/i.test(key)) opt.theme = v; else opt.kw = v; return " "; });
    return { text: q, ...opt };
  }
  function filterCards(q, opt) {
    const pq = parseQuery(q);
    const kw = pq.kw || opt.kw, theme = THEMES[pq.theme || opt.theme];
    const terms = pq.text.toLowerCase().split(/\s+/).filter(Boolean);
    const inc = terms.filter((t) => !t.startsWith("-")), exc = terms.filter((t) => t.startsWith("-") && t.length > 1).map((t) => t.slice(1));
    const out = [];
    for (let i = 0; i < CARDS.length; i++) {
      const c = CARDS[i];
      if (opt.legal && c.s) continue;
      if (opt.gc && !c.g) continue;
      if (opt.type && !c.t.includes(opt.type)) continue;
      if (kw && !(c.k || []).includes(kw)) continue;
      if (theme && !theme[1](c)) continue;
      if (opt.ci && opt.ci.size) {
        const colors = [...opt.ci].filter((x) => x !== "C");
        if (!colors.length) { if (c.ci !== "") continue; } else if ([...c.ci].some((ch) => !opt.ci.has(ch))) continue;
      }
      if (opt.within != null && [...c.ci].some((ch) => !opt.within.includes(ch))) continue;
      const h = hay[i];
      if (inc.some((t) => !h.includes(t)) || exc.some((t) => h.includes(t))) continue;
      out.push(c);
    }
    const qq = inc.join(" ");
    if (qq) out.sort((a, b) => rank(a, qq) - rank(b, qq));
    return out;
  }
  function rank(c, q) { const n = c.n.toLowerCase(); return n === q ? 0 : n.startsWith(q) ? 1 : n.includes(q) ? 2 : 3; }
  // The rules definition of a keyword, shown above its cards.
  function kwBox(k) {
    const num = CR.kw[k];
    if (!num) return '<div class="panel kwbox"><b>' + esc(title(k)) + '</b><div class="d">An ability word or keyword without its own rule. It has no rules meaning by itself; read each card.</div></div>';
    const sub = CR.order.find((n) => n.startsWith(num) && /^[a-z]$/.test(n.slice(num.length)));
    return '<div class="panel kwbox"><b>' + esc(title(k)) + "</b> " + ruleChip(num) + '<div class="d" style="margin-top:6px">' + linkRules(esc(sub ? CR.rules[sub].t : CR.rules[num].t)) + "</div></div>";
  }
  function renderResults() {
    const q = $("#q").value.trim();
    const el = $("#results");
    const pq = parseQuery(q);
    if (!q && !state.ci.size && !state.type && !state.gc && !state.kw && !state.theme) {
      $("#count").textContent = "";
      filterLabel();
      renderHome();
      return;
    }
    HOME.shown = false;
    const out = filterCards(q, state);
    const kw = pq.kw || state.kw;
    filterLabel();
    $("#count").textContent = out.length.toLocaleString() + " card" + (out.length === 1 ? "" : "s");
    el.innerHTML = (kw ? kwBox(kw) : "") + out.slice(0, state.shown).map((c) => rowHTML(c)).join("") + (out.length > state.shown ? '<div class="chips"><button class="btn" data-more>Show more</button></div>' : "");
    hydrate(el);
    saveNav();
  }
  function keywordsView() {
    let h = '<div class="d" style="margin-bottom:6px">Tap a keyword to see every card that has it, with its rules definition. A keyword filter only finds cards that have the keyword, not cards that just mention it.</div>';
    h += '<section class="block"><h2>Themes</h2><div class="chips" style="padding-top:0">' + Object.entries(THEMES).map(([k, v]) => '<button class="chip" data-act="theme" data-v="' + k + '">' + esc(v[0]) + "</button>").join("") + "</div></section>";
    for (const [g, list] of Object.entries(KW_GROUPS)) {
      const have = list.filter((k) => KW.has(k));
      if (have.length) h += '<section class="block"><h2>' + esc(g) + '</h2><div class="chips" style="padding-top:0">' + have.map((k) => '<button class="chip" data-act="kw" data-v="' + esc(k) + '">' + esc(title(k)) + ' <span style="color:var(--mute)">' + KW.get(k).toLocaleString() + "</span></button>").join("") + "</div></section>";
    }
    h += '<section class="block"><h2>All keywords A–Z</h2><div class="chips" style="padding-top:0">' + [...KW.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([k, n]) => '<button class="chip" data-act="kw" data-v="' + esc(k) + '">' + esc(title(k)) + ' <span style="color:var(--mute)">' + n.toLocaleString() + "</span></button>").join("") + "</div></section>";
    return h;
  }

  // ---------- Game Changers: every card the card data flags as one, as a list of its own (Search > Filters > Game Changer list) ----------
  // The flag comes from the card data (c.g); the app doesn't judge power itself. Colors mean "has all of these" and C means colorless, as in the precon picker.
  const newGcList = () => ({ type: "gamechangers", ci: "", sort: "name" });
  function gcView(v) {
    const all = MTGDeck.gameChangers(CARDS), rows = MTGDeck.gameChangers(all, v);
    const dk = state.deck, companions = (dk && dk.companions) || [];
    const hasDeck = !!(dk && (dk.cards.length || dk.commanders.length || companions.length));
    const mine = new Set(hasDeck ? dk.cards.map((x) => x.n).concat(dk.commanders || [], companions) : []);
    let h = '<div class="d" style="margin-bottom:8px">' + all.length + " cards are marked Game Changer in the card data. Tap a card for its page.</div>" +
      '<div class="chips" style="padding-top:0">' + "WUBRGC".split("").map((x) => '<button class="chip' + (v.ci.includes(x) ? " on" : "") + '" data-act="glci" data-v="' + x + '" aria-pressed="' + v.ci.includes(x) + '" aria-label="Color ' + x + '">' + mana("{" + x + "}") + "</button>").join("") +
      '<select class="sel" data-act="glsort" aria-label="Sort">' + [["name", "Sort: Name"], ["mv", "Sort: Mana value"], ["color", "Sort: Color"]].map(([k, l]) => '<option value="' + k + '"' + (v.sort === k ? " selected" : "") + ">" + l + "</option>").join("") + "</select></div>" +
      '<div class="d" style="margin:8px 2px 6px;font-size:12.5px">' + rows.length + " card" + (rows.length === 1 ? "" : "s") + (v.ci ? (v.ci === "C" ? ", colorless" : ", with these colors") : "") + (hasDeck ? " · <b>" + all.filter((c) => mine.has(c.n)).length + "</b> of all " + all.length + " in your deck" : "") + "</div>";
    h += rows.length ? rows.map((c) => rowHTML(c, mine.has(c.n) ? '<span class="badge good" style="align-self:center;margin:0">In your deck</span>' : "", "", true)).join("") : '<div class="empty">No Game Changer has these colors. Clear a color.</div>';
    return h;
  }

  // ---------- homepage: Search before anything is typed ----------
  const HOME = { sets: null, events: null, news: null, announced: null, spoilers: null, leaks: false, tab: "wizards", timer: null, shown: false };
  const shortDate = (d) => { const x = new Date(d + "T00:00:00"); return x.toLocaleDateString(undefined, { month: "short", day: "numeric", year: x.getFullYear() === new Date().getFullYear() ? undefined : "numeric" }); };
  async function loadHome() {
    const get = (f) => fetch("data/" + f + DATA_V).then((x) => (x.ok ? x.json() : null)).catch(() => null);
    [HOME.sets, HOME.events, HOME.news, HOME.announced] = await Promise.all([get("sets.json"), get("events.json"), get("news.json"), get("announced.json")]);
    if (HOME.shown) renderHome();
    const top = stack[stack.length - 1]; if (top && top.type === "slhub") drawSheet();   // a restored Secret Lair page was waiting for the news
    loadSpoilers();
  }
  // Newest previews from upcoming sets, live from Scryfall (which lists official previews, not leaks).
  async function loadSpoilers() {
    if (!Scry.state.enabled) { HOME.spoilers = []; return; }
    try {
      const r = await fetch("https://api.scryfall.com/cards/search?order=spoiled&dir=desc&unique=cards&q=" + encodeURIComponent("date>" + TODAY + " game:paper"), { headers: { Accept: "application/json" } });
      if (!r.ok) throw new Error("Scryfall answered " + r.status);
      const j = await r.json();
      HOME.spoilers = j.data.slice(0, 30).map((c) => ({ n: c.name.split(" // ")[0], set: c.set_name, img: c.image_uris || (c.card_faces && c.card_faces[0].image_uris) || null }));
    } catch (e) { HOME.spoilers = []; }
    if (HOME.shown) renderHome();
  }
  // ---------- next-set spotlight: a fixed banner under the countdown for the next set to release ----------
  // It always shows the soonest release date's main set (groups[0] in renderHome) and moves on by itself once that date passes. The fan is the set's
  // rarest revealed cards, live from Scryfall like the preview strip; without it (pictures off, Scryfall down) the banner is text only.
  const SPOT = { cards: {}, tried: {} };   // by set code
  const SPOT_RANK = { mythic: 0, rare: 1, uncommon: 2, common: 3 };
  async function loadSpot(code) {
    if (!Scry.state.enabled) return;   // checked first, so turning pictures on later isn't held back by the five-minute pause
    if (SPOT.tried[code] && Date.now() - SPOT.tried[code] < 300000) return;   // at most one try per set every five minutes
    SPOT.tried[code] = Date.now();
    const before = JSON.stringify(SPOT.cards[code] || []);
    try {
      const r = await fetch("https://api.scryfall.com/cards/search?order=spoiled&dir=desc&unique=cards&q=" + encodeURIComponent("set:" + code), { headers: { Accept: "application/json" } });
      if (!r.ok) throw new Error("Scryfall answered " + r.status);
      const j = await r.json();
      SPOT.cards[code] = j.data.map((c, n) => ({ n, rar: SPOT_RANK[c.rarity] ?? 4, img: ((c.image_uris || (c.card_faces && c.card_faces[0].image_uris)) || {}).small || "" }))
        .filter((c) => c.img).sort((a, b) => a.rar - b.rar || a.n - b.n).slice(0, 7);
    } catch (e) { SPOT.cards[code] = SPOT.cards[code] || []; }
    if (HOME.shown && JSON.stringify(SPOT.cards[code]) !== before) renderHome();   // redraw only when the fan changed, so a failed try doesn't reset the carousel
  }
  function spotBanner(g) {
    if (!g) return "";
    if (!g.sets.length) {   // announced by Wizards, no cards in the data yet: the description and a link to the announcement
      const a = g.ann[0];
      return '<a class="cdban hlban spot" href="' + esc(a.link) + '" target="_blank" rel="noopener"><div class="cdname"><small>Set spotlight \u00B7 ' + esc(shortDate(g.d)) + "</small><b>" + g.ann.map((x) => esc(x.name)).join(" + ") + "</b></div>" +
        '<div class="spotabout">' + esc(g.ann.map((x) => x.about).join(" \u00B7 ")) + '</div><div class="cdfoot">No cards revealed yet \u00B7 tap for the announcement</div></a>';
    }
    const main = g.sets.find((x) => x.k === "main") || g.sets.find((x) => x.k !== "other") || g.sets[0], more = g.sets.filter((x) => x !== main && x.k !== "other");
    loadSpot(main.c);
    const cards = SPOT.cards[main.c] || [], mid = (cards.length - 1) / 2;
    const fan = cards.length ? '<div class="hlfan" aria-hidden="true">' + cards.map((c, i) => '<i style="--r:' + (i - mid) * 5 + "deg;--y:" + Math.abs(i - mid) * 4 + "px;background-image:url(&quot;" + esc(c.img) + '&quot;)"></i>').join("") + "</div>" : "";
    return '<div class="cdban hlban spot" data-hset="' + esc(main.c) + '"><div class="cdname"><small>Set spotlight \u00B7 ' + esc(shortDate(g.d)) + "</small><b>" + esc(main.n) + "</b></div>" +
      (more.length ? '<div class="spotabout">With ' + more.map((x) => esc(x.n)).join(" + ") + "</div>" : "") + fan +
      '<div class="cdfoot">' + g.sets.reduce((a, x) => a + x.t, 0) + " cards revealed so far \u00B7 tap to browse the set</div></div>";
  }
  function countdown(d) {
    const ms = new Date(d + "T00:00:00") - Date.now();
    if (ms <= 0) return "<b>Out now</b>";
    const s = Math.floor(ms / 1000), dd = Math.floor(s / 86400), hh = Math.floor((s % 86400) / 3600), mm = Math.floor((s % 3600) / 60), ss = s % 60;
    const seg = (v, l) => "<span><b>" + String(v).padStart(2, "0") + "</b><i>" + l + "</i></span>";
    return seg(dd, "days") + seg(hh, "hrs") + seg(mm, "min") + seg(ss, "sec");
  }
  function tickHome() {
    const els = document.querySelectorAll("[data-cd]");
    if (!els.length) { clearInterval(HOME.timer); HOME.timer = null; return; }
    els.forEach((el) => (el.innerHTML = countdown(el.dataset.cd)));
  }
  function renderHome() {
    HOME.shown = true;
    const el = $("#results");
    const up = (HOME.sets || []).filter((s) => !s.h && s.d > TODAY).sort((a, b) => (a.d < b.d ? -1 : a.d > b.d ? 1 : 0));
    const groups = [];
    for (const s of up) { let g = groups.find((x) => x.d === s.d); if (!g) groups.push((g = { d: s.d, sets: [] })); g.sets.push(s); }
    // announced sets with no cards in the data yet get their own banner, until a matching set appears
    const names = (HOME.sets || []).map((s) => s.n.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, ""));
    for (const a of (HOME.announced && HOME.announced.sets) || []) {
      if (a.date <= TODAY) continue;
      const inData = a.match.some((m) => names.some((n) => n.includes(m.normalize("NFD").replace(/[\u0300-\u036f]/g, ""))));
      if (inData) continue;
      let g = groups.find((x) => x.d === a.date);
      if (!g) groups.push((g = { d: a.date, sets: [] }));
      (g.ann = g.ann || []).push(a);
    }
    groups.sort((a, b) => (a.d < b.d ? -1 : a.d > b.d ? 1 : 0));
    const rankK = { main: 0, commander: 2 };
    groups.forEach((g) => g.sets.sort((a, b) => (rankK[a.k] ?? 1) - (rankK[b.k] ?? 1)));
    let h = "";
    // one countdown banner per upcoming release date
    if (groups.length) {
      h += '<div class="cdcar" id="cdcar">' + groups.map((g) => {
        if (!g.sets.length) return '<a class="cdban ann" href="' + esc(g.ann[0].link) + '" target="_blank" rel="noopener"><div class="cdtop"><div class="sym"><span class="symcode">NEW</span></div><div class="cdname"><small>Announced \u00B7 ' + esc(shortDate(g.d)) + "</small><b>" + g.ann.map((a) => esc(a.name)).join(" + ") + "</b></div></div>" +
          '<div class="cdclock" data-cd="' + g.d + '">' + countdown(g.d) + '</div><div class="cdfoot">' + esc(g.ann.map((a) => a.about).join(" \u00B7 ")) + " \u00B7 no cards revealed yet \u00B7 tap for the announcement</div></a>";
        const main = g.sets.find((s) => s.k === "main") || g.sets[0];
        return '<div class="cdban" data-hset="' + esc(main.c) + '"><div class="cdtop">' + g.sets.map((s) => symbol(s.c)).join("") + '<div class="cdname"><small>Next release · ' + esc(shortDate(g.d)) + "</small><b>" + g.sets.map((s) => esc(s.n)).join(" + ") + "</b></div></div>" +
          '<div class="cdclock" data-cd="' + g.d + '">' + countdown(g.d) + '</div><div class="cdfoot">' + g.sets.reduce((a, s) => a + s.t, 0) + " cards revealed so far · tap to browse</div></div>";
      }).join("") + "</div>" + (groups.length > 1 ? '<div class="dots cddots">' + groups.map((_, i) => "<i" + (i ? "" : ' class="on"') + "></i>").join("") + "</div>" : "");
    }
    h += spotBanner(groups.find((g) => !g.sets.length || g.sets.some((x) => x.k !== "other")));   // the next real release, not a lone token or promo set
    h += sxHome();
    // newly revealed cards
    h += '<section class="block"><h2>Newly revealed</h2>';
    if (HOME.spoilers === null) h += '<div class="d">Loading the latest previews…</div>';
    else if (!HOME.spoilers.length) h += '<div class="d">' + (Scry.state.enabled ? "No previews of upcoming cards right now. They appear here during preview season." : "Turn on card images in Settings to see previews.") + "</div>";
    else h += '<div class="sprow">' + HOME.spoilers.map((c) => '<div class="sptile" data-spoil="' + esc(c.n) + '" data-url="' + esc(c.img ? c.img.large : "") + '" data-sset="' + esc(c.set) + '"><div class="im" style="background-image:url(&quot;' + esc(c.img ? c.img.normal : "") + '&quot;)"></div><span>' + esc(c.set) + "</span></div>").join("") + "</div>";
    h += "</section>";
    // chart: revealed so far per upcoming set
    if (up.length) {
      const max = Math.max(...up.map((s) => Math.max(s.t, s.bs || 0)), 1);
      h += '<section class="block"><h2>Cards revealed so far</h2><div class="panel item hchart" role="table" aria-label="Cards revealed per upcoming set">' + up.slice(0, 8).map((s) =>
        '<div class="hbar" role="row" data-hset="' + esc(s.c) + '" title="' + esc(s.n) + ": " + s.t + " cards revealed" + (s.bs ? " of about " + s.bs + " in the main set" : "") + '"><span class="hl" role="cell">' + esc(s.n) + '</span><span class="ht"><i style="width:' + Math.max(1.5, (s.t / max) * 100) + '%"></i>' + (s.bs ? '<u style="left:' + (s.bs / max) * 100 + '%"></u>' : "") + '</span><b role="cell">' + s.t + (s.bs ? '<small> / ' + s.bs + "</small>" : "") + "</b></div>").join("") +
        '<div class="d" style="font-size:12px;margin-top:6px">Bars show cards in our data for each set; the tick marks the announced main-set size where known.</div></div></section>';
    }
    // events
    const ev = ((HOME.events && HOME.events.events) || []).filter((e) => e.end >= TODAY).slice(0, 4);
    h += '<section class="block"><h2>Events</h2>' + ev.map((e) => {
      const days = Math.ceil((new Date(e.start + "T00:00:00") - Date.now()) / 86400000);
      const when = e.start <= TODAY ? "Happening now" : days === 1 ? "Tomorrow" : "In " + days + " days";
      return '<a class="panel row evrow" href="' + esc(e.link) + '" target="_blank" rel="noopener"><div class="evdate"><b>' + esc(new Date(e.start + "T00:00:00").getDate()) + "</b><span>" + esc(new Date(e.start + "T00:00:00").toLocaleDateString(undefined, { month: "short" })) + '</span></div><div class="body"><h4>' + esc(e.name) + '</h4><div class="ty">' + esc(e.place) + " · " + esc(shortDate(e.start)) + "–" + esc(shortDate(e.end)) + '</div><div class="why">' + when + "</div></div></a>";
    }).join("") + '<a class="btn" href="https://locator.wizards.com" target="_blank" rel="noopener" style="display:inline-block;margin-top:4px;text-decoration:none">Find local events &amp; prereleases ↗</a></section>';
    // news
    const src = (HOME.news && HOME.news.sources) || {};
    const tabs = [["wizards", "Wizards"], ["edhrec", "EDHREC"], ["reddit", "Community"]];
    h += '<section class="block"><h2>News</h2><div class="chips" style="padding-top:0">' + tabs.map(([k, l]) => '<button class="chip' + (HOME.tab === k ? " on" : "") + '" data-ntab="' + k + '">' + l + "</button>").join("") +
      (HOME.tab === "reddit" ? '<button class="chip' + (HOME.leaks ? " on" : "") + '" data-leaks>' + (HOME.leaks ? "Showing leaks" : "Leaks hidden") + "</button>" : "") + "</div>";
    let s = src[HOME.tab];
    // The refresh job can't always reach Reddit (it was refused from mid-November on), so unless the job's copy is healthy, ask Reddit from this device.
    if (HOME.tab === "reddit") {
      if (HOME.reddit && HOME.reddit.ok) s = HOME.reddit;
      else if (!(s && s.ok && s.items && s.items.length) && !HOME.redditTried) loadRedditHere();
    }
    let items = ((s && s.items) || []).slice();
    if (HOME.tab === "reddit") { if (!HOME.leaks) items = items.filter((i) => !i.leak); }
    else items.sort(byDateDesc);
    if (!HOME.news) h += '<div class="d">News loads with the next data refresh.</div>';
    else if (HOME.tab === "reddit" && HOME.redditBusy && !items.length) h += '<div class="d">Asking Reddit…</div>';
    else if (!items.length) h += '<div class="d">' + (HOME.tab === "reddit" ? "Reddit isn\u2019t answering right now, so there are no community headlines. The app asks again each time you open this page." : "No headlines from this source right now" + (s && s.error ? " (" + esc(s.error.replace(/\s*\(last worked.*$/, "").split(":")[0]) + ")" : "") + ".") + "</div>";
    else {
      if (s && s.ok === false) h += '<div class="d" style="font-size:12.5px;margin:0 0 8px">Couldn\u2019t refresh this source just now' + (s.at ? ". It last worked " + esc(ago(s.at)) : "; these may be out of date") + ".</div>";
      h += items.slice(0, 12).map(newsRow).join("");
    }
    if (HOME.news && HOME.news.built) h += '<div class="d" style="font-size:12px;margin-top:8px;opacity:.7">Headlines last updated ' + esc(ago(HOME.news.built)) + " (the app looks again every 6 hours). Tap one to read it on the source's site.</div>";
    h += "</section>";
    el.innerHTML = h;
    const car = $("#cdcar");
    if (car) car.addEventListener("scroll", () => { const i = Math.round(car.scrollLeft / car.clientWidth); document.querySelectorAll(".cddots i").forEach((d, j) => d.classList.toggle("on", i === j)); }, { passive: true });
    if (!HOME.timer) HOME.timer = setInterval(tickHome, 1000);
  }
  // If the refresh job could not reach Reddit, ask from this device instead.
  async function loadRedditHere() {
    HOME.redditTried = true; HOME.redditBusy = true;
    try {
      const r = await fetch("https://www.reddit.com/r/magicTCG/hot.json?limit=40&raw_json=1");
      if (!r.ok) throw new Error("Reddit answered " + r.status);
      const j = await r.json();
      const items = j.data.children.map((c) => c.data).filter((p) => !p.stickied).slice(0, 25).map((p) => {
        const flair = p.link_flair_text || "";
        return { title: p.title, link: "https://www.reddit.com" + p.permalink, date: new Date(p.created_utc * 1000).toISOString(), source: "r/magicTCG", flair,
          leak: /leak/i.test(flair) || /leak/i.test((p.title || "").slice(0, 40)), comments: p.num_comments, img: /^https?:/.test(p.thumbnail || "") ? p.thumbnail : "" };
      });
      HOME.reddit = { ok: true, items, error: "" };
    } catch (e) { HOME.reddit = { ok: false, items: [], error: String(e.message || e) }; }
    HOME.redditBusy = false;
    if (HOME.shown && HOME.tab === "reddit") renderHome();
  }
  function ago(t) {
    const m = Math.round((Date.now() - new Date(t)) / 60000);
    if (isNaN(m)) return "";
    if (m >= 45 * 1440) return new Date(t).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
    return m < 60 ? Math.max(1, m) + " min ago" : m < 1440 ? Math.round(m / 60) + " h ago" : Math.round(m / 1440) + " d ago";
  }
  const byDateDesc = (a, b) => (b.date || "").localeCompare(a.date || "");
  // One headline row (home News, and the Secret Lair news lists).
  const newsRow = (i) => '<a class="panel row newsrow" href="' + esc(i.link) + '" target="_blank" rel="noopener">' + (i.img ? '<div class="thumb" style="background-image:url(&quot;' + esc(i.img) + '&quot;)"></div>' : "") + '<div class="body"><h4>' + esc(i.title) + '</h4><div class="ty">' + esc(i.source) + (i.cat ? " · " + esc(i.cat) : "") + (i.flair ? " · " + esc(i.flair) : "") + (i.date ? " · " + esc(ago(i.date)) : "") + (i.comments ? " · " + i.comments + " comments" : "") + "</div></div></a>";

  // ---------- Secret Lair: a block on the home page and a page of its own ----------
  // Drop names, card lists and release dates come from precons.json (mtg.wtf). That source lags on new drops and dates most older
  // drops later than they first went on sale (Star Trek: Wizards says Nov 9, mtg.wtf says Dec 16). data/secretlair.json
  // (tools/build_secretlair.py, from Scryfall) corrects those dates and lists the newest cards, so the dates here are Scryfall's.
  const SX = { slx: null, slxP: null, pre: null, busy: false, failedAt: 0 };
  const SX_FOIL = / Foil Edition$/;
  // secretlair.json is a bonus (fresh cards, corrected dates): without it the lists still work, and a failed read is tried again next time.
  const sxData = () => SX.slxP || (SX.slxP = fetch("data/secretlair.json" + DATA_V).then((x) => (x.ok ? x.json() : null)).catch(() => null).then((j) => { if (!j) SX.slxP = null; else SX.slx = j; return SX.slx; }));
  function sxFix(precons, slx) {   // put Scryfall's first-sale date on each drop it knows (the old date stays in d0)
    if (!slx || !slx.fix) return;
    for (const p of precons) {
      if (p.y !== "sld" || p.d0) continue;
      const r = (p.main || []).find((x) => x[2] === "sld"), f = r && slx.fix[r[3]];
      if (f && f !== p.d) { p.d0 = p.d; p.d = f; }
    }
  }
  // For the home block: just the drop list, not the whole set data (the page that opens from it loads that).
  async function loadSX() {
    if (SX.busy || SX.pre) return;
    SX.busy = true;
    const pc = await fetch("data/precons.json" + DATA_V).then((x) => (x.ok ? x.json() : null)).catch(() => null);
    await sxData();
    if (pc) { SX.pre = pc.d || pc; sxFix(SX.pre, SX.slx); } else { SX.failedAt = Date.now(); setTimeout(() => { if (!SX.pre && HOME.shown) renderHome(); }, 61000); }
    SX.busy = false;
    if (HOME.shown) renderHome();
  }
  // Drops grouped by release date, newest first. A "Foil Edition" twin is folded into its drop. Cards Scryfall has that no drop lists yet go in g.cards.
  // A Wizards announcement that gives an on-sale date (item.launch, read from the article by tools/fetch_news.py) goes in g.news: it names a date
  // whose cards aren't listed yet, and an announced date still ahead (or from the last 3 days, when the drop has just launched and its cards aren't listed yet) gets a group of its own.
  function sxGroups(precons, slx, news) {
    const by = new Map(), known = new Set();
    const grp = (d) => { if (!by.has(d)) by.set(d, { d, drops: [], cards: [], news: [] }); return by.get(d); };
    for (const p of precons) {
      if (p.y !== "sld") continue;
      for (const r of p.main || []) if (r[2] === "sld") { known.add(r[3]); if (/^\d+a$/.test(r[3])) known.add(r[3].slice(0, -1)); }   // the card source writes 2744a where Scryfall has 2744
      if (!SX_FOIL.test(p.n)) grp(p.d).drops.push(p);
    }
    for (const c of (slx && slx.recent) || []) if (!known.has(c[1]) && c[2] <= sxCut(-60)) grp(c[2]).cards.push(c);   // a card dated months ahead is probably a placeholder date: wait until it is close
    for (const i of news || []) if (i.launch && (by.has(i.launch) || (i.launch >= sxCut(3) && (i.date || "").slice(0, 10) >= sxCut(120)))) grp(i.launch).news.push(i);   // an announced date still ahead only counts while the announcement is recent
    return [...by.values()].sort((a, b) => (a.d < b.d ? 1 : a.d > b.d ? -1 : 0));
  }
  const sxCut = (days) => new Date(Date.now() - days * 864e5).toISOString().slice(0, 10);
  const sxStore = () => { const s = HOME.news && HOME.news.sources && HOME.news.sources.store; return (s && s.items) || []; };
  const sxSlug = (t) => " " + String(t || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, " ").trim() + " ";
  // Drops the Secret Lair store teases ("Coming Soon", no date) that nothing else covers yet. A teaser goes away once its drop is in our list, or once
  // a Wizards article gives it an on-sale date (it then has a dated row of its own, or is already on sale). One that only has an article without a
  // date keeps its row and links to that article.
  function sxTeasers(precons, news, store) {
    const names = precons.filter((p) => p.y === "sld").map((p) => sxSlug(p.n));
    return (store || []).filter((t) => !t.seen || t.seen.slice(0, 10) >= sxCut(90)).map((t) => {   // a teaser our job has watched for months is probably a leftover
      const k = sxSlug(t.title), ok = k.trim().length >= 4;   // a very short name could match anything
      return { t, k, art: ok ? (news || []).find((i) => sxSlug(i.title).includes(k)) : null, ok };
    }).filter(({ art, k, ok }) => {
      if (ok && names.some((n) => n.includes(k))) return false;   // the drop is already in our list
      return !(art && art.launch && (art.launch <= TODAY || (art.date || "").slice(0, 10) >= sxCut(120)));   // dated by Wizards: its own row, or already on sale
    });
  }
  function sxTeaserRow({ t, art }) {
    const sub = art ? "Announced by Wizards · no on-sale date yet" : "Teased on the store" + (t.status ? " · " + t.status : "");
    return '<a class="panel row evrow sxrow" href="' + esc(art ? art.link : t.link) + '" target="_blank" rel="noopener"><div class="evdate"><b>?</b><span>TBA</span></div><div class="body"><h4>' + esc(t.title) + '</h4><div class="ty">' + esc(sub) + '</div><div class="why">Date not announced' + (t.seen ? " · spotted " + esc(ago(t.seen)) : "") + "</div></div></a>";
  }
  const sxNews = () => { const s = HOME.news && HOME.news.sources && HOME.news.sources.secretlair; return ((s && s.items) || []).filter((i) => !i.leak || HOME.leaks); };
  function sxWhen(d) {
    const n = Math.round((Date.parse(d) - Date.parse(TODAY)) / 864e5);
    return n === 0 ? "Today" : n === 1 ? "Tomorrow" : n > 1 ? "In " + n + " days" : n === -1 ? "Yesterday" : -n + " days ago";
  }
  const sxPrice = (c) => Math.max(c[3] || 0, c[4] || 0);
  function sxRow(g) {
    const dt = new Date(g.d + "T00:00:00"), names = g.drops.map((p) => p.n), n = g.cards.length, ann = g.news[0] && g.news[0].title.replace(/^Secret Lair:\s*/, "");
    const title = names.length ? names.slice(0, 2).join(" · ") + (names.length > 2 ? " + " + (names.length - 2) + " more" : "") : ann || n + " new card" + (n === 1 ? "" : "s");
    const top = g.cards.slice().sort((a, b) => sxPrice(b) - sxPrice(a)).slice(0, 3).map((c) => c[0]);
    const sub = (names.length ? names.length + " drop" + (names.length === 1 ? "" : "s") : "") + (names.length && n ? " · " : "") + (n ? (names.length ? n + " more cards" : (ann ? n + " cards" : top.join(", ") + (n > 3 ? " …" : ""))) + " not in our drop list yet" : "")
      + (!names.length && !n ? "Announced by Wizards · cards not listed yet" : "");
    return '<div class="panel row evrow sxrow" data-sxdate="' + esc(g.d) + '" data-sxlisted="' + (names.length ? 1 : 0) + '"><div class="evdate"><b>' + dt.getDate() + "</b><span>" + esc(dt.toLocaleDateString(undefined, { month: "short" })) + '</span></div><div class="body"><h4>' + esc(title) + '</h4><div class="ty">' + esc(sub) + '</div><div class="why">' + esc(sxWhen(g.d)) + "</div></div></div>";
  }
  function sxHome() {
    if (!SX.pre && !SX.busy && Date.now() - SX.failedAt > 60000) loadSX();   // after a failed read, tries again at the next redraw a minute later
    let h = '<section class="block sxhome"><h2>Secret Lair</h2>';
    if (!SX.pre) h += '<div class="d">' + (SX.failedAt ? "Couldn\u2019t load the Secret Lair drop list. It tries again shortly; the button below still works." : "Loading Secret Lair drops…") + "</div>";
    else {
      const tz = sxTeasers(SX.pre, sxNews(), sxStore()).slice(0, 2), cut = sxCut(60);
      const gs = sxGroups(SX.pre, SX.slx, sxNews()).filter((g) => g.d >= cut).slice(0, Math.max(1, 3 - tz.length));   // three rows in all, teasers first
      h += tz.map(sxTeaserRow).join("") + (gs.length ? gs.map(sxRow).join("") : tz.length ? "" : '<div class="d">No Secret Lair drops in the last two months.</div>');
    }
    const news = sxNews().slice(0, 3);
    if (news.length) h += '<div class="sxsub">Latest news</div>' + news.map(newsRow).join("");
    return h + '<button class="btn" data-sxhub>All Secret Lair drops &amp; news ›</button></section>';
  }
  const openSXHub = () => ensureSets().then(() => openSheet({ type: "slhub" }));
  function slhubView(v) {
    const D = SETS.data, gs = sxGroups(D.precons, SX.slx, sxNews()), cut = sxCut(60);
    const coming = gs.filter((g) => g.d > TODAY).reverse(), recent = gs.filter((g) => g.d <= TODAY && g.d >= cut);
    const day = (g) => '<div class="sxh"><b>' + esc(shortDate(g.d)) + "</b><span>" + esc(sxWhen(g.d)) + "</span></div>" + g.news.map(newsRow).join("") + g.drops.map(deckTile).join("") + sxNewCards(g);
    let h = '<div class="d">Dates are Scryfall’s first-sale dates. Drops it has no cards for yet (under Coming up) keep our card source’s date, which can be off. Drop names come from that source too, and it can lag a few days.</div>';
    const tz = sxTeasers(D.precons, sxNews(), sxStore());
    h += '<section class="block"><h2>Coming up</h2>' + tz.map(sxTeaserRow).join("") + (coming.length ? coming.map(day).join("") : tz.length ? "" : '<div class="d">No upcoming drops in the data yet. New ones appear here once Scryfall lists their cards, usually on launch day. Announcements show under News.</div>') + "</section>";
    h += '<section class="block"><h2>Just released</h2>' + (recent.length ? recent.map(day).join("") : '<div class="d">Nothing in the last two months.</div>') + "</section>";
    const news = sxNews(), s = HOME.news && HOME.news.sources && HOME.news.sources.secretlair;
    h += '<section class="block"><h2>News</h2>' + (!HOME.news ? '<div class="d">Loading news…</div>' : news.length ? news.slice(0, v.newsAll ? 40 : 6).map(newsRow).join("") : '<div class="d">No Secret Lair news yet.</div>');
    if (news.length > 6 && !v.newsAll) h += '<div class="chips"><button class="btn" data-act="sxnews">Show all ' + news.length + "</button></div>";
    if (s && s.ok === false) h += '<div class="d" style="font-size:12.5px">Wizards’ news archive couldn’t be reached on the last check' + (s.at ? " (last worked " + esc(ago(s.at)) + ")" : "") + ".</div>";
    h += "</section>";
    const years = new Map();
    for (const p of D.precons) if (p.y === "sld" && !SX_FOIL.test(p.n)) years.set(p.d.slice(0, 4), (years.get(p.d.slice(0, 4)) || 0) + 1);
    h += '<section class="block"><h2>Earlier drops</h2><div class="chips" style="padding-top:0">' + [...years].sort().reverse().map(([y, n]) => '<button class="chip" data-sld="' + esc(y) + '">' + esc(y) + " · " + n + "</button>").join("") + "</div>" +
      '<div class="chips"><button class="btn" data-act="sxcmd">Secret Lair Commander decks</button></div>' +
      '<div class="chips"><a class="btn" href="https://secretlair.wizards.com" target="_blank" rel="noopener" style="text-decoration:none">Official store ↗</a><a class="btn" href="https://scryfall.com/sets/sld" target="_blank" rel="noopener" style="text-decoration:none">All cards on Scryfall ↗</a></div></section>';
    return h;
  }
  // Cards Scryfall lists for a release date that none of our drops contain yet.
  function sxNewCards(g) {
    if (!g.cards.length) return "";
    const n = g.cards.length, top = g.cards.slice().sort((a, b) => sxPrice(b) - sxPrice(a) || a[1].localeCompare(b[1], undefined, { numeric: true })).slice(0, 6);
    return '<div class="panel item sxnew"><b>' + n + " card" + (n === 1 ? "" : "s") + " not in our drop list yet</b><div class=\"d\">" + top.map((c) => esc(c[0]) + (sxPrice(c) ? " ≈ " + money(sxPrice(c)) : "")).join(" · ") + (n > top.length ? " · +" + (n - top.length) + " more" : "") + "</div>" +
      '<a class="btn small" href="https://scryfall.com/search?q=' + encodeURIComponent("set:sld date=" + g.d) + '&unique=prints&order=released" target="_blank" rel="noopener" style="text-decoration:none;display:inline-block;margin-top:8px">See them on Scryfall ↗</a></div>';
  }

  // ---------- interact ----------
  const EXAMPLES = [["Elemental Teachings", "Abandoned Air Temple", "Toph, Earthbending Master"], ["Sheoldred, the Apocalypse", "Rhystic Study"], ["Nekusar, the Mindrazer", "Wheel of Fortune"]];
  function initInteract() {
    $("#pick").addEventListener("input", () => {
      const q = $("#pick").value.toLowerCase().trim();
      if (!q || q.includes("+")) { $("#sug").innerHTML = ""; return; }
      const m = CARDS.filter((c) => c.n.toLowerCase().includes(q) && !state.picked.includes(c.n)).sort((a, b) => rank(a, q) - rank(b, q)).slice(0, 7);
      $("#sug").innerHTML = m.length ? '<div class="panel sug">' + m.map((c) => '<div data-name="' + esc(c.n) + '">' + esc(c.n) + ' <span class="ty" style="color:var(--mute);font-size:13px">' + esc(c.t) + "</span></div>").join("") + "</div>" : "";
    });
    $("#sug").addEventListener("click", (e) => { const d = e.target.closest("[data-name]"); if (d) { addPicks([d.dataset.name]); $("#pick").value = ""; $("#sug").innerHTML = ""; } });
    const submit = () => {
      const raw = $("#pick").value.trim();
      if (!raw) return say("Type a card name first.", true);
      const names = [], missing = [];
      for (const part of raw.split(/\s*\+\s*|\s*;\s*|\n/).map((x) => x.trim()).filter(Boolean)) {
        const q = part.toLowerCase();
        const best = card(part) || CARDS.filter((c) => c.n.toLowerCase().includes(q)).sort((a, b) => rank(a, q) - rank(b, q))[0];
        if (best) names.push(best.n); else missing.push(part);
      }
      $("#pick").value = ""; $("#sug").innerHTML = "";
      addPicks(names);
      say((names.length ? "Added: " + names.join(", ") + ". " : "") + (missing.length ? "No card found for: " + missing.join(", ") + ". Check the spelling." : ""), !!missing.length);
    };
    $("#pick").addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); submit(); $("#pick").blur(); } });
    $("#addbtn").addEventListener("click", submit);
    $("#carouselWrap").addEventListener("click", (e) => {
      const x = e.target.closest("[data-rm]"); if (x) { e.stopPropagation(); state.picked = state.picked.filter((n) => n !== x.dataset.rm); savePicks(); return; }
      if (e.target.closest(".addslot")) { $("#pick").focus(); return; }
      const ex = e.target.closest("[data-ex]"); if (ex) { state.picked = EXAMPLES[ex.dataset.ex].filter((n) => card(n)); savePicks(); return; }
      const c = e.target.closest("[data-card]"); if (c) openSheet({ type: "card", card: card(c.dataset.card) });
    });
    $("#analysis").addEventListener("change", (e) => {
      const f = e.target.closest("[data-f]"); if (!f) return;
      if (f.dataset.f === "syn-colors") { SYN.colors = f.value; synPaint(); return; }
      boardChange(f);
    });
    $("#analysis").addEventListener("click", (e) => {
      const b = e.target.closest("[data-b]"); if (b) return b.dataset.b === "syn" ? runSyn(SYN, synCards, synPaint) : boardAct(b);
      const r = e.target.closest("[data-rule]"); if (r) return openSheet({ type: "rule", rule: r.dataset.rule });
      const c = e.target.closest("[data-card]"); if (c) openSheet({ type: "card", card: card(c.dataset.card) });
    });
  }
  // ---------- interact: the battlefield (layers.js) ----------
  const BOARD = { open: new Set(), token: 0 };
  const bid = (n) => "c:" + n;
  const bopt = (n) => state.board.o[n] || (state.board.o[n] = {});
  function saveBoard() { store.set("board", state.board); renderAnalysis(); }
  function boardEntries(cards) {
    const B = state.board, names = new Set(cards.map((c) => c.n));
    const ents = cards.map((c) => {
      const o = B.o[c.n] || {};
      const on = o.on && names.has(o.on) ? bid(o.on) : undefined;
      return { id: bid(c.n), card: c, controller: o.opp ? "opp" : "you", counters: { "+1/+1": o.p || 0, "-1/-1": o.m || 0 }, attach: on, target: on,
        copy: o.copy === "none" ? "none" : o.copy && names.has(o.copy) ? bid(o.copy) : undefined, chosen: o.type || o.color ? { type: o.type, color: o.color } : null, x: o.x, faceDown: !!o.fd };
    });
    B.uses = B.uses.filter((u) => names.has(u.of));
    B.uses.forEach((u, i) => ents.push({ id: "u:" + i, use: u.crew ? { of: bid(u.of), crew: true } : { of: bid(u.of), ability: u.ab }, x: u.x, target: u.on && names.has(u.on) ? bid(u.on) : undefined }));
    const values = {}; for (const n in B.values) if (names.has(n) && B.values[n] !== "" && B.values[n] != null) values[bid(n)] = +B.values[n];
    return { ents, values };
  }
  function boardAct(el) {
    const B = state.board, act = el.dataset.b, n = el.dataset.n, o = n ? bopt(n) : null;
    if (act === "up" || act === "down") {
      const i = state.picked.indexOf(n), j = act === "up" ? i - 1 : i + 1;
      if (i < 0 || j < 0 || j >= state.picked.length) return;
      state.picked.splice(j, 0, state.picked.splice(i, 1)[0]);
      store.set("picked", state.picked); store.set("board", B); return renderInteract();
    }
    if (act === "who") o.opp = !o.opp;
    else if (act === "p+" || act === "p-") o.p = Math.max(0, (o.p || 0) + (act === "p+" ? 1 : -1));
    else if (act === "m+" || act === "m-") o.m = Math.max(0, (o.m || 0) + (act === "m+" ? 1 : -1));
    else if (act === "fd") o.fd = !o.fd;
    else if (act === "use") {
      const ab = el.dataset.ab === "crew" ? "crew" : +el.dataset.ab;
      const i = B.uses.findIndex((u) => u.of === n && (ab === "crew" ? u.crew : u.ab === ab));
      if (i >= 0) B.uses.splice(i, 1); else B.uses.push(ab === "crew" ? { of: n, crew: true } : { of: n, ab });
    } else if (act === "assume") { if (B.assume[el.dataset.k]) delete B.assume[el.dataset.k]; else B.assume[el.dataset.k] = true; }
    else if (act === "reset") { state.board = { o: {}, uses: [], assume: {}, values: {} }; }
    else return;
    saveBoard();
  }
  function boardChange(el) {
    const B = state.board, f = el.dataset.f, n = el.dataset.n, v = el.value;
    if (f === "use-x" || f === "use-on") { const u = B.uses[+el.dataset.i]; if (!u) return; if (f === "use-x") u.x = v === "" ? undefined : Math.max(0, +v); else u.on = v || undefined; return saveBoard(); }
    const o = bopt(n);
    if (f === "on") o.on = v || undefined;
    else if (f === "copy") o.copy = v || undefined;
    else if (f === "type") { const t = [...MTGEffects.SUB.creature].find((x) => x.toLowerCase() === v.trim().toLowerCase()); o.type = t || undefined; }
    else if (f === "color") o.color = v || undefined;
    else if (f === "x") o.x = v === "" ? undefined : Math.max(0, +v);
    else if (f === "value") B.values[n] = v === "" ? undefined : Math.max(0, +v);
    saveBoard();
  }
  const PIP = { W: "white", U: "blue", B: "black", R: "red", G: "green" };
  function boardHTML(cards) {
    const { ents, values } = boardEntries(cards);
    const lookup = (nm) => card(nm);
    const built = MTGLayers.buildState(ents, { lookup, values, assume: state.board.assume });
    const res = MTGLayers.resolve(built.state, { lookup });
    const fin = new Map(res.permanents.map((f) => [f.id, f]));
    const before = new Map((res.before || res.permanents).map((f) => [f.id, f]));
    const label = (id) => { const p = built.state.permanents.find((x) => x.id === id); return p ? p.label || p.card.n : ""; };
    const perms = cards.filter((c) => !MTGEffects.parseCard(c).spell);
    const sel = (f, n, cur, opts, first) => '<select class="sel" data-f="' + f + '" data-n="' + esc(n) + '"' + (f === "use-on" || f === "use-x" ? "" : "") + ">" + (first ? '<option value="">' + esc(first) + "</option>" : "") + opts.map(([v, t]) => '<option value="' + esc(v) + '"' + (v === cur ? " selected" : "") + ">" + esc(t) + "</option>").join("") + "</select>";
    const step = (lbl, n, a, v) => '<span class="bstep">' + lbl + ' <button class="btn small" data-b="' + a + '-" data-n="' + esc(n) + '" aria-label="one fewer">−</button><b>' + (v || 0) + '</b><button class="btn small" data-b="' + a + '+" data-n="' + esc(n) + '" aria-label="one more">+</button></span>';
    let h = "", lines = [];
    cards.forEach((c, i) => {
      const id = bid(c.n), o = state.board.o[c.n] || {}, parsed = MTGEffects.parseCard(c), f = fin.get(id), was = before.get(id);
      const ctl = [];
      ctl.push('<button class="btn small" data-b="up" data-n="' + esc(c.n) + '"' + (i ? "" : " disabled") + ' aria-label="Earlier">▲</button><button class="btn small" data-b="down" data-n="' + esc(c.n) + '"' + (i < cards.length - 1 ? "" : " disabled") + ' aria-label="Later">▼</button>');
      ctl.push('<button class="btn small" data-b="who" data-n="' + esc(c.n) + '">' + (o.opp ? "Opponent’s" : "Yours") + "</button>");
      const othersP = perms.filter((x) => x.n !== c.n).map((x) => [x.n, x.n]);
      let body = "", cls = "";
      if (parsed.spell) {
        const eff = built.state.effects.find((e) => e.id === id);
        const needs = [].concat(...parsed.abilities.map((a) => a.templates)).some((t) => t.who.kind === "target");
        if (needs) ctl.push(sel("on", c.n, eff && eff.target != null ? label(eff.target) : "", othersP, "Target…"));
        if (/\{X\}/i.test(c.m || "")) ctl.push('<label class="bstep">X <input class="bnum" type="number" inputmode="numeric" min="0" data-f="x" data-n="' + esc(c.n) + '" value="' + (o.x == null ? "" : o.x) + '"></label>');
        body = '<div class="d">' + (eff ? "Resolved" + (eff.target != null ? " on " + esc(label(eff.target)) : "") + ". Its effect is in the steps below." : [].concat(...parsed.abilities.map((a) => a.unmodeled)).length ? "This spell’s effect is not modeled." : needs ? "No legal target among the cards before it." : "Not a continuous effect, so it does not change the board below.") + "</div>";
      } else {
        if (/Creature|Vehicle/.test(c.t) || (f && f.types.includes("Creature"))) { ctl.push(step("+1/+1", c.n, "p", o.p)); ctl.push(step("−1/−1", c.n, "m", o.m)); }
        const sub = c.t.split(" — ")[1] || "";
        if (/\bAura\b|\bEquipment\b|\bFortification\b/.test(sub)) ctl.push(sel("on", c.n, (built.state.permanents.find((p) => p.id === id) || {}).attachedTo != null ? label(built.state.permanents.find((p) => p.id === id).attachedTo) : "", othersP, "Attached to…"));
        if (parsed.copy) ctl.push(sel("copy", c.n, o.copy || "", [["none", "Copies nothing"]].concat(othersP), "Copies the first it can"));
        if (parsed.choices.includes("type")) ctl.push('<input class="btxt" list="ctypes" placeholder="Creature type" data-f="type" data-n="' + esc(c.n) + '" value="' + esc(o.type || "") + '">');
        if (parsed.choices.includes("color")) ctl.push(sel("color", c.n, o.color || "", Object.entries(PIP).map(([k, v]) => [k, v]), "Color…"));
        if (/\bmorph\b|\bdisguise\b/i.test((c.k || []).join(" "))) ctl.push('<button class="btn small' + (o.fd ? " on" : "") + '" data-b="fd" data-n="' + esc(c.n) + '">Face down</button>');
        if (f && f.unknownPT.length) ctl.push('<label class="bstep">' + esc(f.unknownPT[0].replace(/^the number of /, "# of ")) + ' <input class="bnum" type="number" inputmode="numeric" min="0" data-f="value" data-n="' + esc(c.n) + '" value="' + (state.board.values[c.n] == null ? "" : state.board.values[c.n]) + '"></label>');
        const show = f || was;
        const gone = res.sba.filter((a) => a.id === id && a.kind === "dies");
        if (show) {
          const ch = show.typeLine !== show.was.typeLine || show.pt !== show.was.pt || show.colors.join("") !== show.was.colors.join("") || show.lost.length || show.abilities.some((a) => a.from) || show.controller !== show.was.controller || show.name !== c.n;
          cls = gone.length ? " gone" : ch ? " changed" : "";
          const col = show.colors.length ? show.colors.map((x) => PIP[x]).join(" and ") : "colorless";
          body = '<div class="bline"><span>' + esc(show.typeLine) + "</span>" + (show.pt ? '<b class="bpt">' + esc(show.pt) + "</b>" : "") + "</div>" +
            '<div class="d">' + (show.name !== c.n ? "A copy of " + esc(show.name || "a face-down creature") + " · " : "") + esc(col) + (show.controller !== show.was.controller ? " · now controlled by " + (show.controller === "you" ? "you" : "the opponent") : "") +
            (show.typeLine !== show.was.typeLine || show.pt !== show.was.pt || show.colors.join("") !== show.was.colors.join("") ? ' · <span class="was">printed: ' + esc(show.was.typeLine) + (show.was.pt ? " " + esc(show.was.pt) : "") + "</span>" : "") + "</div>" +
            '<div class="babil">' + (show.abilities.length ? show.abilities.map((a) => "<div>" + mana(a.text) + (a.from ? ' <span class="from">from ' + esc(a.from) + "</span>" : "") + "</div>").join("") : '<div class="d">No abilities.</div>') +
            show.lost.map((x) => '<div class="lost">' + mana(x) + "</div>").join("") + "</div>" +
            gone.map((a) => '<div class="bgone">' + esc(a.text) + " " + (a.rule ? ruleChip(a.rule) : "") + "</div>").join("");
          if (ch || gone.length) lines.push(gone.length ? gone[0].text : c.n.split(",")[0] + " ends up " + (show.name !== c.n ? "a copy of " + show.name + ": " : "") + show.typeLine + (show.pt ? " " + show.pt : "") + (show.lost.length && !show.abilities.length ? " with no abilities" : "") + ".");
        }
      }
      h += '<div class="panel item brow' + cls + '"><div class="bhead"><span class="bnumb">' + (i + 1) + '</span><b data-card="' + esc(c.n) + '">' + esc(c.n) + "</b>" + (o.opp ? '<span class="tag not">OPPONENT</span>' : "") + "</div>" + body + '<div class="bctl">' + ctl.join("") + "</div></div>";
    });
    // abilities that can be switched on
    const offers = [];
    for (const c of perms) {
      MTGEffects.parseCard(c).abilities.forEach((a, ai) => { if ((a.kind === "activated" || a.kind === "triggered") && a.templates.length) offers.push({ c, ai, text: a.text, a }); });
      if (MTGEffects.parseCard(c).crew) offers.push({ c, ai: "crew", text: "Crew: it becomes an artifact creature until end of turn." });
    }
    if (offers.length) {
      h += '<div class="bsub">Abilities you can switch on</div>';
      for (const of of offers) {
        const ui = state.board.uses.findIndex((u) => u.of === of.c.n && (of.ai === "crew" ? u.crew : u.ab === of.ai)), u = state.board.uses[ui];
        let extra = "";
        if (u && of.a) {
          const eff = built.state.effects.find((e) => e.id === "u:" + ui);
          if (of.a.templates.some((t) => t.who.kind === "target")) extra += '<select class="sel" data-f="use-on" data-i="' + ui + '"><option value="">Target…</option>' + perms.map((x) => '<option value="' + esc(x.n) + '"' + (eff && eff.target === bid(x.n) ? " selected" : "") + ">" + esc(x.n) + "</option>").join("") + "</select>";
          if (/\bX\b/.test(of.text)) extra += '<label class="bstep">X <input class="bnum" type="number" inputmode="numeric" min="0" data-f="use-x" data-i="' + ui + '" value="' + (u.x == null ? "" : u.x) + '"></label>';
        }
        h += '<div class="panel item buse' + (u ? " on" : "") + '"><button class="btn small' + (u ? " primary" : "") + '" data-b="use" data-n="' + esc(of.c.n) + '" data-ab="' + of.ai + '">' + (u ? "On" : "Off") + '</button><div><b>' + esc(of.c.n.split(",")[0]) + '</b><div class="d">' + mana(of.text.length > 170 ? of.text.slice(0, 170) + "…" : of.text) + "</div>" + (extra ? '<div class="bctl">' + extra + "</div>" : "") + "</div></div>";
      }
    }
    if (res.conditions.length) h += '<div class="bsub">Things the board can’t see</div>' + res.conditions.map((c) => '<div class="panel item buse"><button class="btn small' + (c.on ? " primary" : "") + '" data-b="assume" data-k="' + esc(c.key) + '">' + (c.on ? "True" : "False") + '</button><div><b>' + esc(c.card.split(",")[0]) + '</b><div class="d">' + esc(c.text) + "</div></div></div>").join("");
    for (const nd of res.needs) h += '<div class="panel item warn">' + esc(nd.card) + " needs a " + (nd.choice === "type" ? "creature type" : esc(nd.choice)) + " chosen. Pick it on its card above.</div>";
    for (const nt of built.notes) h += '<div class="panel item"><div class="d">' + esc(nt) + "</div></div>";
    for (const w of res.warnings) h += '<div class="panel item">' + esc(w.text) + " " + (w.rule ? ruleChip(w.rule) : "") + "</div>";
    // the steps
    let steps = "";
    const log = res.log;
    if (log.length) {
      steps = log.map((e) => '<div class="panel item bstepi"><div class="d">' + esc(MTGLayers.LAYER_NAME[e.layer] || "Layer " + e.layer) + " " + (e.rule ? ruleChip(e.rule) : "") + "</div>" +
        (e.note ? esc(e.note) : "<b>" + esc(e.source) + "</b>" + (e.cda ? " (defines its own characteristics, so it applies first)" : "") + ": " + esc(e.affected.join(", ")) + " " + linkRules(esc(e.what))) + "</div>").join("") +
        res.sba.map((a) => '<div class="panel item bstepi"><div class="d">State-based action ' + (a.rule ? ruleChip(a.rule) : "") + "</div>" + esc(a.text) + "</div>").join("");
    }
    const unmodeled = res.unmodeled.map((u) => ({ card: u.card, text: u.text, why: u.why }));
    for (const c of cards) for (const a of MTGEffects.parseCard(c).abilities) if (a.kind !== "static") for (const u of a.unmodeled) unmodeled.push({ card: c.n, text: u.text, why: u.why });
    return { html: h, steps, lines, unmodeled, state: built.state, res };
  }
  function boardOrders(st, token) {
    setTimeout(() => {
      const el = $("#border"); if (!el || token !== BOARD.token) return;
      let out;
      try { out = MTGLayers.outcomes(st, { lookup: (nm) => card(nm), maxOrders: 240 }); } catch (e) { el.innerHTML = ""; return; }
      const cur = out.outcomes.find((g) => g.current) || out.outcomes[0];
      if (out.outcomes.length < 2) { el.innerHTML = out.tried > 1 ? '<div class="d" style="margin:10px 2px 0">The order they arrived in does not change this result (' + out.tried + " orders checked).</div>" : ""; return; }
      const sig = (f) => f.typeLine + "|" + f.pt + "|" + f.colors.join("") + "|" + f.controller + "|" + f.abilities.map((a) => a.text).join("/");
      const mine = new Map(cur.result.permanents.map((f) => [f.id, f]));
      let h = '<section class="block"><h2>If they arrived in a different order</h2><div class="panel item"><div class="d">The order cards arrive in is their timestamp, and here it changes the result. ' + out.tried + " orders checked" + (out.complete ? "" : " (not every one)") + ". " + cites(["613.7"].filter((x) => CR.rules[x])) + "</div>" +
        (cur.when && cur.when.length ? '<div style="margin-top:6px">The result above needs: ' + cur.when.map((w) => "<b>" + esc(w[0]) + "</b> before <b>" + esc(w[1]) + "</b>").join(", ") + ".</div>" : "") + "</div>";
      out.outcomes.filter((g) => g !== cur).forEach((g) => {
        const diff = g.result.permanents.filter((f) => !mine.has(f.id) || sig(mine.get(f.id)) !== sig(f));
        const goneNow = cur.result.permanents.filter((f) => !g.result.permanents.some((x) => x.id === f.id));
        h += '<div class="panel item"><b>If ' + (g.when.length ? g.when.map((w) => esc(w[0]) + " arrived before " + esc(w[1])).join(" and ") : "the order is " + esc(g.order.join(", "))) + "</b>" +
          diff.map((f) => '<div class="d" style="color:var(--text)">' + esc(f.card) + ": " + esc(f.typeLine) + (f.pt ? " <b>" + esc(f.pt) + "</b>" : "") + (f.abilities.length ? "" : ", no abilities") + (f.controller !== (mine.get(f.id) || f).controller ? ", controlled by " + (f.controller === "you" ? "you" : "the opponent") : "") + "</div>").join("") +
          goneNow.map((f) => '<div class="d" style="color:var(--text)">' + esc(f.card) + ": put into the graveyard</div>").join("") +
          g.result.sba.filter((a) => !cur.result.sba.some((b) => b.id === a.id && b.kind === a.kind)).map((a) => '<div class="d">' + esc(a.text) + "</div>").join("") + "</div>";
      });
      el.innerHTML = h + "</section>";
      const v = $("#bverdict"); if (v) v.innerHTML = "The order they arrived in matters here: " + out.outcomes.length + " different results. See below.";
    }, 30);
  }

  // ---------- interact: cards that work with these (synergy.js) ----------
  // One chosen card is enough: the finder then looks for that card's partners. Interact keeps its state in SYN; a card's own page
  // (Search > a card) keeps its state on the page object (v.syn, from newSyn()). The card index, SYN.ix, is built once and shared.
  const newSyn = () => ({ busy: "", key: "", res: null, colors: "auto", error: "" });
  const SYN = Object.assign(newSyn(), { ix: null });
  const synKey = (cards, S) => cards.map((c) => c.n).join("|") + "#" + S.colors;
  function synIdentity(cards, S) {
    if (S.colors === "all") return "WUBRG";
    if (S.colors === "deck" && state.deck && state.deck.commanders.length) return "WUBRG".split("").filter((ch) => state.deck.commanders.some((n) => (card(n) || { ci: "" }).ci.includes(ch))).join("");
    return undefined;   // the cards' own colors (one colorless card: any color)
  }
  function synInner(cards, S) {
    const one = cards.length === 1, inter = S === SYN, colorless = one && !cards[0].ci;
    const deckCmd = state.deck && state.deck.commanders.length ? state.deck.commanders.map((n) => n.split(",")[0]).join(" + ") : "";
    let h = "<h2>" + (one ? "Cards that work with this card" : "Cards that work with these") + '</h2><div class="bctl" style="margin:0 0 10px"><select class="sel" ' + (inter ? 'data-f="syn-colors"' : 'data-act="syncolors"') + '><option value="auto"' + (S.colors === "auto" || (colorless && S.colors === "all") ? " selected" : "") + ">" + (colorless ? "In any colors (colorless card)" : one ? "In this card’s colors" : "In these cards’ colors") + "</option>" +
      (deckCmd ? '<option value="deck"' + (S.colors === "deck" ? " selected" : "") + ">In my deck’s colors (" + esc(deckCmd) + ")</option>" : "") + (colorless ? "" : '<option value="all"' + (S.colors === "all" ? " selected" : "") + ">In any colors</option>") + "</select>" +
      '<button class="btn small primary" ' + (inter ? 'data-b="syn"' : 'data-act="synrun"') + (S.busy ? " disabled" : "") + ">" + (S.busy ? esc(S.busy) : S.res && S.key === synKey(cards, S) ? "Find again" : "Find cards") + "</button></div>";
    if (S.error) h += '<div class="panel item"><div class="d">' + esc(S.error) + "</div></div>";
    if (!S.res || S.key !== synKey(cards, S)) return h + '<div class="d" style="margin:0 2px;color:var(--mute);font-size:13.5px">' + (one
      ? "Looks for cards that work with this one: partners in known combos, then possible loops, then cards that trigger on what it causes or cause what it triggers on."
      : "Looks for cards not listed here: ones that finish a known combo with these, then possible loops, then cards that link to two or more of them.") + "</div>";
    const r = S.res;
    if (!r.items.length) return h + '<div class="panel item"><div class="d">Nothing found in ' + (r.identity ? "colors " + esc(r.identity) : "colorless") + "." + (one && r.identity !== "WUBRG" ? " Try “In any colors”." : "") + "</div></div>";
    let last = "";
    for (const it of r.items) {
      if (it.label !== last) { h += '<div class="bsub">' + esc(it.label) + (it.possible ? " · possible, check the card" : "") + "</div>"; last = it.label; }
      const c = it.card;
      h += '<div class="panel item"><div class="bhead"><b data-card="' + esc(it.n) + '">' + esc(it.n) + "</b> " + (c && c.m ? mana(c.m) : "") + "</div>" + (c ? '<div class="d">' + esc(c.t) + "</div>" : "") +
        it.why.map((w) => '<div style="margin-top:6px">' + esc(w.text) + (w.combo ? ' <a class="rl" href="' + esc(w.combo.url) + '" target="_blank" rel="noopener">Combo ' + esc(w.combo.id) + "</a>" + (w.combo.bracket ? ' <span class="tag said">' + esc(w.combo.bracket[0].toUpperCase()) + (w.combo.bracket[1] ? " · BRACKET " + esc(w.combo.bracket[1]) : "") + "</span>" : "") : "") + (w.cites && w.cites.length ? " " + cites(w.cites) : "") + "</div>").join("") +
        (it.warn ? '<div class="bgone">' + esc(it.warn.text) + " " + cites(it.warn.cites) + "</div>" : "") + "</div>";
    }
    return h + '<div class="d" style="margin:10px 2px 0;color:var(--mute);font-size:13px">Combos come from Commander Spellbook’s list (' + esc(COMBOS.updated || "date unknown") + "). The rest is found by reading card text, so treat it as a lead, not a ruling. " + r.total.toLocaleString() + " cards had some link; the top " + r.items.length + " are shown.</div>";
  }
  // getCards(): the cards to look for partners of; paint(): redraws the block (it can be called while the work is still going on)
  function runSyn(S, getCards, paint) {
    const cards = getCards();
    if (!cards.length || S.busy) return;
    S.error = ""; S.busy = "Reading cards…"; paint();
    if (!SYN.ix) SYN.ix = MTGSynergy.index(CARDS);
    if (!COMBOS.ix && !COMBOS.error) ensureCombos();
    const go = () => {
      if (!SYN.ix.step(1200)) { S.busy = "Reading cards… " + Math.round(100 * SYN.ix.at / CARDS.length) + "%"; paint(); return setTimeout(go, 0); }
      if (COMBOS.promise) { S.busy = "Loading combos…"; paint(); return COMBOS.promise.then(() => setTimeout(go, 0)); }
      try { S.res = MTGSynergy.find(cards, SYN.ix, { identity: synIdentity(cards, S), combos: COMBOS.ix ? { api: MTGCombos, ix: COMBOS.ix } : null, cr: CR, limit: 30, lookup: (nm) => card(nm) }); S.key = synKey(cards, S); if (COMBOS.error) S.error = "The combo list could not be loaded, so only text links are shown."; }
      catch (e) { S.error = "Could not search: " + (e.message || e); }
      S.busy = ""; paint();
    };
    setTimeout(go, 20);
  }
  const synCards = () => state.picked.map(card).filter(Boolean);
  const synPaint = () => { const el = $("#syn"); if (el) el.innerHTML = synInner(synCards(), SYN); };
  // a card's own page: its block, for that one card on its own
  function synPaintCard(v) {
    const el = $("#synsheet");
    if (!el || stack[stack.length - 1] !== v) return;   // another page is on top; it has its own block
    if (!v.syn) v.syn = newSyn();
    el.innerHTML = synInner([v.card], v.syn);
  }

  function say(msg, bad) { const el = $("#pickmsg"); el.textContent = msg; el.style.color = bad ? "var(--bad)" : "var(--good)"; }
  function addPicks(names) { for (const n of names) if (!state.picked.includes(n)) state.picked.push(n); savePicks(); }
  function savePicks() { store.set("picked", state.picked); renderInteract(); }

  function frame(c) {
    return '<div class="mcard" data-card="' + esc(c.n) + '" style="--cc:' + artColor(c) + '"><button class="mc-x" data-rm="' + esc(c.n) + '" aria-label="Remove ' + esc(c.n) + '">✕</button>' +
      '<div class="mc-head"><b>' + esc(c.n) + "</b><span>" + mana(c.m || "") + '</span></div><div class="mc-art" data-img="' + esc(c.n) + '" data-kind="art" data-zoom="' + esc(c.n) + '"></div><div class="mc-type">' + esc(c.t) +
      '</div><div class="mc-text">' + mana(c.o).replace(/\n/g, "<br>") + "</div>" + (c.pt ? '<div class="mc-pt">' + esc(c.pt) + "</div>" : "") +
      '<div class="mc-full" data-full="' + esc(c.n) + '"></div></div>';
  }
  // The real card picture covers the drawn frame once it arrives.
  function showFullCards(root) {
    root.querySelectorAll("[data-full]").forEach((el) => Scry.get(el.dataset.full, (img) => {
      if (!img) return;
      el.style.backgroundImage = 'url("' + img.normal + '")';
      el.classList.add("on");
      el.closest(".mcard").classList.add("pic");
    }));
  }
  function renderInteract() {
    const cards = state.picked.map(card).filter(Boolean);
    const wrap = $("#carouselWrap");
    if (!cards.length) {
      wrap.innerHTML = '<div class="empty"><div class="big">⧉</div>Add two or more cards to see how they interact.<div class="chips" style="justify-content:center;flex-wrap:wrap">' +
        EXAMPLES.map((e, i) => '<button class="chip" data-ex="' + i + '">' + esc(e.map((n) => n.split(",")[0]).join(" + ")) + "</button>").join("") + "</div></div>";
      $("#analysis").innerHTML = "";
      return;
    }
    wrap.innerHTML = '<div class="carousel" id="car">' + cards.map(frame).join("") + '<div class="addslot" aria-label="Add a card">+</div></div><div class="dots">' + cards.map(() => "<i></i>").join("") + "</div>";
    const car = $("#car");
    car.querySelectorAll(".mcard").forEach(tilt);
    car.addEventListener("scroll", () => requestAnimationFrame(updateCarousel), { passive: true });
    hydrate(wrap);
    showFullCards(wrap);
    requestAnimationFrame(updateCarousel);
    renderAnalysis();
  }
  function updateCarousel() {
    const car = $("#car"); if (!car) return;
    const mid = car.getBoundingClientRect().left + car.clientWidth / 2;
    let best = -1, bestD = 1e9;
    car.querySelectorAll(".mcard").forEach((el, i) => {
      const r = el.getBoundingClientRect(), o = (r.left + r.width / 2 - mid) / r.width;
      el.style.setProperty("--ry", Math.max(-26, Math.min(26, -o * 18)) + "deg");
      el.style.setProperty("--s", 1 - Math.min(Math.abs(o), 1.5) * 0.07);
      if (Math.abs(o) < bestD) { bestD = Math.abs(o); best = i; }
    });
    car.querySelectorAll(".mcard").forEach((el, i) => el.classList.toggle("focus", i === best));
    document.querySelectorAll(".dots i").forEach((d, i) => d.classList.toggle("on", i === best));
  }

  function renderAnalysis() {
    const cards = state.picked.map(card).filter(Boolean);
    const el = $("#analysis");
    if (!cards.length || !CR) { el.innerHTML = ""; return; }
    const r = MTGEngine.analyze(cards, { cr: CR, rulings: RULINGS });
    const allWords = MTGEngine.wording(cards, { cr: CR });
    const words = cards.length > 1 ? MTGEngine.relevantWording(cards, r, { cr: CR }) : allWords;
    let h = "", board = null;
    try { board = boardHTML(cards); } catch (e) { board = null; }
    const token = ++BOARD.token;
    if (cards.length < 2) h += '<div class="panel item">Add a second card to see how they interact, or find cards that work with this one.</div><section class="block" id="syn">' + synInner(cards, SYN) + "</section>";
    else {
      const sum = MTGEngine.summary(r).filter((x) => !/^No direct trigger/.test(x) || !(board && board.lines.length));
      h += '<div class="verdict"><small>Bottom line</small><p>' + (board ? board.lines.slice(0, 4) : []).concat(sum).map(esc).join("<br>") + '</p><p id="bverdict" style="font-size:14.5px;color:var(--ember-hi)"></p></div>';
    }
    if (board) {
      h += '<section class="block"><h2>On the battlefield</h2><div class="d" style="margin:0 2px 8px;color:var(--mute);font-size:13.5px">Cards count as arriving in this order, top first. ▲▼ changes it.</div>' + board.html + "</section>";
      if (board.steps) h += '<section class="block"><h2>Step by step, in layer order</h2>' + board.steps + "</section>";
      h += '<div id="border"></div>';
      if (board.unmodeled.length) h += '<section class="block"><h2>Not modeled</h2><div class="panel item"><div class="d">The result above ignores these. Read the cards for them.</div>' + board.unmodeled.map((u) => '<div style="margin-top:8px"><b data-card="' + esc(u.card) + '">' + esc(u.card.split(",")[0]) + "</b>: " + mana(u.text) + "</div>").join("") + "</div></section>";
    }
    if (cards.length > 1) {
      h += '<section class="block"><h2>How they connect</h2>';
      h += r.connections.length ? r.connections.map((c) => '<div class="panel item"><div class="chain"><span class="n" data-card="' + esc(c.from) + '">' + esc(c.from) + '</span><span class="e' + (c.replacement ? " repl" : "") + '">→ ' + esc(c.eventLabel) + ' →</span><span class="n" data-card="' + esc(c.to) + '">' + esc(c.to) + "</span></div>" +
        '<div class="d" style="margin-top:8px">' + (c.replacement ? "A replacement effect: it changes the event as it happens and never uses the stack." : c.optional ? "An optional trigger: it goes on the stack, and its controller decides as it resolves." : "A trigger: it goes on the stack and can be responded to.") + "</div>" +
        '<div class="d" style="margin-top:6px">' + mana(c.src) + "<br>→ " + mana(c.dst) + '</div><div style="margin-top:8px">' + cites(c.cites) + "</div></div>").join("")
        : '<div class="panel item"><div class="d">No trigger or replacement links found in the wording. That does not prove they never interact, so check the wording notes below.</div></div>';
      h += "</section>";
    }
    if (words.length) h += '<section class="block"><h2>' + (cards.length > 1 ? "Wording that matters here" : "Said · not said") + "</h2>" + words.map(wordItem).join("") + "</section>";
    if (r.loops.length) h += '<section class="block"><h2>Possible loops</h2>' + r.loops.map((l) => '<div class="panel item">' + l.chain.map(mana).join("<br>→ ") + '<div class="d" style="margin-top:6px">' + (l.optional ? "Has an optional step, so nobody is forced to keep going." : "Every step looks mandatory. A loop of only mandatory actions is a draw.") + '</div><div style="margin-top:8px">' + cites(l.cites) + "</div></div>").join("") + "</section>";
    if (r.layers.length && !board) h += '<section class="block"><h2>Layers, if effects overlap</h2>' + r.layers.map((l) => '<div class="panel item"><b>' + esc(l.card) + "</b> · " + esc(l.why) + " " + ruleChip(l.rule) + '<div class="d">' + mana(l.text) + "</div></div>").join("") + "</section>";
    if (r.keywords.length) h += '<section class="block"><h2>Keywords, from the rules</h2><div class="chips" style="flex-wrap:wrap">' + r.keywords.map((k) => '<button class="chip rule" data-rule="' + k.rule + '">' + esc(k.card.split(",")[0]) + ": " + esc(k.keyword) + " → CR " + k.rule + "</button>").join("") + "</div></section>";
    if (r.rulingLinks.length) h += '<section class="block"><h2>Official rulings that mention both</h2>' + r.rulingLinks.map((x) => '<div class="panel item"><div class="d">' + esc(x.date) + " · on " + esc(x.about) + "</div>" + linkRules(mana(x.text)) + "</div>").join("") + "</section>";
    if (cards.length > 1) h += '<section class="block" id="syn">' + synInner(cards, SYN) + "</section>";
    if (board) r.gotchas = r.gotchas.filter((g) => !/^Several continuous effects touch/.test(g.text));
    if (cards.length > 1 && allWords.length > words.length) h += '<details class="ball"><summary>All wording notes (' + allWords.length + ")</summary>" + allWords.map(wordItem).join("") + "</details>";
    if (r.gotchas.length) h += '<section class="block"><h2>Watch out</h2>' + r.gotchas.map((g) => '<div class="panel item">' + esc(g.text) + '<div style="margin-top:8px">' + cites(g.cites) + "</div></div>").join("") + "</section>";
    h += '<div class="d" style="margin:18px 2px 0;color:var(--mute);font-size:13px">' + (board ? "The battlefield result follows the layer rules (CR 613) exactly for the effects it lists, and names the ones it does not model. Trigger and loop links are heuristic: they are found by reading the card text, so check each against the card and its rulings." : esc(r.confidence)) + "</div>";
    el.innerHTML = h;
    if (board && cards.length > 1) boardOrders(board.state, token);
  }

  // ---------- decks ----------
  function initDecks() {
    $("#seg").addEventListener("click", (e) => { const b = e.target.closest("[data-pane]"); if (b) { state.pane = b.dataset.pane; showPane(); } });
    $("#deckbar").addEventListener("click", (e) => {
      const a = e.target.closest("[data-act]"); if (!a || a.disabled) return;
      const act = a.dataset.act;
      if (act === "precons") return openPrecons();
      if (act === "upgrade") return openSheet({ type: "upgrade", manual: {} });
      if (act === "export") return doExport(a);
      if (act === "replace") { state.deck = null; state.importNote = ""; saveDeck(); state.pane = "list"; showPane(); return; }
      if (act === "clear") { if (confirm("Clear this deck from this device?")) { state.deck = null; state.importNote = ""; saveDeck(); } }
    });
    renderDeckBar();
    showPane();
    $("#pane-list").addEventListener("click", (e) => {
      const a = e.target.closest("[data-act]");
      if (a) {
        const act = a.dataset.act;
        if (act === "import") return doImport();
        if (act === "prefield") return preToggle();
        if (act === "gclist") return openSheet(newGcList());
        if (act === "new") { state.deck = { commanders: [], cards: [] }; saveDeck(); return; }
        if (act === "replace") { state.deck = null; state.importNote = ""; saveDeck(); return; }
        if (act === "export") return doExport(a);
        if (act === "clear") { if (confirm("Clear this deck from this device?")) { state.deck = null; state.importNote = ""; saveDeck(); } return; }
        if (act === "combos") { COMBOS.error = ""; return renderCombos(); }
        if (act === "combos-all") { COMBOS.all = !COMBOS.all; return renderCombos(); }
        if (act === "dmode") { DV.mode = a.dataset.v; store.set("deckview", DV); return renderDeckCards(); }
      }
      const c = e.target.closest("[data-card]"); if (c) openSheet({ type: "card", card: card(c.dataset.card) });
    });
    $("#pane-list").addEventListener("change", (e) => {
      const k = e.target.dataset.act;
      if (k === "dgroup" || k === "dsort") { DV[k.slice(1)] = e.target.value; store.set("deckview", DV); renderDeckCards(); if (DV.sort === "price") loadDeckPrices(); }
    });
    let timer;
    $("#dq").addEventListener("input", () => { clearTimeout(timer); timer = setTimeout(renderDeckSearch, 160); });
    $("#dq").addEventListener("keydown", (e) => { if (e.key === "Enter") $("#dq").blur(); });
    $("#pane-add").addEventListener("click", (e) => {
      const p = e.target.closest("[data-plus]"); if (p) { e.stopPropagation(); deckAdd(p.dataset.plus, 1); p.textContent = "Added"; p.disabled = true; return; }
      if (e.target.closest("[data-act=suggest]")) return runSuggest();
      if (e.target.closest("[data-act=combos]")) { COMBOS.error = ""; return renderCombos(); }
      const c = e.target.closest("[data-card]"); if (c) openSheet({ type: "card", card: card(c.dataset.card) });
    });
  }
  function showPane() {
    document.querySelectorAll("#seg button").forEach((b) => b.classList.toggle("on", b.dataset.pane === state.pane));
    $("#pane-list").classList.toggle("hidden", state.pane !== "list");
    $("#pane-add").classList.toggle("hidden", state.pane !== "add");
    if (state.pane === "add") { renderDeckSearch(); renderSuggest(); }
  }
  function saveDeck() { store.set("deck", state.deck); state.suggestions = null; renderDeck(); renderDeckBar(); if (state.pane === "add") { renderDeckSearch(); renderSuggest(); } }
  // Deck actions sit in the toolbar, so they are always in reach.
  function renderDeckBar() {
    const has = !!state.deck && state.deck.cards.length + state.deck.commanders.length > 0;
    $("#deckbar").innerHTML = '<button class="btn small primary" data-act="precons" aria-label="Load a precon">Precons</button>' +
      '<button class="btn small" data-act="upgrade"' + (has ? "" : " disabled") + ">Upgrade</button>" +
      '<button class="btn small" data-act="export"' + (has ? "" : " disabled") + ">Copy list</button>" +
      '<button class="btn small" data-act="replace" aria-label="Import another deck"' + (state.deck ? "" : " disabled") + ">Import</button>" +
      '<button class="btn small" data-act="clear" aria-label="Clear deck"' + (state.deck ? "" : " disabled") + ">Clear</button>";
  }
  function deckAdd(name, d) {
    if (!state.deck) state.deck = { commanders: [], cards: [] };
    const dk = state.deck;
    if (d < 0 && dk.commanders.includes(name)) dk.commanders = dk.commanders.filter((n) => n !== name);
    else if (d < 0 && (dk.companions || []).includes(name)) dk.companions = dk.companions.filter((n) => n !== name);
    else {
      const x = dk.cards.find((y) => y.n === name);
      if (x) { x.q += d; if (x.q <= 0) dk.cards = dk.cards.filter((y) => y !== x); } else if (d > 0) dk.cards.push({ n: name, q: d });
    }
    saveDeck();
  }
  function setCommander(name) {
    if (!state.deck) state.deck = { commanders: [], cards: [] };
    const dk = state.deck;
    dk.cards = dk.cards.filter((x) => x.n !== name);
    // a second commander joins only when the two can pair (partner, Background, Doctor's companion); otherwise it replaces
    const mate = dk.commanders.slice().reverse().find((n) => MTGDeck.canPair(card(n), card(name)));
    if (!dk.commanders.includes(name)) dk.commanders = !mate ? [name] : MTGDeck.isBackground(card(mate)) ? [name, mate] : [mate, name];
    saveDeck();
  }
  function doImport() {
    const text = $("#deckText").value;
    if (!text.trim()) return;
    const parsed = MTGDeck.fillCommanders(MTGDeck.parse(text, card), card);
    state.deck = { commanders: parsed.commanders, cards: parsed.cards };
    if (Object.keys(parsed.prints).length) state.deck.prints = parsed.prints;
    if (parsed.companions.length) state.deck.companions = parsed.companions;
    state.importNote = (parsed.unknown.length ? "Not found (" + parsed.unknown.length + "): " + parsed.unknown.slice(0, 8).join("; ") + (parsed.unknown.length > 8 ? "…" : "") + ". " : "") +
      (parsed.guessed ? "No commander was marked, so I picked " + parsed.guessed + ". Open any legendary creature and tap Make commander to change it. " : "") +
      (parsed.companions.length ? "Companion: " + parsed.companions.join(", ") + " (not one of the 100). " : "") +
      (parsed.skipped ? parsed.skipped + " sideboard or maybeboard cards were skipped." : "");
    saveDeck();
  }
  function doExport(btn) {
    const text = MTGDeck.exportText(state.deck);
    const done = () => { btn.textContent = "Copied"; setTimeout(() => (btn.textContent = "Copy list"), 1500); };
    if (navigator.clipboard) navigator.clipboard.writeText(text).then(done, () => prompt("Copy your list:", text)); else prompt("Copy your list:", text);
  }
  function renderDeck() {
    const el = $("#pane-list");
    const dk = state.deck;
    if (!dk) {
      el.innerHTML = '<section class="block" style="margin-top:14px"><h2>Import a deck</h2><div class="panel item">' + preField() + '<div class="d" id="pcnote" style="margin:8px 0 12px"></div><div class="d" style="margin-bottom:10px">Paste a list from Moxfield (Export → Text), Archidekt (Export → Text) or any “1 Card Name” list. Mark the commander with a “Commander” heading or *CMDR*.</div>' +
        '<textarea id="deckText" placeholder="Commander&#10;1 Toph, Earthbending Master&#10;&#10;Deck&#10;1 Sol Ring&#10;1 Cultivate&#10;30 Forest"></textarea><div class="chips"><button class="btn primary" data-act="import">Import</button><button class="btn" data-act="new">Start empty</button></div></div></section>';
      renderCombos();
      return;
    }
    const chk = MTGDeck.check(dk, card);
    const cmd = dk.commanders.map(card).filter(Boolean);
    const lead = cmd[0];
    let h = '<div class="panel dhead" style="margin-top:14px">' + (lead ? '<div class="art" style="--cc:' + artColor(lead) + '" data-img="' + esc(lead.n) + '" data-kind="art" data-zoom="' + esc(lead.n) + '"></div>' : '<div class="art" style="--cc:#444"></div>') +
      "<div><h3>" + (cmd.length ? cmd.map((c) => esc(c.n)).join(" + ") : "No commander yet") + '</h3><div class="d">' + (chk.identity ? mana([...chk.identity].map((x) => "{" + x + "}").join("")) + " identity" : "Open a legendary creature and tap Make commander") + "</div></div></div>";
    h += '<div class="stats"><div class="panel stat"><b' + (chk.total !== 100 ? ' style="color:var(--warn)"' : "") + ">" + chk.total + "</b><span>of 100 cards</span></div>" +
      '<div class="panel stat"><b>' + chk.avg + '</b><span>avg mana value</span></div><div class="panel stat"><b>' + chk.gameChangers.length + "</b><span>Game Changers</span></div></div>" +
      '<div class="d" id="dvalue" style="margin:8px 2px 0;font-size:13px"></div>';
    const warn = [];
    if (state.importNote) warn.push(esc(state.importNote));
    for (const x of chk.commanderIssues.concat(chk.companionIssues)) warn.push(esc(x.text) + ' <a class="rl" data-rule="' + x.rule + '">' + x.rule + "</a>");
    if (chk.offColor.length) warn.push("Outside your commander's colors: " + chk.offColor.map(esc).join(", ") + ' <a class="rl" data-rule="903.5c">903.5c</a>');
    if (chk.duplicates.length) warn.push("More than one copy: " + chk.duplicates.map(esc).join(", ") + ' <a class="rl" data-rule="903.5b">903.5b</a>');
    if (chk.banned.length) warn.push("Banned in Commander: " + chk.banned.map(esc).join(", "));
    if (chk.gameChangers.length) warn.push("Game Changers (" + chk.gameChangers.length + "): " + chk.gameChangers.map(esc).join(", ") + ' <button class="tllink" data-act="gclist">See the full list</button>');
    if (warn.length) h += '<section class="block"><h2>Check</h2>' + warn.map((w) => '<div class="panel item warnline">' + w + "</div>").join("") + "</section>";
    const max = Math.max(1, ...chk.curve);
    h += '<section class="block"><h2>Mana curve</h2><div class="panel"><div class="curve">' + chk.curve.map((n) => '<div style="height:' + Math.round((n / max) * 100) + '%"><span>' + (n || "") + "</span></div>").join("") +
      '</div><div class="curvel">' + ["0", "1", "2", "3", "4", "5", "6", "7+"].map((x) => "<span>" + x + "</span>").join("") + "</div></div></section>";
    h += '<div id="dcombos"></div><div id="dcards"></div>';
    el.innerHTML = h;
    hydrate(el);
    renderDeckCards(chk);
    renderCombos();
    loadDeckPrices();
  }
  // ---------- deck views: pictures grouped by type (like Moxfield), rows or text; group and sort are remembered ----------
  const DV = Object.assign({ mode: "grid", group: "type", sort: "name" }, store.get("deckview", {}));
  const COLOR_NAME = { W: "White", U: "Blue", B: "Black", R: "Red", G: "Green" };
  const PLURAL = { Creature: "Creatures", Planeswalker: "Planeswalkers", Battle: "Battles", Instant: "Instants", Sorcery: "Sorceries", Artifact: "Artifacts", Enchantment: "Enchantments", Land: "Lands" };
  function groupKey(c) {
    const mv = MTGDeck.manaValue(c.m), land = MTGDeck.mainType(c.t) === "Land";
    if (DV.group === "type") { const t = MTGDeck.mainType(c.t), i = MTGDeck.TYPE_ORDER.indexOf(t); return [i < 0 ? 99 : i, PLURAL[t] || t]; }
    if (DV.group === "mv") return land ? [99, "Lands"] : [Math.min(mv, 7), "Mana value " + (mv >= 7 ? "7+" : mv)];
    if (DV.group === "color") return c.ci.length > 1 ? [5, "Multicolor"] : c.ci ? ["WUBRG".indexOf(c.ci), COLOR_NAME[c.ci]] : [6, "Colorless"];
    return [0, "Cards"];
  }
  function renderDeckCards(chk) {
    const box = $("#dcards"), dk = state.deck; if (!box || !dk) return;
    chk = chk || MTGDeck.check(dk, card);
    const ctl = '<div class="pctl dctl"><button class="chip' + (DV.mode === "grid" ? " on" : "") + '" data-act="dmode" data-v="grid">Grid</button><button class="chip' + (DV.mode === "rows" ? " on" : "") + '" data-act="dmode" data-v="rows">Rows</button><button class="chip' + (DV.mode === "text" ? " on" : "") + '" data-act="dmode" data-v="text">Text</button>' +
      '<select class="sel" data-act="dgroup" aria-label="Group by">' + [["type", "By type"], ["mv", "By mana value"], ["color", "By color"], ["none", "No groups"]].map(([k, l]) => '<option value="' + k + '"' + (DV.group === k ? " selected" : "") + ">" + l + "</option>").join("") + "</select>" +
      '<select class="sel" data-act="dsort" aria-label="Sort by">' + [["name", "Name"], ["mv", "Mana value"], ["price", "Price"]].map(([k, l]) => '<option value="' + k + '"' + (DV.sort === k ? " selected" : "") + ">" + l + "</option>").join("") + "</select></div>";
    const price = (n) => (DP.map.has(n) ? DP.map.get(n) : null);
    const sorter = { name: (a, b) => a.c.n.localeCompare(b.c.n), mv: (a, b) => MTGDeck.manaValue(a.c.m) - MTGDeck.manaValue(b.c.m) || a.c.n.localeCompare(b.c.n),
      price: (a, b) => (price(b.c.n) ?? -1) - (price(a.c.n) ?? -1) || a.c.n.localeCompare(b.c.n) }[DV.sort] || ((a, b) => a.c.n.localeCompare(b.c.n));
    const groups = new Map();
    const add = (key, x) => { if (!groups.has(key[1])) groups.set(key[1], { o: key[0], rows: [] }); groups.get(key[1]).rows.push(x); };
    const cmd = dk.commanders.map((n) => ({ n, q: 1, c: card(n) })).filter((x) => x.c);
    cmd.forEach((x) => add([-1, cmd.length > 1 ? "Commanders" : "Commander"], x));
    for (const x of dk.cards) { const c = card(x.n); if (c) add(groupKey(c), { n: x.n, q: x.q, c }); }
    const bad = (c) => chk.offColor.includes(c.n) || chk.duplicates.includes(c.n) || c.s === "banned";
    const pr = (n) => { const p = (dk.prints || {})[n]; return p && p.p ? p.p : ""; };
    const tile = (x) => '<div class="ctile dtile' + (bad(x.c) ? " bad" : "") + '" data-card="' + esc(x.n) + '" data-print="' + esc(pr(x.n)) + '">' + (x.q > 1 ? '<b class="q">' + x.q + "×</b>" : "") + (price(x.n) != null ? '<i class="pr">' + money(price(x.n)) + "</i>" : "") + "<span>" + esc(x.n) + "</span></div>";
    const row = (x) => '<div class="panel row" data-card="' + esc(x.n) + '"' + (bad(x.c) ? ' style="border-color:rgba(224,162,74,.45)"' : "") + '><div class="thumb" style="--cc:' + artColor(x.c) + '" data-img="' + esc(x.n) + '" data-kind="art" data-zoom="' + esc(x.n) + '"></div><div class="body"><h4>' + (x.q > 1 ? '<span class="qty">' + x.q + "×</span>" : "") + esc(x.n) + " " + (x.c.m ? mana(x.c.m) : "") + flags(x.c) + '</h4><div class="ty">' + esc(x.c.t) + (price(x.n) != null ? ' · <span class="price">' + money(price(x.n)) + "</span>" : "") + "</div></div></div>";
    const line = (x) => '<div class="tline' + (bad(x.c) ? " bad" : "") + '" data-card="' + esc(x.n) + '"><span class="q">' + x.q + '</span><span class="nm">' + esc(x.n) + '</span><span class="mc">' + (x.c.m ? mana(x.c.m) : "") + '</span><span class="pr">' + (price(x.n) != null ? money(price(x.n)) : "") + "</span></div>";
    let h = ctl;
    for (const [name, g] of [...groups.entries()].sort((a, b) => a[1].o - b[1].o)) {
      const rows = g.o === -1 ? g.rows : g.rows.slice().sort(sorter);
      h += '<div class="grp">' + esc(name) + " · " + rows.reduce((s2, x) => s2 + x.q, 0) + "</div>";
      h += DV.mode === "grid" ? '<div class="dgrid">' + rows.map(tile).join("") + "</div>" : DV.mode === "text" ? '<div class="panel tlist">' + rows.map(line).join("") + "</div>" : rows.map(row).join("");
    }
    if (!dk.cards.length) h += '<div class="empty">Empty deck. Switch to <b>Add cards</b> to search, or open any card and tap Add to deck.</div>';
    box.innerHTML = h;
    hydrate(box);
    lazyPrints(box);
  }
  // Deck value: the exact printing's price when the list names one, else Scryfall's default printing.
  const DP = { key: "", map: new Map(), priced: 0, total: 0, count: 0 };
  function finPrice(x, f) { for (const k of f ? [f] : ["nonfoil", "foil", "etched"]) if (x.finishes.includes(k) && x.prices[FIN[k][1]]) return +x.prices[FIN[k][1]]; return null; }
  function loadDeckPrices() {
    const dk = state.deck;
    if (!dk || !Scry.state.enabled) { const el = $("#dvalue"); if (el) el.textContent = ""; return; }
    const key = JSON.stringify([dk.commanders, dk.cards.map((x) => x.n), dk.prints || {}]);
    if (key === DP.key) return showDeckValue();
    DP.key = key;
    const list = dk.commanders.map((n) => ({ n, q: 1 })).concat(dk.cards), m = new Map();
    let left = list.length;
    if (!left) return showDeckValue();
    const done = () => {
      if (--left || DP.key !== key) return;
      DP.map = m; DP.count = list.length; DP.priced = 0; DP.total = 0;
      for (const x of list) { const u = m.get(x.n); if (u != null) { DP.priced++; DP.total += u * x.q; } }
      showDeckValue();
      if (DV.sort === "price") renderDeckCards(); else patchPrices();
    };
    const byName = (n) => Scry.get(n, (img) => { m.set(n, img && img.usd != null ? img.usd : null); done(); });
    for (const x of list) {
      const p = (dk.prints || {})[x.n];
      if (p && p.p) { const i = p.p.indexOf("/"); Scry.getPrint(p.p.slice(0, i), p.p.slice(i + 1), (r) => { if (r) { m.set(x.n, finPrice(r, p.f)); done(); } else byName(x.n); }); }
      else byName(x.n);
    }
  }
  // put prices into the cards already drawn, so pictures don't reload
  function patchPrices() {
    const box = $("#dcards"); if (!box) return;
    box.querySelectorAll("[data-card]").forEach((el) => {
      const u = DP.map.get(el.dataset.card); if (u == null) return;
      if (el.classList.contains("dtile")) { let b = el.querySelector(".pr"); if (!b) { b = document.createElement("i"); b.className = "pr"; el.appendChild(b); } b.textContent = money(u); }
      else if (el.classList.contains("tline")) el.querySelector(".pr").textContent = money(u);
      else { const ty = el.querySelector(".ty"); if (ty && !ty.querySelector(".price")) ty.insertAdjacentHTML("beforeend", ' · <span class="price">' + money(u) + "</span>"); }
    });
  }
  function showDeckValue() {
    const el = $("#dvalue"); if (!el) return;
    el.innerHTML = DP.priced ? '<b style="color:var(--ember-hi);font-size:16px">≈ ' + money(DP.total) + "</b> market value · " + DP.priced + " of " + DP.count + " cards priced · Scryfall, without shipping or tax" : "";
  }

  // ---------- precon picker: every Commander precon in a compact list, with search, filters and sort ----------
  // Light on loading: it needs only precons.json (the deck lists) and a tiny price file, not the big per-set card lists
  // the Sets tab loads. Pictures aren't fetched; each row shows the set symbol, which the browser keeps.
  const PP = { data: null, promise: null }, PRE = { list: null, promise: null };
  const PCI = { q: "", set: "", year: "", sort: "new", ci: "", open: false };
  const precList = () => PRE.list || (SETS.data && SETS.data.precons) || null;
  function ensurePre() {
    if (SETS.data) PRE.list = SETS.data.precons;
    if (!PRE.promise) PRE.promise = (async () => {
      const get = (opt) => fetch("data/precons.json" + DATA_V, opt).then((x) => { if (!x.ok) throw new Error("the server answered " + x.status); return x.json(); });
      let pc = await get();
      if (pc.n !== undefined && pc.n !== CARDS.length) pc = await get({ cache: "reload" });
      if (pc.n !== undefined && pc.n !== CARDS.length) throw new Error("deck data is from a different update; reload in a few minutes");
      if (!PRE.list) { PRE.list = pc.d || pc; PRE.list.forEach((p, i) => { p.i = i; }); }
    })().catch((e) => { PRE.promise = null; throw e; });
    return PRE.promise;
  }
  function ensurePP() {
    if (!PP.promise) PP.promise = fetch("data/precon-prices.json" + DATA_V).then((x) => (x.ok ? x.json() : null)).then((j) => { PP.data = j; }).catch(() => { PP.data = null; });
    return PP.promise;
  }
  function openPrecons() { openSheet({ type: "precons", q: "", set: "", year: "", sort: "new", ci: "" }); }
  const ppOf = (p) => (PP.data && PP.data.d && PP.data.d[p.s + ":" + p.n]) || null;
  const ciOf = (p) => "WUBRG".split("").filter((x) => (p.cmd || []).some((r) => CARDS[r[1]].ci.includes(x))).join("");
  function preconsView() { return '<div id="prebox" data-pcroot="sheet"><div class="d">Loading the precon list…</div></div>'; }
  // the deck a precon makes, with each card's printing; the picker and "Copy to Decks" both use it
  function preDeck(p) {
    const cards = [];
    for (const r of p.main || []) { const n = CARDS[r[1]].n, x = cards.find((y) => y.n === n); if (x) x.q += r[0]; else cards.push({ n, q: r[0] }); }
    const deck = { commanders: (p.cmd || []).map((r) => CARDS[r[1]].n), cards, prints: {} };
    for (const r of (p.cmd || []).concat(p.main || [])) { const n = CARDS[r[1]].n; if (!deck.prints[n] && r[2] && r[3] != null) deck.prints[n] = { p: String(r[2]).toLowerCase() + "/" + r[3] }; }
    return deck;
  }
  // fills `root` (the sheet or the field above the import box); s holds its search and filter choices
  function preOpen(root, s) {
    if (!root) return;
    if (!precList()) root.innerHTML = '<div class="d">Loading the precon list…</div>';
    ensurePre().then(() => { preDraw(root, s); ensurePP().then(() => { if (document.contains(root)) preList(root, s); }); })
      .catch((e) => { root.innerHTML = '<div class="d">Could not load the precon list: ' + esc(e.message || e) + '</div><div class="chips"><button class="btn small" data-pc="retry">Try again</button></div>'; });
  }
  function preDraw(root, s) {
    const all = precList().filter((p) => p.y === "cmd");
    const sets = [...new Map(all.slice().sort((a, b) => (a.d < b.d ? 1 : -1)).map((p) => [p.s, p.sn])).entries()];
    const years = [...new Set(all.map((p) => p.d.slice(0, 4)))].sort().reverse();
    const opt = (val, label, cur) => '<option value="' + esc(val) + '"' + (cur === val ? " selected" : "") + ">" + esc(label) + "</option>";
    const n = (s.set ? 1 : 0) + (s.year ? 1 : 0) + (s.ci ? 1 : 0) + (s.sort !== "new" ? 1 : 0);
    root.innerHTML = '<div class="prehead"><div class="field"><input type="search" class="pcq" data-pc="q" value="' + esc(s.q) + '" placeholder="Search precons" autocomplete="off" autocapitalize="none" enterkeyhint="search" aria-label="Search precons by deck or commander"></div>' +
      '<button class="chip pcfbtn' + (s.fopen || n ? " on" : "") + '" data-pc="filters" aria-expanded="' + !!s.fopen + '">Filters' + (n ? " · " + n : "") + (s.fopen ? " ▴" : " ▾") + "</button></div>" +
      (s.fopen ? '<div class="pcfilters"><div class="pctl"><select class="sel" data-pc="set" aria-label="Set">' + opt("", "All sets", s.set) + sets.map(([c, nm]) => opt(c, nm, s.set)).join("") + "</select>" +
        '<select class="sel" data-pc="year" aria-label="Year">' + opt("", "Any year", s.year) + years.map((y) => opt(y, y, s.year)).join("") + "</select>" +
        '<select class="sel" data-pc="sort" aria-label="Sort">' + [["new", "Newest"], ["old", "Oldest"], ["name", "Name"], ["high", "Priciest"], ["low", "Cheapest"]].map(([k, l]) => opt(k, l, s.sort)).join("") + "</select></div>" +
        '<div class="chips pcci">' + "WUBRGC".split("").map((c) => '<button class="chip' + (s.ci.includes(c) ? " on" : "") + '" data-pc="ci" data-v="' + c + '" aria-pressed="' + s.ci.includes(c) + '">' + mana("{" + c + "}") + "</button>").join("") +
        (s.ci ? '<span class="d" style="align-self:center;font-size:12px">' + (s.ci === "C" ? "colorless decks" : "has these colors") + "</span>" : "") + "</div></div>" : "") +
      '<div class="pclist" style="margin-top:8px"></div>';
    preList(root, s);
  }
  function preList(root, s) {
    const el = root.querySelector(".pclist"); if (!el) return;
    const q = MTGDeck.norm(s.q || "");
    let rows = precList().filter((p) => p.y === "cmd");
    if (s.set) rows = rows.filter((p) => p.s === s.set);
    if (s.year) rows = rows.filter((p) => p.d.startsWith(s.year));
    if (s.ci) rows = rows.filter((p) => { const ci = ciOf(p); return s.ci === "C" ? ci === "" : [...s.ci].every((x) => ci.includes(x)); });
    if (q) rows = rows.filter((p) => MTGDeck.norm(p.n + " " + p.sn + " " + (p.cmd || []).map((r) => CARDS[r[1]].n).join(" ")).includes(q));
    const val = (p) => (ppOf(p) || [null])[0];
    const by = { new: (a, b) => (a.d < b.d ? 1 : a.d > b.d ? -1 : a.n.localeCompare(b.n)), old: (a, b) => (a.d > b.d ? 1 : a.d < b.d ? -1 : a.n.localeCompare(b.n)), name: (a, b) => a.n.localeCompare(b.n),
      high: (a, b) => (val(b) ?? -1) - (val(a) ?? -1), low: (a, b) => (val(a) ?? 1e9) - (val(b) ?? 1e9) }[s.sort];
    rows = rows.slice().sort(by);
    el.innerHTML = '<div class="d" style="margin:0 2px 6px;font-size:12px">' + rows.length + " precon" + (rows.length === 1 ? "" : "s") + (PP.data ? " · ≈ market value, updated " + esc(shortDate(PP.data.u)) + ", no shipping or tax" : "") + "</div>" +
      (rows.length ? '<div class="pcl">' + rows.map((p) => {
        const ci = ciOf(p), pv = ppOf(p);
        return '<div class="pcr" data-pc="pick" data-i="' + p.i + '" role="button" tabindex="0">' + symbol(p.s) + '<div class="body"><b>' + esc(p.n) + "</b>" +
          '<span class="sub"><span class="cm">' + (p.cmd ? esc(p.cmd.map((r) => CARDS[r[1]].n).join(" + ")) : "No commander listed") + '</span><span class="pp">' + mana([...ci].map((x) => "{" + x + "}").join("")) + " " + esc(p.d.slice(0, 4)) + "</span></span></div>" +
          '<div class="side">' + (pv ? '<span class="price">≈ ' + money(pv[0]) + "</span>" : "") + '<button class="lnk" data-pc="cards" data-i="' + p.i + '">Cards ›</button></div></div>';
      }).join("") + "</div>" : '<div class="empty">No precon matches. Clear a filter or the search.</div>');
  }
  // shared by the sheet and the field above the import box
  (function () {
    const ctx = (el) => { const r = el.closest("[data-pcroot]"); return r ? { root: r, s: r.dataset.pcroot === "sheet" ? stack[stack.length - 1] : PCI, inline: r.dataset.pcroot === "inline" } : null; };
    let timer;
    document.addEventListener("input", (e) => {
      if (e.target.dataset.pc !== "q") return;
      const c = ctx(e.target); if (!c) return;
      c.s.q = e.target.value; clearTimeout(timer); timer = setTimeout(() => preList(c.root, c.s), 150);
    });
    document.addEventListener("change", (e) => {
      const k = e.target.dataset.pc; if (!k || k === "q") return;
      const c = ctx(e.target); if (!c) return;
      c.s[k] = e.target.value; preDraw(c.root, c.s);
    });
    const onPick = (el) => {
      const c = ctx(el), k = el.closest("[data-pc]").dataset.pc;
      if (!c) return;
      if (k === "retry") return preOpen(c.root, c.s);
      if (k === "filters") { c.s.fopen = !c.s.fopen; return preDraw(c.root, c.s); }
      if (k === "ci") { const v = el.closest("[data-pc]").dataset.v; c.s.ci = c.s.ci.includes(v) ? c.s.ci.replace(v, "") : v === "C" ? "C" : c.s.ci.replace("C", "") + v; return preDraw(c.root, c.s); }
      const i = +el.closest("[data-i]").dataset.i;
      if (k === "cards") return ensureSets().then(() => openSheet({ type: "deck", i }));
      if (k === "pick") return c.inline ? preFill(i) : copyPrecon(i);
    };
    document.addEventListener("click", (e) => { const t = e.target.closest("[data-pc]"); if (t && t.closest("[data-pcroot]") && !["q", "set", "year", "sort"].includes(t.dataset.pc)) { e.stopPropagation(); onPick(e.target); } }, true);
    document.addEventListener("keydown", (e) => { if ((e.key === "Enter" || e.key === " ") && e.target.dataset && e.target.dataset.pc === "pick") { e.preventDefault(); onPick(e.target); } });
  })();
  // the field above the import box: picking a deck fills the box with its list, to change or import
  function preField() {
    PCI.open = false;
    return '<button class="pcfield" data-act="prefield" aria-expanded="' + PCI.open + '"><span>' + (PCI.picked ? esc(PCI.picked) : "Pick a Commander precon…") + '</span><i aria-hidden="true">' + (PCI.open ? "▴" : "▾") + '</i></button>' +
      '<div id="prefield" data-pcroot="inline" class="prepanel' + (PCI.open ? "" : " hidden") + '"></div>';
  }
  function preToggle() {
    PCI.open = !PCI.open;
    const b = $("[data-act=prefield]"), box = $("#prefield"); if (!b || !box) return;
    b.setAttribute("aria-expanded", PCI.open); b.lastChild.textContent = PCI.open ? "▴" : "▾";
    box.classList.toggle("hidden", !PCI.open);
    if (PCI.open) preOpen(box, PCI);
  }
  function preFill(i) {
    const p = precList()[i], ta = $("#deckText"); if (!p || !ta) return;
    ta.value = MTGDeck.exportText(preDeck(p));
    PCI.open = false; PCI.picked = p.n;
    $("#pcnote").textContent = p.n + " (" + p.sn + ") is in the box below. Change anything you like, then tap Import.";
    preToggleClosed();
    ta.scrollIntoView({ block: "center", behavior: "smooth" });
  }
  function preToggleClosed() {
    const b = $("[data-act=prefield]"), box = $("#prefield"); if (!b || !box) return;
    b.setAttribute("aria-expanded", "false"); b.lastChild.textContent = "▾"; b.firstChild.textContent = PCI.picked || "Pick a Commander precon…"; box.classList.add("hidden");
  }

  // ---------- precon timeline: Commander precons per year (Sets > Precon timeline) ----------
  // The counts, sets, dates and commanders are computed from precons.json (timeline.js), which the refresh job rebuilds,
  // so new decks appear on their own. Hand-kept: data/precon-themes.json and data/precon-upcoming.json.
  const TL = { extra: null, promise: null, rows: null, list: null, partial: false, checked: 0 };
  // The summaries and the announced list are extras: if either fails to load the screen still works, but the failure isn't kept, so the next open tries again.
  function ensureTL() {
    if (!TL.promise) {
      let failed = false;
      const get = (f) => fetch("data/" + f + ".json" + DATA_V).then((x) => { if (!x.ok) throw new Error("status " + x.status); return x.json(); }).catch(() => { failed = true; return null; });
      TL.promise = Promise.all([get("precon-themes"), get("precon-upcoming")]).then(([th, up]) => {
        TL.extra = { themes: (th && th.t) || {}, up: (up && up.decks) || [] }; TL.rows = null; TL.partial = failed;
        if (failed) TL.promise = null;
      });
    }
    return TL.promise;
  }
  const tlRows = () => { const l = precList(); if (!TL.rows || TL.list !== l) { TL.list = l; TL.rows = MTGTimeline.rows(l, (i) => CARDS[i].n, TL.extra); } return TL.rows; };
  const tlOpts = (v) => ({ from: v.f, to: v.t, sl: v.sl, ce: v.ce, q: v.q });
  const newTimeline = () => ({ type: "timeline", from: null, to: null, sl: "include", ce: false, q: "" });   // from/to null = the data's first/last year
  function timelineView() { return '<div id="tlbox"><div class="d">Loading the precon list…</div></div>'; }
  function tlOpen(root, v) {
    if (!root) return;
    if (!precList()) root.innerHTML = '<div class="d">Loading the precon list…</div>';
    Promise.all([ensurePre(), ensureTL()]).then(() => { if (!document.contains(root)) return; tlDraw(root, v); tlCheck(root, v, false); })
      .catch((e) => { root.innerHTML = '<div class="d">Could not load the precons: ' + esc(e.message || e) + '</div><div class="chips"><button class="btn small" data-tl="retry">Try again</button></div>'; });
  }
  // the whole screen: search, filters, then the chart and the list of decks
  function tlDraw(root, v) {
    const all = tlRows(), span = MTGTimeline.years(all);
    if (!span) { root.innerHTML = '<div class="empty">No precon data to show yet.</div>'; return; }
    v.lo = span[0]; v.hi = span[1];
    v.f = v.from == null ? v.lo : Math.min(Math.max(v.from, v.lo), v.hi);
    v.t = v.to == null ? v.hi : Math.min(Math.max(v.to, v.lo), v.hi);
    if (v.f > v.t) v.t = v.f;
    if (v.yr === undefined) v.yr = MTGTimeline.defaultYear(all, TODAY, v.f, v.t);
    else if (v.yr !== null && (v.yr < v.f || v.yr > v.t)) v.yr = null;
    const yrs = []; for (let y = v.lo; y <= v.hi; y++) yrs.push(y);
    const opt = (y, cur) => '<option value="' + y + '"' + (y === cur ? " selected" : "") + ">" + y + "</option>";
    const seg = (val, label) => '<button class="chip' + (v.sl === val ? " on" : "") + '" data-tl="sl" data-v="' + val + '" aria-pressed="' + (v.sl === val) + '">' + label + "</button>";
    root.innerHTML = '<div class="d tlintro">Every Commander precon in the data, by release year. Tap a bar to see that year.</div>' +
      '<div class="prehead"><div class="field"><input type="search" data-tl="q" value="' + esc(v.q) + '" placeholder="Search decks, commanders, themes, cards" autocomplete="off" autocapitalize="none" enterkeyhint="search" aria-label="Search precons by deck, commander, theme or card"></div></div>' +
      '<div class="tlctl"><select class="sel" data-tl="from" aria-label="From year">' + yrs.map((y) => opt(y, v.f)).join("") + '</select><span class="d">to</span><select class="sel" data-tl="to" aria-label="To year">' + yrs.map((y) => opt(y, v.t)).join("") + "</select></div>" +
      '<div class="chips" role="group" aria-label="Secret Lair decks"><span class="d tll">Secret Lair</span>' + seg("hide", "Hide") + seg("include", "Include") + seg("only", "Only") +
      '<button class="chip' + (v.ce ? " on" : "") + '" data-tl="ce" aria-pressed="' + !!v.ce + '">Collector’s Editions</button></div>' +
      '<div class="tlchartbox"></div><div class="tlpanel" aria-live="polite"></div><div class="d tlstamp"></div><div class="d tlnote" role="status"></div>';
    tlChart(root, v); tlPanel(root, v); tlStamp(root);
  }
  // one bar per year: Commander decks and Secret Lair decks stacked. The bars ignore the search box.
  function tlChart(root, v) {
    const el = root.querySelector(".tlchartbox"); if (!el) return;
    const c = MTGTimeline.counts(tlRows(), tlOpts(v)), tot = (x) => x.r + x.s;
    const max = Math.max(1, ...[...c.values()].map(tot)), H = 120, hpx = (n) => (n ? Math.max(2, Math.round((n / max) * H)) : 0);
    let bars = "", labels = "";
    for (const [y, x] of c) {
      const t = tot(x);
      bars += '<button type="button" class="tlcol" data-tl="year" data-y="' + y + '" aria-pressed="' + (v.yr === y) + '"' + (t ? "" : " disabled") + ' aria-label="' + y + ": " + t + " deck" + (t === 1 ? "" : "s") + '">' +
        '<span class="tlval">' + (t || "") + '</span><span class="tlstack"><i class="s" style="height:' + hpx(x.s) + 'px"></i><i class="r" style="height:' + hpx(x.r) + 'px"></i></span></button>';
      labels += '<span class="' + (v.yr === y ? "on" : "") + '">’' + String(y).slice(2) + "</span>";
    }
    const grid = "grid-template-columns:repeat(" + c.size + ",minmax(0,1fr))";
    el.innerHTML = '<div class="d tllegend"><span><i class="tlk r"></i>Commander decks</span><span><i class="tlk s"></i>Secret Lair</span></div>' +
      '<div class="tlbars" style="' + grid + '">' + bars + '</div><div class="tlyrs" style="' + grid + '" aria-hidden="true">' + labels + "</div>";
  }
  // the decks of the chosen year (or of every year in range), grouped by set
  function tlPanel(root, v) {
    const el = root.querySelector(".tlpanel"); if (!el) return;
    const list = MTGTimeline.visible(tlRows(), tlOpts(v), true).filter((r) => v.yr == null || r.y === v.yr);
    const title = v.yr != null ? v.yr : v.f === v.t ? v.f : v.f + "–" + v.t;
    let h = '<div class="tlhead"><h3>' + title + '</h3><span class="d">' + list.length + " deck" + (list.length === 1 ? "" : "s") + (v.q ? " matching “" + esc(v.q) + "”" : "") + "</span>" +
      (v.yr != null ? '<button class="tlall" data-tl="allyears">Show all years</button>' : "") + "</div>";
    if (!list.length) h += '<div class="empty">No decks match. Widen the years, change a filter or clear the search.</div>';
    for (const g of MTGTimeline.groups(list)) {
      const f = g[0];
      h += '<div class="tlset">' + (f.s ? symbol(f.s) : "") + "<b>" + esc(f.sl ? "Secret Lair Commander decks" : f.sn) + '</b><span class="d">' + (f.sl ? g.length + " deck" + (g.length === 1 ? "" : "s") : esc(shortDate(f.d)) + (g.length > 1 ? " · " + g.length + " decks" : "")) + '</span></div><div class="pcl">' +
        g.map((r) => {
          const ci = r.p ? ciOf(r.p) : "", go = r.i >= 0 ? ' data-tl="deck" data-i="' + r.i + '" role="button" tabindex="0"' : "";
          const tag = (r.ann ? '<span class="ktag up">Announced</span>' : r.d > TODAY ? '<span class="ktag up">Upcoming</span>' : "") + (r.ce ? '<span class="ktag">Collector’s</span>' : "");
          return '<div class="pcr tlr' + (go ? "" : " ann") + '"' + go + '><div class="body"><b>' + esc(r.n) + "</b>" + tag +
            '<span class="sub"><span class="cm">' + (r.cmd.length ? esc(r.cmd.join(" + ")) : "No commander listed") + '</span><span class="pp">' + mana([...ci].map((x) => "{" + x + "}").join("")) + " " + esc(shortDate(r.d)) + "</span></span>" +
            (r.th ? '<span class="tth">' + esc(r.th) + "</span>" : "") + "</div>" + (go ? '<div class="side"><span class="lnk">Cards ›</span></div>' : "") + "</div>";
        }).join("") + "</div>";
    }
    el.innerHTML = h;
  }
  function tlStamp(root) {
    const el = root.querySelector(".tlstamp"); if (!el) return;
    const built = DATA_V ? decodeURIComponent(DATA_V.slice(3)).slice(0, 10) : "", out = MTGTimeline.latest(tlRows(), TODAY);
    el.innerHTML = (built && /^\d{4}-\d{2}-\d{2}$/.test(built) ? "Deck data from " + esc(shortDate(built)) + ". " : "") + (out ? "Newest released deck: <b>" + esc(out.n) + "</b> (" + esc(shortDate(out.d)) + "). " : "") +
      'The counts are worked out from the data, which is rebuilt about every 6 hours; a new deck shows up once the card source lists it. <button class="tllink" data-tl="check">Check for new decks</button>' +
      (TL.partial ? " The deck summaries couldn’t load; close and reopen this page to try again." : "");
  }
  // the Secret Lair and Collector's Edition buttons, updated in place so the search box and the page stay put
  function tlChips(root, v) {
    root.querySelectorAll("[data-tl=sl]").forEach((b) => { const on = b.dataset.v === v.sl; b.classList.toggle("on", on); b.setAttribute("aria-pressed", on); });
    const ce = root.querySelector("[data-tl=ce]"); if (ce) { ce.classList.toggle("on", !!v.ce); ce.setAttribute("aria-pressed", !!v.ce); }
  }
  // Is there a newer data build than the one this page loaded? Checked when the screen opens and when you come back to the app (at most every 5 minutes), or on tap.
  // A new build means new card positions too, so the page asks for a reload instead of mixing old and new data.
  async function tlCheck(root, v, manual) {
    if (!manual && Date.now() - TL.checked < 300000) return;
    TL.checked = Date.now();
    const note = root.querySelector(".tlnote"); if (!note) return;
    if (manual) note.textContent = "Checking…";
    const st = (await fetch("data/built-at.txt", { cache: "no-store" }).then((x) => (x.ok ? x.text() : "")).catch(() => "")).trim();
    if (!document.contains(note)) return;
    const have = DATA_V ? decodeURIComponent(DATA_V.slice(3)) : "";
    if (!st) { note.textContent = manual ? "Couldn't check just now. Try again in a minute." : ""; return; }
    if (have && st !== have) note.innerHTML = 'New deck data is ready. <button class="tllink" data-tl="reload">Reload to see it</button>';
    else note.textContent = manual ? "You have the newest data." : "";
  }
  (function () {
    const sheet = $("#sheet-root");
    const cur = (e) => { const b = e.target.closest && e.target.closest("#tlbox"), v = stack[stack.length - 1]; return b && v && v.type === "timeline" ? { b, v } : null; };
    let timer;
    sheet.addEventListener("input", (e) => {
      if (e.target.dataset.tl !== "q") return;
      const c = cur(e); if (!c) return;
      c.v.q = e.target.value; clearTimeout(timer); timer = setTimeout(() => { tlPanel(c.b, c.v); saveNav(); }, 150);
    });
    sheet.addEventListener("change", (e) => {
      const k = e.target.dataset.tl; if (k !== "from" && k !== "to") return;
      const c = cur(e); if (!c) return;
      const n = +e.target.value, v = c.v;
      if (k === "from") { v.from = n; if (n > v.t) v.to = n; } else { v.to = n; if (n < v.f) v.from = n; }
      if (v.from === v.lo) v.from = null;
      if (v.to === v.hi) v.to = null;   // null means "to the newest year", so a year added later is included
      tlDraw(c.b, v); saveNav();
    });
    const run = (e) => {
      const c = cur(e), t = e.target.closest("[data-tl]"); if (!c || !t) return;
      const k = t.dataset.tl, v = c.v;
      if (k === "year") {
        const y = +t.dataset.y; v.yr = v.yr === y ? null : y; tlChart(c.b, v); tlPanel(c.b, v);
        const again = c.b.querySelector('.tlcol[data-y="' + y + '"]'); if (again) again.focus({ preventScroll: true });   // the chart was redrawn: keep keyboard focus on the bar
        const hd = c.b.querySelector(".tlhead"); if (hd) hd.scrollIntoView({ block: "nearest", behavior: "smooth" });
      }
      else if (k === "allyears") { v.yr = null; tlChart(c.b, v); tlPanel(c.b, v); }
      else if (k === "sl") { v.sl = t.dataset.v; tlChips(c.b, v); tlChart(c.b, v); tlPanel(c.b, v); }
      else if (k === "ce") { v.ce = !v.ce; tlChips(c.b, v); tlChart(c.b, v); tlPanel(c.b, v); }
      else if (k === "deck") { const i = +t.dataset.i; ensureSets().then(() => openSheet({ type: "deck", i })); }
      else if (k === "check") tlCheck(c.b, v, true);
      else if (k === "reload") { saveNav(); location.reload(); }
      else if (k === "retry") tlOpen(c.b, v);
      else return;
      saveNav();
    };
    sheet.addEventListener("click", run);
    sheet.addEventListener("keydown", (e) => { if ((e.key === "Enter" || e.key === " ") && e.target.dataset && e.target.dataset.tl === "deck") { e.preventDefault(); run(e); } });
    document.addEventListener("visibilitychange", () => {
      const v = stack[stack.length - 1], b = $("#tlbox");
      if (document.visibilityState === "visible" && v && v.type === "timeline" && b) tlCheck(b, v, false);
    });
  })();

  // ---------- upgrade: fancier (or cheaper) versions of the same cards, never different cards ----------
  const UPS = Object.assign({ mode: "budget", types: [], dir: "low", all: false }, store.get("upgrade", {}));
  const UP = { key: "", data: null, deflt: {}, loading: false, done: 0, total: 0, err: "" };
  const SPECIAL = /foil$|^textured$|^gilded$|neonink|oilslick|stepandcompleat|doublerainbow|galaxy/;
  const ART_TYPES = {
    borderless: ["Borderless", (p) => p.border === "borderless"],
    extended: ["Extended art", (p) => /extendedart/.test(p.frame)],
    showcase: ["Showcase", (p) => /showcase/.test(p.frame)],
    fullart: ["Full art", (p) => p.full],
    retro: ["Retro frame", (p) => p.year === "1993" || p.year === "1997"],
    foil: ["Foil", (p, f) => f === "foil"],
    etched: ["Etched", (p, f) => f === "etched"],
    sld: ["Secret Lair", (p) => p.set === "sld"],
    serialized: ["Serialized", (p) => p.ptypes.includes("serialized")],
    special: ["Special foils", (p, f) => f !== "nonfoil" && p.ptypes.some((t) => SPECIAL.test(t))],
  };
  const upList = () => { const dk = state.deck; return dk ? dk.commanders.map((n) => ({ n, q: 1 })).concat(dk.cards) : []; };
  function ensureUpgrade(v) {
    if (!Scry.state.enabled) return;
    const names = upList().map((x) => x.n), key = names.slice().sort().join("|");
    if (UP.key === key && (UP.data || UP.loading)) return;
    Object.assign(UP, { key, data: null, deflt: {}, loading: true, done: 0, total: names.length, err: "" });
    const bare = names.filter((n) => !deckPrint(n));
    const defaults = Promise.all(bare.map((n) => new Promise((r) => Scry.get(n, (img) => { if (img && img.set) UP.deflt[n] = { p: img.set + "/" + img.num }; r(); }))));
    Scry.printingsMany(names, (d, t) => { if (UP.key !== key) return; UP.done = d; UP.total = t; const el = $("#upprog"); if (el) el.innerHTML = progHTML(); })
      .then((data) => defaults.then(() => { if (UP.key !== key) return; UP.data = data; UP.loading = false; const top = stack[stack.length - 1]; if (top && top.type === "upgrade") drawSheet(); }))
      .catch((e) => { if (UP.key !== key) return; UP.loading = false; UP.key = ""; UP.err = String(e.message || e); const top = stack[stack.length - 1]; if (top && top.type === "upgrade") drawSheet(); });
  }
  const progHTML = () => '<div class="d">Loading every printing from Scryfall… ' + UP.done + " of " + UP.total + ' cards</div><div class="upbar"><i style="width:' + Math.round((100 * UP.done) / Math.max(1, UP.total)) + '%"></i></div>';
  // every (printing, finish) with a price, released already
  function versions(n) {
    const out = [];
    for (const p of (UP.data && UP.data[n]) || []) {
      if (p.date > TODAY) continue;
      for (const f of p.finishes) if (FIN[f]) { const usd = priceOf(p, f); if (usd != null) out.push({ p, f, usd }); }
    }
    return out;
  }
  function findVersion(n, sel) {
    if (!sel) return null;
    const p = ((UP.data && UP.data[n]) || []).find((x) => pkey(x) === sel.p.toLowerCase());
    if (!p) return null;
    // no finish named: non-foil, else the first finish that has a price (as the deck total does)
    const f = sel.f || ["nonfoil", "foil", "etched"].find((k) => p.finishes.includes(k) && priceOf(p, k) != null) || (p.finishes.includes("nonfoil") ? "nonfoil" : p.finishes[0]);
    return { p, f, usd: FIN[f] ? priceOf(p, f) : null };
  }
  const fitsTypes = (x) => (UPS.all ? UPS.types.every((k) => ART_TYPES[k][1](x.p, x.f)) : UPS.types.some((k) => ART_TYPES[k][1](x.p, x.f)));
  // what the upgrade picks for one card: a manual pick, else the mode's choice
  function upPick(v, n) {
    const vs = versions(n), from = findVersion(n, deckPrint(n) || UP.deflt[n]);
    if (v.manual && v.manual[n]) return { from, to: findVersion(n, v.manual[n]), manual: true };
    let pool = vs;
    if (UPS.mode === "types") { if (!UPS.types.length) return { from, to: null, note: "Pick one or more art types." }; pool = vs.filter(fitsTypes); }
    if (!pool.length) return { from, to: null, note: vs.length ? "No version of the chosen types; keeps its printing." : "No priced version on Scryfall; keeps its printing." };
    const low = UPS.mode === "budget" || (UPS.mode === "types" && UPS.dir === "low");
    const to = pool.reduce((a, b) => (low ? (b.usd < a.usd ? b : a) : (b.usd > a.usd ? b : a)));
    return { from, to };
  }
  function upChoice(v, n) {
    const r = upPick(v, n), x = r.to || r.from;
    return x ? Object.assign({ p: x.p.set + "/" + x.p.num }, x.f !== "nonfoil" ? { f: x.f } : {}) : null;
  }
  const verLabel = (x) => esc(x.p.set.toUpperCase()) + " #" + esc(x.p.num) + " · " + FIN[x.f][0].toLowerCase() + " · " + money(x.usd);
  function upgradeView(v) {
    if (!state.deck) return '<div class="empty">Load or import a deck first.</div>';
    if (!Scry.state.enabled) return '<div class="empty">Turn on card images in Settings: upgrades need Scryfall\'s printings and prices.</div>';
    let h = '<div class="d" style="margin-bottom:10px">Swaps each card for a different printing of the same card: cheaper, fancier or a look you pick. Never a different card.</div>' +
      '<div class="chips"><button class="chip' + (UPS.mode === "budget" ? " on" : "") + '" data-act="upmode" data-v="budget">Ballin\' on a budget</button><button class="chip' + (UPS.mode === "high" ? " on" : "") + '" data-act="upmode" data-v="high">High roller</button><button class="chip' + (UPS.mode === "types" ? " on" : "") + '" data-act="upmode" data-v="types">Pick art types</button></div>' +
      '<div class="d" style="font-size:12.5px;margin-top:6px">' + { budget: "The cheapest version of every card.", high: "The most expensive version of every card.", types: "Only the art types you pick, cheapest or priciest among them." }[UPS.mode] + "</div>";
    if (UP.err) return h + '<div class="panel item" style="margin-top:12px"><div class="d">Could not load printings: ' + esc(UP.err) + '</div><div class="chips"><button class="btn small" data-act="upmode" data-v="' + UPS.mode + '">Try again</button></div></div>';
    if (!UP.data) return h + '<div class="panel item" id="upprog" style="margin-top:12px">' + progHTML() + "</div>";
    const list = upList();
    if (UPS.mode === "types") {
      const have = Object.keys(ART_TYPES).map((k) => [k, list.filter((x) => versions(x.n).some((y) => ART_TYPES[k][1](y.p, y.f))).length]).filter(([, c]) => c);
      h += '<div class="chips">' + have.map(([k, c]) => '<button class="chip' + (UPS.types.includes(k) ? " on" : "") + '" data-act="uptype" data-v="' + k + '" aria-pressed="' + UPS.types.includes(k) + '">' + ART_TYPES[k][0] + " · " + c + "</button>").join("") + "</div>" +
        '<div class="chips"><button class="chip' + (UPS.dir === "low" ? " on" : "") + '" data-act="updir" data-v="low">Cheapest</button><button class="chip' + (UPS.dir === "high" ? " on" : "") + '" data-act="updir" data-v="high">Priciest</button>' +
        (UPS.types.length > 1 ? '<button class="chip' + (UPS.all ? " on" : "") + '" data-act="upall">' + (UPS.all ? "Must match all types" : "Matches any type") + "</button>" : "") + "</div>" +
        '<div class="d" style="font-size:12.5px;margin-top:4px">The number on each type is how many of your cards have one.</div>';
    }
    let before = 0, after = 0, changed = 0, kept = 0;
    const rows = list.map((x) => {
      const r = upPick(v, x.n);
      const fromUsd = r.from && r.from.usd != null ? r.from.usd : null, to = r.to;
      if (fromUsd != null) before += fromUsd * x.q;
      const toUsd = to ? to.usd : fromUsd;
      if (toUsd != null) after += toUsd * x.q;
      const same = to && r.from && pkey(to.p) === pkey(r.from.p) && to.f === r.from.f;
      if (to && !same) changed++; else kept++;
      return { x, r, d: to && fromUsd != null ? (to.usd - fromUsd) * x.q : 0, same };
    });
    rows.sort((a, b) => Math.abs(b.d) - Math.abs(a.d) || a.x.n.localeCompare(b.x.n));
    const diff = after - before;
    h += '<div class="stats"><div class="panel stat"><b>' + money(before) + '</b><span>now</span></div><div class="panel stat"><b>' + money(after) + '</b><span>after</span></div><div class="panel stat"><b style="color:' + (diff > 0 ? "var(--warn)" : "var(--good)") + '">' + (diff >= 0 ? "+" : "−") + money(Math.abs(diff)) + "</b><span>difference</span></div></div>" +
      '<div class="chips"><button class="btn primary small" data-act="upapply"' + (changed ? "" : " disabled") + ">Use these " + changed + " printing" + (changed === 1 ? "" : "s") + "</button>" + (v.manual && Object.keys(v.manual).length ? '<button class="btn small" data-act="upreset">Undo my picks</button>' : "") + "</div>" +
      '<div class="d" style="font-size:12px;margin:6px 2px 4px">' + kept + " card" + (kept === 1 ? "" : "s") + " keep their printing. Tap a card to choose its version yourself in the ring. Prices are Scryfall's market prices (TCGplayer), updated daily, without shipping or tax. Cards with no printing in the list start from Scryfall's default printing." + (v.applied ? ' <b style="color:var(--good)">Saved to your deck. Copy list now writes these printings for Moxfield.</b>' : "") + "</div>";
    h += rows.map(({ x, r, d, same }) => {
      const to = r.to, show = to || r.from, img = show && show.p.img ? show.p.img.normal : "";
      return '<div class="panel row uprow" data-card="' + esc(x.n) + '"><div class="upimg" style="background-image:url(&quot;' + esc(img) + '&quot;)"></div><div class="body"><h4>' + (x.q > 1 ? '<span class="qty">' + x.q + "×</span>" : "") + esc(x.n) + (r.manual ? ' <span class="badge up">your pick</span>' : "") + "</h4>" +
        '<div class="ty">Now: ' + (r.from && r.from.usd != null ? verLabel(r.from) : r.from ? esc(r.from.p.set.toUpperCase()) + " #" + esc(r.from.p.num) + " · no price" : "printing unknown") + "</div>" +
        (to && !same ? '<div class="ty" style="color:var(--text)">→ <b>' + verLabel(to) + "</b>" + (d ? ' <span class="' + (d > 0 ? "upmore" : "upless") + '">' + (d > 0 ? "+" : "−") + money(Math.abs(d)) + "</span>" : "") + "</div>"
          : '<div class="ty">' + (to ? "Already the pick." : esc(r.note || "Keeps its printing.")) + "</div>") + "</div></div>";
    }).join("");
    return h;
  }
  function applyUpgrade(v) {
    const dk = state.deck; if (!dk || !UP.data) return;
    const prints = Object.assign({}, dk.prints);
    for (const x of upList()) { const r = upPick(v, x.n); if (r.to) prints[x.n] = Object.assign({ p: r.to.p.set + "/" + r.to.p.num }, r.to.f !== "nonfoil" ? { f: r.to.f } : {}); }
    dk.prints = prints; v.manual = {}; v.applied = true;
    saveDeck(); drawSheet();
  }

  function deckIdentity() {
    const dk = state.deck; if (!dk || !dk.commanders.length) return null;
    return dk.commanders.map(card).filter(Boolean).map((c) => c.ci).join("");
  }
  function renderDeckSearch() {
    const q = $("#dq").value.trim(), el = $("#dresults"), within = deckIdentity();
    $("#dq").placeholder = within != null ? "Search within " + (within || "colorless") + " · Commander legal" : "Search Commander-legal cards";
    if (!q) { $("#dcount").textContent = ""; el.innerHTML = ""; return; }
    const out = filterCards(q, { legal: true, within });
    $("#dcount").textContent = out.length.toLocaleString() + " card" + (out.length === 1 ? "" : "s") + (within != null ? " in your colors" : "");
    const inDeck = new Set(state.deck ? state.deck.cards.map((x) => x.n).concat(state.deck.commanders) : []);
    el.innerHTML = out.slice(0, 40).map((c) => rowHTML(c, '<button class="btn small act" data-plus="' + esc(c.n) + '"' + (inDeck.has(c.n) && !/\bBasic\b/.test(c.t) ? " disabled>In deck" : ">+ Add") + "</button>")).join("");
    hydrate(el);
  }
  function renderSuggest() {
    const el = $("#suggest");
    if (!state.deck || (!state.deck.cards.length && !state.deck.commanders.length)) { el.innerHTML = '<div class="panel item"><div class="d">Import or start a deck first. Suggestions read your list and look for cards that trigger on what your deck does, or do what your deck triggers on.</div></div>'; return; }
    if (!state.suggestions) { el.innerHTML = '<div class="panel item"><div class="d">Reads your list for what it does (lands entering, drawing, tokens, counters…) and finds cards in your colors that use it. Based on card wording only, not popularity.</div><div class="chips"><button class="btn primary small" data-act="suggest">Find suggestions</button></div></div>'; return; }
    const s = state.suggestions;
    const inDeck = new Set(state.deck.cards.map((x) => x.n));
    el.innerHTML = s.items.length ? s.items.map((x) => { const c = card(x.n); return c ? rowHTML(c, '<button class="btn small act" data-plus="' + esc(c.n) + '"' + (inDeck.has(c.n) ? " disabled>In deck" : ">+ Add") + "</button>", x.why) : ""; }).join("")
      : '<div class="panel item"><div class="d">No clear synergies found in the wording yet. Add more cards and try again.</div></div>';
    hydrate(el);
  }
  function runSuggest() {
    $("#suggest").innerHTML = '<div class="panel item"><div class="d">Reading your deck…</div></div>';
    setTimeout(() => { state.suggestions = MTGDeck.suggest(state.deck, CARDS, card, MTGEngine, anCache, { limit: 30 }); renderSuggest(); }, 30);
  }

  // ---------- known combos (Commander Spellbook), fetched the first time Decks shows a deck ----------
  const COMBOS = { ix: null, updated: "", promise: null, error: "", all: false };
  function ensureCombos() {
    if (COMBOS.ix || COMBOS.promise || COMBOS.error) return;
    // not versioned like the card files: it carries its own card names, so the browser can keep it until it really changes
    COMBOS.promise = fetch("data/combos.json").then((x) => { if (!x.ok) throw new Error("the combo list is not on the site yet"); return x.json(); })
      .then((j) => { COMBOS.ix = MTGCombos.index(j, card); COMBOS.updated = j.updated || ""; })
      .catch((e) => { COMBOS.error = String(e.message || e); })
      .then(() => { COMBOS.promise = null; renderCombos(); });
  }
  function comboHTML(c) {
    const b = c.bracket;
    return '<div class="panel item"><div class="chain">' + c.cards.map((n) => '<span class="n" data-card="' + esc(n) + '">' + (c.copies[n] ? c.copies[n] + "× " : "") + esc(n) + "</span>").join('<span class="e">+</span>') + "</div>" +
      '<div style="margin-top:8px">' + (c.results.length ? "<b>" + esc(c.results[0]) + "</b>" + c.results.slice(1, 4).map((r) => " · " + esc(r)).join("") + (c.results.length > 4 ? " · +" + (c.results.length - 4) + " more" : "") : "No listed result") + "</div>" +
      (c.needs.length ? '<div class="warnline" style="margin-top:4px">Also needs: ' + mana(c.needs.join("; ")) + "</div>" : "") +
      (c.commander.length ? '<div class="warnline" style="margin-top:4px">Needs ' + esc(c.commander.join(" and ")) + " as your commander</div>" : "") +
      '<div class="d" style="margin-top:6px">' + (b ? (b[1] ? "Bracket " + b[1] + " · " + esc(b[0]) : esc(b[0]) + " in Commander") + " · " : "") + "in about " + c.pop.toLocaleString() + " deck" + (c.pop === 1 ? "" : "s") +
      ' · <a class="rl" href="' + esc(c.url) + '" target="_blank" rel="noopener">Steps ↗</a></div></div>';
  }
  // Fills the Combos block on the deck page and the one-card-away list beside the suggestions.
  function renderCombos() {
    const box = $("#dcombos"), near = $("#nearcombo");
    if (!window.MTGCombos || (!box && !near)) return;
    const dk = state.deck, enough = dk && dk.cards.length + dk.commanders.length > 1;
    const note = (t, retry) => '<div class="panel item"><div class="d">' + t + "</div>" + (retry ? '<div class="chips"><button class="btn small" data-act="combos">Try again</button></div>' : "") + "</div>";
    if (!enough) { if (box) box.innerHTML = ""; if (near) near.innerHTML = note("Add a few cards first. This lists single cards that would finish a known combo with cards already in your deck."); return; }
    if (!COMBOS.ix) {
      if (curTab === "decks") ensureCombos();
      const t = COMBOS.error ? note("Could not load the combo list: " + esc(COMBOS.error) + ".", true) : note("Checking Commander Spellbook's list of known combos…");
      if (box) box.innerHTML = '<section class="block"><h2>Combos</h2>' + t + "</section>";
      if (near) near.innerHTML = t;
      return;
    }
    const r = MTGCombos.check(COMBOS.ix, dk, { identity: deckIdentity(), limit: 20 });
    const when = COMBOS.updated ? ", updated " + esc(shortDate(COMBOS.updated)) : "";
    if (box) {
      const shown = COMBOS.all ? r.have : r.have.slice(0, 5);
      box.innerHTML = '<section class="block"><h2>Combos · ' + r.have.length + "</h2>" + (r.have.length ? shown.map(comboHTML).join("") : note("No known combo is complete in this deck.")) +
        (r.have.length > 5 ? '<div class="chips" style="padding-top:2px"><button class="btn small" data-act="combos-all">' + (COMBOS.all ? "Show fewer" : "Show all " + r.have.length) + "</button></div>" : "") +
        '<div class="d" style="font-size:12px;margin-top:6px">Known combos from Commander Spellbook' + when + ". Brackets and deck counts are its estimates; check each step against the cards." + (r.nearCount ? " " + r.nearCount + " card" + (r.nearCount === 1 ? "" : "s") + " would each finish another: see Add cards." : "") + "</div></section>";
    }
    if (near) {
      near.innerHTML = r.near.length ? r.near.map((g) => {
        const c = card(g.n), top = g.combos[0];
        return rowHTML(c, '<button class="btn small act" data-plus="' + esc(c.n) + '">+ Add</button>', "Finishes " + g.count + " known combo" + (g.count === 1 ? "" : "s") + ". With " + top.cards.filter((n) => n !== g.n).join(" + ") + ": " + (top.results[0] || "a combo") + (top.needs.length ? " (also needs " + top.needs.join("; ") + ")" : "") + ".");
      }).join("") + (r.nearCount > r.near.length ? '<div class="d" style="margin:6px 2px">' + (r.nearCount - r.near.length) + " more cards would each finish a less common combo.</div>" : "")
        : note("No single card would finish a known combo with this deck" + (deckIdentity() != null ? " in your commander's colors" : "") + ".");
      hydrate(near);
    }
  }

  // ---------- sets timeline ----------
  const SETS = { data: null, loading: false, legend: new Set(), f: { kinds: new Set(["main", "commander", "secret", "reprint", "jumpstart", "draft", "other"]), ci: new Set(), type: "", mv: "", rar: new Set(), hidden: false } };
  const KINDS = { main: "Main", commander: "Commander", secret: "Secret Lair", reprint: "Reprint", jumpstart: "Jumpstart", draft: "Horizons & draft", other: "Other" };
  const RAR = ["L", "C", "U", "R", "M", "S"], RAR_NAME = ["Basic", "Common", "Uncommon", "Rare", "Mythic", "Special"];
  const TODAY = new Date().toISOString().slice(0, 10);
  // Set symbol from Scryfall; brand-new and upcoming sets may not have one yet, so the set code shows instead.
  const symbol = (code) => '<div class="sym"><img loading="lazy" alt="" src="https://svgs.scryfall.io/sets/' + esc(code) + '.svg" onerror="this.replaceWith(Object.assign(document.createElement(\'span\'),{className:\'symcode\',textContent:\'' + esc(code.toUpperCase().slice(0, 4)) + '\'}))"></div>';
  let MV = null;
  function ensureSets() {
    if (!SETS.promise) SETS.promise = loadSets();
    return SETS.promise;
  }
  async function loadSets() {
    try {
      // set lists point at cards by position, so they must come from the same build as the card file
      const get = (f, opt) => fetch("data/" + f + ".json" + DATA_V, opt).then((x) => x.json());
      let [sets, sc, pc] = await Promise.all([get("sets"), get("setcards"), get("precons"), sxData()]);
      const fresh = (j) => j.n === undefined || j.n === CARDS.length;
      if (!fresh(sc) || !fresh(pc)) [sc, pc] = await Promise.all([get("setcards", { cache: "reload" }), get("precons", { cache: "reload" })]);
      if (!fresh(sc) || !fresh(pc)) throw new Error("set data is from a different update; reload in a few minutes");
      const setcards = sc.s || sc, precons = pc.d || pc;
      sxFix(precons, SX.slx);   // Secret Lair drops get Scryfall's first-sale dates
      const precBySet = new Map();
      precons.forEach((p, i) => { p.i = i; if (p.y === "cmd") { if (!precBySet.has(p.s)) precBySet.set(p.s, []); precBySet.get(p.s).push(p); } });
      SETS.data = { sets, setcards, precons, precBySet, byCode: new Map(sets.map((s) => [s.c, s])) };
      MV = CARDS.map((c) => MTGDeck.manaValue(c.m));
      initSetFilters(); renderTimeline();
    } catch (e) { $("#timeline").innerHTML = '<div class="panel item">Could not load the set data: ' + esc(e.message || e) + '</div>'; SETS.promise = null; }
  }
  function initSetFilters() {
    const f = SETS.f;
    $("#setfilters").innerHTML = '<button class="chip hlchip" id="shl">\u2605 Headliners</button><button class="chip" id="ssx">Secret Lair</button><button class="chip" id="ssl">Sealed deals</button><button class="chip" id="stl">Precon timeline</button><button class="chip" id="sfbtn">Filters</button><div class="chips hidden" id="sfbody" style="width:100%">' + Object.entries(KINDS).map(([k, v]) => '<button class="chip on" data-kind="' + k + '">' + v + "</button>").join("") +
      ["W", "U", "B", "R", "G", "C"].map((c) => '<button class="chip" data-ci="' + c + '" aria-label="' + c + '"><i class="ms ' + c + '">' + c + "</i></button>").join("") +
      '<select class="sel" id="stype"><option value="">Any type</option>' + MTGDeck.TYPE_ORDER.concat("Legendary").map((t) => "<option>" + t + "</option>").join("") + "</select>" +
      '<select class="sel" id="smv"><option value="">Any mana value</option>' + [0, 1, 2, 3, 4, 5, 6, 7].map((n) => '<option value="' + n + '">MV ' + (n === 7 ? "7+" : n) + "</option>").join("") + "</select>" +
      RAR.slice(1, 5).map((r, i) => '<button class="chip" data-rar="' + (i + 1) + '">' + RAR_NAME[i + 1] + "</button>").join("") +
      '<button class="chip" id="shidden">Promos &amp; extras</button></div>';
    $("#setfilters").addEventListener("click", (e) => {
      const b = e.target.closest("button"); if (!b) return;
      if (b.id === "shl") { openHeadliners(); return; }
      if (b.id === "ssx") { openSheet({ type: "slhub" }); return; }
      if (b.id === "ssl") { ensureSealed().then(() => openSheet({ type: "sealed" }), () => openSheet({ type: "sealed" })); return; }
      if (b.id === "stl") { openSheet(newTimeline()); return; }
      if (b.id === "sfbtn") { $("#sfbody").classList.toggle("hidden"); return; }
      if (b.dataset.kind) { const k = b.dataset.kind; f.kinds.has(k) ? f.kinds.delete(k) : f.kinds.add(k); b.classList.toggle("on", f.kinds.has(k)); }
      if (b.dataset.ci) { const c = b.dataset.ci; f.ci.has(c) ? f.ci.delete(c) : f.ci.add(c); b.classList.toggle("on", f.ci.has(c)); }
      if (b.dataset.rar) { const r = +b.dataset.rar; f.rar.has(r) ? f.rar.delete(r) : f.rar.add(r); b.classList.toggle("on", f.rar.has(r)); }
      if (b.id === "shidden") { f.hidden = !f.hidden; b.classList.toggle("on", f.hidden); }
      renderTimeline();
    });
    $("#stype").addEventListener("change", (e) => { f.type = e.target.value; renderTimeline(); });
    $("#legend").addEventListener("click", (e) => {
      const b = e.target.closest("[data-lg]"); if (!b) return;
      const k = b.dataset.lg; SETS.legend.has(k) ? SETS.legend.delete(k) : SETS.legend.add(k);
      b.classList.toggle("on", SETS.legend.has(k)); b.setAttribute("aria-pressed", SETS.legend.has(k));
      renderTimeline(); window.scrollTo(0, 0);
    });
    $("#smv").addEventListener("change", (e) => { f.mv = e.target.value; renderTimeline(); });
    $("#timeline").addEventListener("click", (e) => {
      const s = e.target.closest("[data-set]"); if (s) return openSheet({ type: "set", code: s.dataset.set, view: store.get("gridview", "grid") });
      const y = e.target.closest("[data-sld]"); if (y) openSheet({ type: "sld", year: y.dataset.sld });
    });
  }
  const filterOn = () => { const f = SETS.f; return !!(f.ci.size || f.type || f.mv !== "" || f.rar.size); };
  function matches(i, r) {
    const f = SETS.f, c = CARDS[i];
    if (f.rar.size && !f.rar.has(r)) return false;
    if (f.type && !c.t.includes(f.type)) return false;
    if (f.mv !== "" && (+f.mv === 7 ? MV[i] < 7 : MV[i] !== +f.mv)) return false;
    if (f.ci.size) {
      const colors = [...f.ci].filter((x) => x !== "C");
      if (!colors.length) { if (c.ci !== "") return false; } else if ([...c.ci].some((ch) => !f.ci.has(ch))) return false;
    }
    return true;
  }
  function renderTimeline() {
    const D = SETS.data, f = SETS.f, on = filterOn();
    const active = f.ci.size + f.rar.size + (f.type ? 1 : 0) + (f.mv !== "" ? 1 : 0) + (7 - f.kinds.size) + (f.hidden ? 1 : 0);
    $("#sfbtn").textContent = active ? "Filters · " + active + " on" : "Filters";
    $("#sfbtn").classList.toggle("on", !!active);
    const items = D.sets.filter((s) => (!s.h || f.hidden) && f.kinds.has(s.k)).map((s) => ({ ...s, set: true }));
    if (f.kinds.has("secret")) {   // Secret Lair drops get one row per release date
      const byDate = new Map();
      for (const p of D.precons) if (p.y === "sld") { if (!byDate.has(p.d)) byDate.set(p.d, []); byDate.get(p.d).push(p); }
      for (const [d, drops] of byDate) items.push({ sld: d, d, n: drops.length === 1 ? drops[0].n : "Secret Lair \u00B7 " + drops.length + " drops", k: "secret", drops, t: drops.reduce((a, p) => a + (p.main || []).reduce((b, r) => b + r[0], 0), 0) });
    }
    // the color key doubles as a quick filter
    const lg = SETS.legend;
    if (lg.size) { const keep = items.filter((it) => (lg.has("cmd") && (it.k === "commander" || it.cm)) || lg.has(it.k)); items.length = 0; items.push(...keep); }
    items.sort((a, b) => (a.d < b.d ? 1 : a.d > b.d ? -1 : 0));
    let h = "", year = null, shown = 0;
    const groups = new Map();
    for (const it of items) {
      if (on) it.m = it.set ? D.setcards[it.c].reduce((a, [i, , r]) => a + (matches(i, r) ? 1 : 0), 0) : it.drops.reduce((a, p) => a + (p.main || []).filter((r) => matches(r[1], 3)).length, 0);
      const y = (it.d || "????").slice(0, 4);
      if (!groups.has(y)) groups.set(y, []);
      groups.get(y).push(it);
    }
    for (const [y, list] of groups) {
      const cmdCount = list.filter((s) => s.k === "commander" || s.cm).length;
      h += '<div class="year"><b>' + esc(y) + "</b><span>" + list.length + " release" + (list.length === 1 ? "" : "s") + (cmdCount ? " · " + cmdCount + " with Commander decks" : "") + "</span></div>";
      for (const it of list) {
        shown++;
        const decks = it.set ? (D.precBySet.get(it.k === "commander" ? it.c : it.cm) || []).length : 0;
        const cls = "panel set k-" + it.k + (it.cm ? " hascm" : "") + (on && !it.m ? " dim" : "");
        const tags = (it.set && it.d > TODAY ? '<span class="ktag up">Upcoming</span>' : "") + (decks ? '<span class="ktag cmd">Commander ×' + decks + "</span>" : "") + (it.set && it.k !== "main" && it.k !== "commander" ? '<span class="ktag">' + esc(KINDS[it.k]) + "</span>" : "");
        h += '<div class="' + cls + '" ' + (it.set ? 'data-set="' + esc(it.c) + '"' : 'data-sld="' + esc(it.sld) + '"') + ">" + symbol(it.set ? it.c : "sld") +
          '<div class="body"><h4>' + esc(it.n) + tags + '</h4><div class="ty">' + esc(it.d) + (it.set ? " · " + esc(it.c.toUpperCase()) : " · Secret Lair" + (it.drops.length > 1 ? "" : " drop")) + "</div></div>" +
          '<div class="n">' + (on ? "<b>" + it.m + "</b>of " + it.t : "<b>" + it.t + "</b>cards") + "</div></div>";
      }
    }
    $("#timeline").innerHTML = shown ? h : '<div class="empty">No releases match these filters.</div>';
  }
  function sortRows(rows, how) {
    const ty = (c) => { const t = MTGDeck.mainType(c.t); const i = MTGDeck.TYPE_ORDER.indexOf(t); return i < 0 ? 99 : i; };
    const col = (c) => (c.ci.length > 1 ? 10 : c.ci === "" ? 11 : "WUBRG".indexOf(c.ci));
    const by = { name: (a, b) => a.c.n.localeCompare(b.c.n), type: (a, b) => ty(a.c) - ty(b.c) || a.c.n.localeCompare(b.c.n), mv: (a, b) => MTGDeck.manaValue(a.c.m) - MTGDeck.manaValue(b.c.m) || a.c.n.localeCompare(b.c.n),
      color: (a, b) => col(a.c) - col(b.c) || a.c.n.localeCompare(b.c.n) }[how];
    return by ? rows.slice().sort(by) : rows;
  }
  function cardsBlock(v, rows) {
    const sortSel = '<select class="sel" data-act="ssort">' + [["num", v.type === "set" ? "Collector #" : "Deck order"], ["name", "Name"], ["type", "Card type"], ["mv", "Mana value"], ["color", "Color"]].map(([k, l]) => '<option value="' + k + '"' + ((v.sort || "num") === k ? " selected" : "") + ">" + l + "</option>").join("") + "</select>";
    let h = '<div class="pctl"><button class="chip' + (v.view !== "list" ? " on" : "") + '" data-act="view" data-v="grid">Grid</button><button class="chip' + (v.view === "list" ? " on" : "") + '" data-act="view" data-v="list">List</button>' + sortSel +
      (v.type === "set" && filterOn() ? '<button class="chip' + (v.all ? "" : " on") + '" data-act="match">Only matching filters</button>' : "") + "</div>";
    rows = sortRows(rows, v.sort);
    const lim = v.limit || 90, part = rows.slice(0, lim);
    h += v.view === "list" ? '<div style="margin-top:10px">' + part.map((r) => rowHTML(r.c, r.q > 1 ? '<span class="qty" style="align-self:center">' + r.q + "×</span>" : "")).join("") + "</div>"
      : '<div class="cgrid">' + part.map((r) => '<div class="ctile" data-card="' + esc(r.c.n) + '" data-print="' + esc(r.set + "/" + r.num) + '">' + (r.q > 1 ? '<b class="q">' + r.q + "×</b>" : "") + "<span>" + esc(r.c.n) + "</span></div>").join("") + "</div>";
    if (rows.length > lim) h += '<div class="chips"><button class="btn" data-act="more">Show more (' + (rows.length - lim) + " left)</button></div>";
    return h;
  }
  function deckTile(p) {
    const lead = p.cmd ? CARDS[p.cmd[0][1]] : CARDS[(p.main || [[0, 0]])[0][1]];
    const ci = p.cmd ? [...new Set(p.cmd.flatMap((r) => [...CARDS[r[1]].ci]))].join("") : "";
    const n = (p.cmd || []).length + (p.main || []).reduce((a, r) => a + r[0], 0);
    return '<div class="panel decktile" data-deck="' + p.i + '"><div class="thumb" style="--cc:' + artColor(lead) + '" data-img="' + esc(lead.n) + '" data-kind="art"></div><div class="body"><h4 style="margin:0">' + esc(p.n) + "</h4>" +
      '<div class="ty" style="color:var(--mute);font-size:13px">' + (p.cmd ? esc(p.cmd.map((r) => CARDS[r[1]].n).join(" + ")) + " · " + (mana([...ci].map((x) => "{" + x + "}").join("")) || "colorless") + " · " : "") + n + " cards · " + esc(p.d) + "</div></div></div>";
  }
  function setView(v) {
    const D = SETS.data, s = D.byCode.get(v.code);
    v.view = v.view || store.get("gridview", "grid");
    const decks = D.precBySet.get(s.k === "commander" ? s.c : s.cm) || [];
    let h = '<div class="panel set k-' + s.k + (s.cm ? " hascm" : "") + '" style="cursor:default">' + symbol(s.c) + '<div class="body"><h4>' + esc(s.n) + '</h4><div class="ty">' + esc(s.d) + " · " + esc(s.c.toUpperCase()) + " · " + esc(KINDS[s.k]) + (s.d > TODAY ? " · upcoming" : "") + '</div></div><div class="n"><b>' + s.t + "</b>cards</div></div>";
    if (decks.length) h += '<section class="block"><h2>Commander decks · ' + decks.length + "</h2>" + decks.map(deckTile).join("") + "</section>";
    h += '<section class="block" id="chase"></section><section class="block" id="sealed"></section><section class="block" id="top25"></section>';
    let rows = D.setcards[s.c].map(([i, num, r]) => ({ c: CARDS[i], i, set: s.c, num, r, q: 1 }));
    if (filterOn() && !v.all) rows = rows.filter((x) => matches(x.i, x.r));
    h += '<section class="block"><h2>Cards · ' + rows.length + "</h2>" + cardsBlock(v, rows) + "</section>";
    return h;
  }
  function sldView(v) {
    const drops = SETS.data.precons.filter((p) => p.y === "sld" && p.d.startsWith(v.year)).sort((a, b) => (a.d < b.d ? 1 : a.d > b.d ? -1 : a.n < b.n ? -1 : 1));   // newest first
    const twins = drops.filter((p) => SX_FOIL.test(p.n)).length, n = drops.length - twins;
    return '<div class="d" style="margin-bottom:10px">' + n + " Secret Lair drop" + (n === 1 ? "" : "s") + " released " + esc(v.year) + (twins ? " (the list also has " + twins + " Foil Edition page" + (twins === 1 ? "" : "s") + ")" : "") + ". Tap a drop to see its cards and value.</div>" + drops.map(deckTile).join("");
  }
  function deckRows(p) { return (p.cmd || []).map((r) => ({ q: r[0], c: CARDS[r[1]], set: r[2], num: r[3], cmd: true })).concat((p.main || []).map((r) => ({ q: r[0], c: CARDS[r[1]], set: r[2], num: r[3] }))); }
  function deckView(v) {
    const p = SETS.data.precons[v.i];
    v.view = v.view || store.get("gridview", "grid");
    const rows = deckRows(p);
    let h = deckTile(p).replace('data-deck="' + p.i + '"', 'style="cursor:default"');
    h += '<div class="panel item" id="dval"><div class="d">Adding up prices…</div></div>';
    if (p.y === "cmd") h += '<div class="chips"><button class="btn primary small" data-act="copydeck">Copy to Decks</button></div>';
    h += '<section class="block" id="top25"></section>';
    if (p.cmd) h += '<section class="block"><h2>Commander</h2><div class="cgrid">' + rows.filter((r) => r.cmd).map((r) => '<div class="ctile" data-card="' + esc(r.c.n) + '" data-print="' + esc(r.set + "/" + r.num) + '"><span>' + esc(r.c.n) + "</span></div>").join("") + "</div></section>";
    h += '<section class="block"><h2>' + (p.cmd ? "The 99" : "Cards") + "</h2>" + cardsBlock(v, rows.filter((r) => !r.cmd)) + "</section>";
    return h;
  }
  function deckValue(v) {
    const p = SETS.data.precons[v.i], rows = deckRows(p);
    let done = 0, total = 0, priced = 0;
    for (const r of rows) Scry.getPrint(r.set, r.num, (x) => {
      done++;
      const usd = x && (x.prices.usd || x.prices.usd_foil || x.prices.usd_etched);
      if (usd) { total += +usd * r.q; priced++; }
      if (done === rows.length) {
        const el = $("#dval"); if (!el || stack[stack.length - 1] !== v) return;
        el.innerHTML = priced ? '<b style="font-size:20px;color:var(--ember-hi)">≈ ' + money(total) + '</b> <span class="d">market value of these exact printings · ' + priced + " of " + rows.length + " cards priced · Scryfall, updated daily</span>" : '<div class="d">No prices available' + (Scry.state.enabled ? "." : ": turn on card images in Settings.") + "</div>";
      }
    });
  }
  // "Most valuable": the priciest printings in a set, deck or drop (data/top25.json, built by tools/build_top25.py)
  const T25 = { data: null, promise: null };
  const FINISH = { n: "Non-foil", f: "Foil", e: "Etched" };
  function renderTop25(v) {
    if (!T25.promise) T25.promise = fetch("data/top25.json" + DATA_V).then((x) => { if (!x.ok) throw new Error("the server answered " + x.status); return x.json(); })
      .then((j) => { T25.data = j; }).catch((e) => { T25.promise = null; throw e; });
    T25.promise.then(() => drawTop25(v), () => { const el = $("#top25"); if (el && stack[stack.length - 1] === v) el.innerHTML = '<h2>Most valuable</h2><div class="d">Could not load the price list. Try again later.</div>'; });
  }
  function drawTop25(v) {
    const el = $("#top25"); if (!el || stack[stack.length - 1] !== v) return;
    const D = SETS.data, p = v.type === "deck" ? D.precons[v.i] : null, s = p ? null : D.byCode.get(v.code);
    const e = p ? T25.data.decks[p.s + ":" + p.n] : T25.data.sets[s.c];
    const upcoming = (p ? p.d : s.d) > TODAY;
    let h = "<h2>Most valuable" + (e ? " · " + Math.min(e.r.length, 25) : "") + "</h2>";
    if (!e) { el.innerHTML = h + '<div class="d">No card here has a market price of $5 or more' + (upcoming ? " yet" : "") + ".</div>"; return; }
    const rows = v.t25all ? e.r : e.r.slice(0, 10);
    h += rows.map((r, i) => {
      const set = r[5] || s.c, pr = set + "/" + r[1];
      return '<div class="panel t25"><b class="rk">' + (i + 1) + '</b><div class="pic" data-card="' + esc(r[0]) + '" data-print="' + esc(pr) + '"></div><div class="body" data-card="' + esc(r[0]) + '"><h4>' + esc(r[0]) + "</h4>" +
        '<div class="ty">' + esc(set.toUpperCase()) + " #" + esc(r[1]) + " · " + FINISH[r[2]] + (r[4] ? "" : '<span class="badge bad">Not Commander-legal</span>') + "</div></div>" +
        '<a class="pr" href="https://scryfall.com/card/' + encodeURIComponent(set) + "/" + encodeURIComponent(r[1]) + '" target="_blank" rel="noopener" aria-label="' + esc(r[0]) + ' on Scryfall">' + money(r[3]) + "<span>↗</span></a></div>";
    }).join("");
    if (e.r.length > rows.length) h += '<div class="chips"><button class="btn" data-act="t25all">Show all ' + e.r.length + "</button></div>";
    h += '<div class="d">TCGplayer market price via Scryfall, updated ' + esc(shortDate(e.u)) + ". Only cards worth $5 or more; shipping and tax not included." + (p && p.y === "sld" ? " Secret Lair drops list the non-foil and foil editions separately." : "") + "</div>";
    el.innerHTML = h;
    lazyPrints(el.closest(".sheet") || el);
  }
  // Sealed product prices by store (data/sealed.json, built by tools/build_sealed.py)
  const SEALED = { data: null, promise: null };
  function ensureSealed() {
    if (!SEALED.promise) SEALED.promise = fetch("data/sealed.json" + DATA_V).then((x) => { if (!x.ok) throw new Error("the server answered " + x.status); return x.json(); })
      .then((j) => { SEALED.data = j; }).catch((e) => { SEALED.promise = null; throw e; });
    return SEALED.promise;
  }
  // The stores that have the product now, cheapest first: TCGplayer's lowest listing, Card Kingdom's price when in stock.
  // A lowest listing far under recent sales is usually a stray listing with a large shipping fee, not a deal.
  const slOdd = (p) => !!(p.low && p.mkt && p.low < 0.7 * p.mkt);
  function slOffers(p) {
    const o = [];
    if (p.low) o.push({ store: "TCGplayer", price: p.low, odd: slOdd(p) });
    if (p.ck && p.ck[1] && p.ck[2] > 0) o.push({ store: "Card Kingdom", price: p.ck[1] });
    return o.sort((a, b) => a.price - b.price);
  }
  const SL_NOTE = "TCGplayer shows its lowest current listing (an asking price) and what it has been selling for; Card Kingdom shows its own price. Shipping and tax aren't included.";
  function slRow(p, setName) {
    const o = slOffers(p), best = o[0], q = encodeURIComponent("Magic The Gathering " + p.n.replace(/\s+-\s+/g, " "));
    const cell = (name, url, price, sub, win) => '<a class="slc' + (win ? " win" : "") + '" href="' + esc(url) + '" target="_blank" rel="noopener"><small>' + name + "</small><b>" + (price ? money(price) : "\u2014") + "</b><span>" + sub + "</span></a>";
    let h = '<div class="panel sl"><h4>' + esc(p.n) + (p.case ? '<span class="badge warn">Case</span>' : "") + "</h4>" + (setName ? '<div class="ty">' + esc(setName) + "</div>" : "") + '<div class="slg">';
    if (p.id) h += cell("TCGplayer", "https://www.tcgplayer.com/product/" + p.id, p.low, p.low ? "lowest listing" + (p.mkt ? " \u00B7 sells ~" + money(p.mkt) : "") + (slOdd(p) ? ' \u00B7 <i class="bad">far under recent sales; check shipping</i>' : "") : p.mkt ? "none listed \u00B7 sold ~" + money(p.mkt) : "none listed", best && best.store === "TCGplayer");
    if (p.ck) h += cell("Card Kingdom", "https://www.cardkingdom.com/" + p.ck[0], p.ck[1], p.ck[2] > 0 ? p.ck[2] + " in stock" : "out of stock", best && best.store === "Card Kingdom");
    h += "</div>";
    const bits = [];
    if (best && o.length > 1) bits.push("Lowest: <b>" + money(best.price) + "</b> at " + best.store + " \u00B7 average " + money(o.reduce((a, x) => a + x.price, 0) / o.length));
    if (best && p.list) { const d = Math.round((1 - best.price / p.list) * 100); bits.push((d > 0 ? '<b class="good">' + d + "% under</b>" : d < 0 ? '<b class="bad">' + -d + "% over</b>" : "At") + " list price " + money(p.list)); }
    return h + (bits.length ? '<div class="d">' + bits.join(" \u00B7 ") + "</div>" : "") +
      '<div class="sll"><a href="https://www.coolstuffinc.com/main_search.php?pa=searchOnName&amp;page=1&amp;resultsPerPage=25&amp;q=' + encodeURIComponent(p.n.replace(/\s+-\s+/g, " ")) + '" target="_blank" rel="noopener">Check CoolStuff \u2197</a><a href="https://www.amazon.com/s?k=' + q + '" target="_blank" rel="noopener">Check Amazon \u2197</a></div></div>';
  }
  function renderSealed(v) {
    ensureSealed().then(() => {
      const el = $("#sealed"); if (!el || stack[stack.length - 1] !== v) return;
      const s = SETS.data.byCode.get(v.code), d = SEALED.data.sets;
      const list = [s.c, s.cm].filter((c) => c && d[c]).flatMap((c) => d[c].p);
      if (!list.length) { el.innerHTML = ""; return; }
      const main = list.filter((p) => !p.case), rows = v.slall ? list : main.slice(0, 6);
      el.innerHTML = "<h2>Sealed prices \u00B7 " + list.length + "</h2>" + rows.map((p) => slRow(p)).join("") +
        (list.length > rows.length ? '<div class="chips"><button class="btn" data-act="slall">Show all ' + list.length + (list.length > main.length ? " (with cases)" : "") + "</button></div>" : "") +
        '<div class="d">' + SL_NOTE + " Checked " + esc(shortDate(SEALED.data.checked)) + ".</div>";
    }, () => { const el = $("#sealed"); if (el) el.innerHTML = ""; });
  }
  function sealedView(v) {
    const D = SEALED.data;
    if (!D) return '<div class="panel item">Could not load the sealed prices. Try again in a few minutes.</div>';
    const all = Object.values(D.sets).flatMap((s) => s.p.map((p) => ({ p, set: s.n, o: slOffers(p) }))).filter((x) => x.o.length && !x.o.some((y) => y.odd));
    const under = all.filter((x) => x.p.list && x.o[0].price < x.p.list).map((x) => Object.assign({}, x, { r: 1 - x.o[0].price / x.p.list })).sort((a, b) => b.r - a.r);
    const gap = all.filter((x) => x.o.length > 1).map((x) => Object.assign({}, x, { r: 1 - x.o[0].price / x.o[1].price })).filter((x) => x.r >= 0.1).sort((a, b) => b.r - a.r);
    const n = v.slall ? 50 : 10;
    let h = '<div class="d hlintro">Sealed products from sets of the last two years, plus every Commander deck set. Open a set in Sets to see all of its sealed prices.</div>';
    h += '<section class="block"><h2>Furthest under list price</h2>' + (under.length ? under.slice(0, n).map((x) => slRow(x.p, x.set)).join("") : '<div class="d">Nothing is under its list price right now.</div>') +
      '<div class="d">List prices are entered by hand from Wizards\u2019 announcements, so far only for Star Trek.</div></section>';
    h += '<section class="block"><h2>Biggest gap between stores</h2>' + (gap.length ? gap.slice(0, n).map((x) => slRow(x.p, x.set)).join("") : '<div class="d">No big gaps right now.</div>') + "</section>";
    if (!v.slall && (under.length > n || gap.length > n)) h += '<div class="chips"><button class="btn" data-act="slall">Show more</button></div>';
    return h + '<div class="d">' + SL_NOTE + " Checked " + esc(shortDate(D.checked)) + ".</div>";
  }
  function copyPrecon(i) {
    const p = precList()[i];
    if (state.deck && (state.deck.cards.length || state.deck.commanders.length) && !confirm("Replace the deck in Decks with " + p.n + "?")) return;
    state.deck = preDeck(p);
    state.importNote = "Copied from the " + p.n + " precon (" + p.sn + ").";
    saveDeck(); leaveSheets(); showTab("decks");
  }

  // ---------- headliners: the rarest chase cards, with prices and reported finds (data/headliners.json, data/headliner-finds.json) ----------
  const HL = { data: null, finds: [], promise: null, err: "" };
  const HL_TAGS = { serialized: "serial-numbered", doublerainbow: "double rainbow foil", rainbowfoil: "rainbow foil", cosmicfoil: "cosmic foil", raisedfoil: "raised foil", singularityfoil: "singularity foil", gleaminggold: "gleaming gold", poster: "poster art" };
  const KIND = { pull: "Pulled", sale: "Sold", listing: "Listed for sale" };
  function ensureHL() {
    if (!HL.promise) {
      const get = (f) => fetch("data/" + f + ".json" + DATA_V).then((x) => { if (!x.ok) throw new Error("the server answered " + x.status); return x.json(); });
      HL.promise = Promise.all([get("headliners"), get("headliner-finds").catch(() => ({ finds: [] }))])
        .then(([d, f]) => { HL.data = d; HL.finds = (f && f.finds) || []; HL.err = ""; })
        .catch((e) => { HL.err = e.message || String(e); HL.promise = null; });
    }
    return HL.promise;
  }
  const openHeadliners = () => ensureHL().then(() => openSheet({ type: "headliners" }));
  // The transporter console (trek.js, loaded on first use) is the animated way in. With reduced motion or pictures off, the plain list opens instead.
  const trekOK = () => Scry.state.enabled && !(window.matchMedia && matchMedia("(prefers-reduced-motion: reduce)").matches);
  let trekLoad = null;
  let TREK = null;
  function openTrek() {
    return ensureHL().then(() => {
      const d = HL.data, s = d && d.sets.find((x) => x.code === d.featured), cards = s ? d.cards.filter((c) => c.set === s.code) : [];
      const listOpen = () => { const v = stack[stack.length - 1]; return v && v.type === "headliners"; };
      const plain = () => { if (!listOpen()) openSheet({ type: "headliners" }); };
      if (!cards.length || !trekOK()) return plain();
      if (!trekLoad) trekLoad = new Promise((ok, no) => { const sc = document.createElement("script"); sc.src = "trek.js" + DATA_V; sc.onload = ok; sc.onerror = () => { trekLoad = null; sc.remove(); no(); }; document.head.appendChild(sc); });
      return trekLoad.then(() => {
        // the console takes one step of back history: a back swipe closes it, and closing it any other way gives the step back
        const t = {};
        const open = (v) => { t.handoff = true; stack.push(v); drawSheet(); history.replaceState({ m: 1, tab: curTab, depth: stack.length }, ""); saveNav(); };
        t.h = window.Trek.open({ cards, set: s, finds: HL.finds,
          onAll: () => { if (listOpen()) { t.handoff = true; history.back(); } else open({ type: "headliners" }); },
          onCard: (key) => open({ type: "headliner", key }),
          onClose: () => { if (TREK === t) TREK = null; setTimeout(() => { if (!t.byBack && !t.handoff) history.back(); }, 0); } });
        TREK = t; navPush({ trek: 1 });
      }, plain);
    });
  }
  const hlCard = (key) => HL.data && HL.data.cards.find((c) => c.key === key);
  const hlFinds = (key) => HL.finds.filter((f) => String(f.card || "").toLowerCase() === key);
  const hlMarket = (c) => (c.tcg && c.tcg.market) || c.sf || null;
  const hlUrl = (u) => (/^https?:\/\//i.test(u || "") ? u : "#");
  const hlRow = (k, v) => '<div class="hlrow"><span>' + esc(k) + "</span><div>" + esc(v) + "</div></div>";
  const hlFail = () => '<div class="panel item">Could not load the headliner data' + (HL.err ? " (" + esc(HL.err) + ")" : "") + ". Try again in a few minutes.</div>";
  function hlPrice(c) {
    const m = hlMarket(c), low = c.tcg && c.tcg.low;
    return m ? '<span class="price">' + money(m) + "</span> recent sales" : low ? '<span class="price">' + money(low) + "</span> asking" : '<span class="price none">No price yet</span>';
  }
  function hlTile(c) {
    const n = hlFinds(c.key).length, set = HL.data.sets.find((s) => s.code === c.set) || {};
    return '<div class="hltile" data-hlcard="' + esc(c.key) + '"><div class="im"><span>' + esc(c.name) + "</span>" + (c.img && Scry.state.enabled ? '<img src="' + esc(c.img.n) + '" alt="' + esc(c.name) + '" loading="lazy" decoding="async">' : "") + "</div>" +
      '<div class="cap"><b>' + esc(c.name) + "</b><span>" + (c.signer ? "Signed by " + esc(c.signer) : esc(set.name || c.set) + " · #" + esc(c.num)) + "</span><span>" + hlPrice(c) + "</span>" +
      (n ? '<span class="finds">' + n + " reported find" + (n > 1 ? "s" : "") + "</span>" : "") + "</div></div>";
  }
  function hlWhere(s, open) {
    return '<details class="panel item hlwhere"' + (open ? " open" : "") + "><summary>Where to find one</summary><div class=\"hlsub\">Can be in</div><ul>" + s.in.map((x) => "<li>" + esc(x) + "</li>").join("") + "</ul>" +
      (s.not_in ? '<div class="hlsub">Never in</div><div>' + esc(s.not_in.join(", ")) + "</div>" : "") + "</details>";
  }
  // One set's chase cards: its facts (summary, print run, odds, where to find one) when we have them, then the tiles. The Headliners list and the set pages share it.
  const hlRich = (st) => !!(st && (st.summary || st.run || st.odds || st.language || st.in));
  function hlSetBlock(st, cards) {
    const finds = cards.reduce((a, c) => a + hlFinds(c.key).length, 0);
    return (hlRich(st) ? '<div class="panel item hlfacts">' + (st.summary ? "<p>" + esc(st.summary) + "</p>" : "") +
        (st.run ? hlRow("Print run", st.run) : "") + (st.odds ? hlRow("Odds", st.odds) : "") + (st.language ? hlRow("Language", st.language) : "") +
        hlRow("Reported finds", finds ? finds + " so far (an estimate: one card can be reported twice)" : "None yet. Send links in a Claude chat to add them.") + "</div>" +
        (st.in ? hlWhere(st) : "") : "") + '<div class="hlgrid">' + cards.map(hlTile).join("") + "</div>" + (st && st.notice ? '<div class="d hlsmall">' + esc(st.notice) + "</div>" : "");
  }
  function hlView() {
    const d = HL.data;
    if (!d) return hlFail();
    const feat = d.sets.find((s) => s.code === d.featured);
    let h = '<div class="d hlintro">The rarest chase cards in recent sets: the printings Scryfall tags as headliners. Tap a card for its prices, facts and reported finds. Each set\u2019s own page lists its chase cards too.</div>';
    const rich = d.sets.filter((st) => hlRich(st) && d.cards.some((c) => c.set === st.code));
    if (feat && trekOK()) h += '<div class="chips"><button class="btn small" data-act="trek">Open the transporter room</button></div>';
    for (const st of rich) h += '<section class="block"><h2>' + esc(st.title || st.name) + "</h2>" + hlSetBlock(st, d.cards.filter((c) => c.set === st.code)) + "</section>";
    const rest = d.cards.filter((c) => !rich.some((st) => st.code === c.set));
    if (rest.length) h += '<section class="block"><h2>' + (rich.length ? "Other headliners" : "Headliners") + '</h2><div class="hlgrid">' + rest.map(hlTile).join("") + "</div></section>";
    return h + '<div class="d hlsmall">Prices come from TCGplayer (through TCGCSV and Scryfall), in US dollars, without shipping or tax. \u201cAsking\u201d is the cheapest listing right now, not a sale. \u201cRecent sales\u201d is TCGplayer\u2019s market price.' +
      (d.checked ? " Checked " + esc(shortDate(d.checked)) + "." : "") + "</div>";
  }
  // "Chase cards" on a set's page: this set's headliners, if it has any. Quietly absent when the headliner data can't load.
  function renderChase(v) {
    const s = SETS.data.byCode.get(v.code);
    if (!s) return;
    ensureHL().then(() => {
      const d = HL.data, el = $("#chase");
      if (!d || !el || stack[stack.length - 1] !== v) return;
      const cards = d.cards.filter((c) => c.set.toLowerCase() === s.c);
      if (cards.length) el.innerHTML = "<h2>Chase cards \u00B7 " + cards.length + "</h2>" + hlSetBlock(d.sets.find((x) => x.code.toLowerCase() === s.c), cards);
    });
  }
  function hlCardView(v) {
    const c = hlCard(v.key);
    if (!c) return HL.data ? '<div class="panel item">This card isn’t in the headliner list any more.</div>' : hlFail();
    const s = HL.data.sets.find((x) => x.code === c.set) || {}, m = hlMarket(c), f = hlFinds(c.key);
    const finish = c.fin.map((x) => (FIN[x] || [x])[0]).concat(c.border === "borderless" ? ["borderless"] : [], c.tags.filter((t) => HL_TAGS[t]).map((t) => HL_TAGS[t])).join(", ");
    let h = c.img && Scry.state.enabled ? '<div class="cardimg" role="img" aria-label="' + esc(c.name) + '" data-act="hlzoom" data-key="' + esc(c.key) + '" style="background-image:url(&quot;' + esc(c.img.n) + '&quot;)"></div>' : "";
    h += '<div class="panel item hlfacts">' + hlRow("Set", (s.name || c.set) + " (" + c.set + "), #" + c.num) + hlRow("Released", shortDate(c.date)) + (c.signer ? hlRow("Signed by", c.signer) : "") +
      (c.artist ? hlRow("Artist", c.artist) : "") + hlRow("Finish", finish) + (s.run ? hlRow("Print run", s.run) : "") + (s.odds ? hlRow("Odds", s.odds) : "") +
      (c.cmd && c.cmd !== "legal" ? hlRow("Commander", c.cmd.replace(/_/g, " ")) : "") + "</div>";
    h += '<section class="block"><h2>Prices</h2><div class="panel item hlfacts">' + hlRow("Recent sales", m ? money(m) : "None yet") + hlRow("Lowest asking", c.tcg && c.tcg.low ? money(c.tcg.low) : "No listings") +
      '<div class="d hlsmall">Recent sales is TCGplayer’s market price. Asking is the cheapest listing right now, not a sale. US dollars, without shipping or tax' + (HL.data.checked ? "; checked " + esc(shortDate(HL.data.checked)) : "") + ".</div></div>" +
      '<div class="chips">' + (c.tcg && c.tcg.url ? '<a class="btn small" href="' + esc(hlUrl(c.tcg.url)) + '" target="_blank" rel="noopener">TCGplayer ↗</a>' : "") +
      (c.scry ? '<a class="btn small" href="' + esc(hlUrl(c.scry)) + '" target="_blank" rel="noopener">Scryfall ↗</a>' : "") +
      (card(c.name) ? '<button class="btn small" data-card="' + esc(c.name) + '">Card text &amp; rulings</button>' : "") + "</div></section>";
    if (s.in) h += '<section class="block"><h2>Where it’s found</h2>' + hlWhere(s, true) + "</section>";
    h += '<section class="block"><h2>Reported finds</h2>' + (f.length ? '<div class="d" style="margin-bottom:8px">' + f.length + " reported. An estimate: one card can be reported twice.</div>" + f.map(hlFindRow).join("")
      : '<div class="panel item"><div class="d">None reported yet. Send a link in a Claude chat; it’s added once you approve it.</div></div>') + "</section>";
    if (s.sources) h += '<section class="block"><h2>Sources</h2>' + s.sources.map((x) => '<a class="panel row newsrow" href="' + esc(hlUrl(x.url)) + '" target="_blank" rel="noopener"><div class="body"><h4>' + esc(x.n) + '</h4><div class="ty">' + esc(x.for) + "</div></div></a>").join("") + "</section>";
    if (s.notice) h += '<div class="d hlsmall">' + esc(s.notice) + "</div>";
    return h;
  }
  function hlFindRow(f) {
    const host = (String(f.url || "").match(/^https?:\/\/(?:www\.)?([^/]+)/i) || [])[1] || "";
    return '<a class="panel row newsrow" href="' + esc(hlUrl(f.url)) + '" target="_blank" rel="noopener"><div class="body"><h4>' + esc(KIND[f.kind] || "Reported") + (f.price ? " · " + money(+f.price) + (f.kind === "listing" ? " asking" : "") : "") +
      '</h4><div class="ty">' + (f.date ? esc(shortDate(f.date)) : "") + (host ? " · " + esc(host) : "") + "</div>" + (f.note ? '<div class="why">' + esc(f.note) + "</div>" : "") + "</div></a>";
  }

  // ---------- rules ----------
  const PARTS = { 1: "Game Concepts", 2: "Parts of a Card", 3: "Card Types", 4: "Zones", 5: "Turn Structure", 6: "Spells, Abilities, and Effects", 7: "Additional Rules", 8: "Multiplayer Rules", 9: "Casual Variants" };
  function initRules() {
    let timer;
    $("#rq").addEventListener("input", () => { clearTimeout(timer); timer = setTimeout(rulesSearch, 160); });
    $("#rq").addEventListener("keydown", (e) => { if (e.key === "Enter") { rulesSearch(); $("#rq").blur(); } });
    $("#rresults").addEventListener("click", (e) => {
      const r = e.target.closest("[data-rule]"); if (r) return openSheet({ type: "rule", rule: r.dataset.rule });
      const g = e.target.closest("[data-gloss]"); if (g) openSheet({ type: "rule", rule: "gloss:" + g.dataset.gloss });
    });
  }
  function rulesSearch() {
    const q = $("#rq").value.trim().toLowerCase(), el = $("#rresults");
    if (!q) {
      el.innerHTML = Object.keys(PARTS).map((p) => '<section class="block"><h2>' + p + " · " + PARTS[p] + '</h2><div class="chips" style="flex-wrap:wrap;padding-top:0">' +
        CR.order.filter((n) => /^\d{3}$/.test(n) && n[0] === p).map((n) => '<button class="chip" data-rule="' + n + '"><b style="color:var(--ember-hi)">' + n + "</b> " + esc(CR.rules[n].t) + "</button>").join("") + "</div></section>").join("");
      return;
    }
    if (/^\d{3}(\.\d+[a-z]?)?$/.test(q) && CR.rules[q]) { openSheet({ type: "rule", rule: q }); return; }
    const terms = q.split(/\s+/);
    const gl = Object.keys(CR.glossary).filter((k) => terms.every((t) => k.toLowerCase().includes(t))).slice(0, 8);
    const hits = [];
    for (const n of CR.order) { const t = CR.rules[n].t.toLowerCase(); if (terms.every((x) => t.includes(x))) { hits.push(n); if (hits.length >= 40) break; } }
    el.innerHTML = (gl.length ? '<section class="block"><h2>Glossary</h2>' + gl.map((k) => '<div class="panel row" data-gloss="' + esc(k) + '"><div class="body"><h4>' + esc(k) + '</h4><div class="tx">' + esc(CR.glossary[k].replace(/\u2028/g, " ")) + "</div></div></div>").join("") + "</section>" : "") +
      '<section class="block"><h2>Rules</h2>' + (hits.length ? hits.map((n) => '<div class="panel row" data-rule="' + n + '"><div class="body"><h4 style="color:var(--ember-hi)">' + n + '</h4><div class="tx">' + esc(snippet(CR.rules[n].t, terms[0])) + "</div></div></div>").join("") : '<div class="d">No rules match.</div>') + "</section>";
  }
  function snippet(t, term) { const i = t.toLowerCase().indexOf(term); const s = Math.max(0, i - 60); return (s ? "…" : "") + t.slice(s, s + 220) + (t.length > s + 220 ? "…" : ""); }

  load();
})();
