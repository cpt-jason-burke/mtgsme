/* "Ask the judge" on the phone remote: a box just above the suggestion box
 * where a seated player types a rules question and reads Claude's answer.
 * The question goes to the judge helper (worker/), never straight to Claude,
 * so no Claude key is ever in this page.
 *
 * Kept apart from phone.js on purpose: it only reads the room code phone.js
 * saves, and shows itself whenever phone.js shows the suggestion box. */
(() => {
  // The judge helper's address (see worker/README.md). Empty keeps the box hidden.
  const JUDGE_URL = "";
  const base = String((window.MTGSME_JUDGE && window.MTGSME_JUDGE.url) || JUDGE_URL).replace(/\/+$/, "");
  const ideas = document.getElementById("ideabox");
  const local = /^(127\.0\.0\.1|localhost)$/.test(location.hostname) && /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(base);   // local tests only
  if (!(/^https:\/\/[^\s]+$/.test(base) || local) || !ideas || !window.MTGRemote || !window.MTGRemote.available()) return;

  const ROOM_KEY = "phone-remote-v1";    // saved by phone.js as {code}
  const DRAFT_KEY = "phone-judge-draft";
  const LAST_KEY = "phone-judge-last";   // last question and answer, for this tab
  const MAX = 500;
  const WAIT_MS = 120000;

  const css = document.createElement("style");
  css.textContent =
    "#judgebox{max-width:520px;margin:8px auto 0;padding-top:4px;border-top:1px solid var(--line)}" +
    "#judgebox textarea{width:100%;font:inherit;font-size:16px;color:inherit;background:#1c1b1b;border:1px solid var(--line2);border-radius:12px;padding:10px 12px;resize:vertical}" +
    "#judgemsg.bad{color:var(--bad)}" +
    ".judgeans{margin:10px 0 4px;padding:12px 14px;border:1px solid var(--line2);border-left:3px solid var(--ember);border-radius:12px;background:#151414;line-height:1.45;overflow-wrap:anywhere}" +
    ".judgeans .q{display:block;color:var(--mute);font-size:13px;margin-bottom:6px;white-space:pre-wrap}" +
    ".judgeans p{margin:0 0 8px}.judgeans ol,.judgeans ul{margin:0 0 8px;padding-left:22px}.judgeans li{margin:0 0 4px}" +
    ".judgeans li ul{margin:4px 0 0}.judgeans .tw{overflow-x:auto;margin:0 0 8px}" +
    ".judgeans table{border-collapse:collapse;font-size:14px}.judgeans th,.judgeans td{border:1px solid var(--line2);padding:4px 8px;text-align:left;vertical-align:top}" +
    ".judgeans strong{color:#fff}";
  document.head.appendChild(css);

  const box = document.createElement("section");
  box.id = "judgebox";
  box.hidden = true;
  box.setAttribute("aria-labelledby", "judgeh");
  box.innerHTML =
    '<h2 id="judgeh">Ask the judge</h2>' +
    '<p class="mute small" id="judgeleft">Ask a rules question about the cards in this game.</p>' +
    '<textarea id="judgetext" maxlength="' + MAX + '" rows="3" placeholder="Like: Does trample damage go through a deathtouch blocker?"></textarea>' +
    '<div class="idearow"><span id="judgecount" class="mute small">0 / ' + MAX + '</span><button id="judgesend" class="ideasend" disabled>Ask</button></div>' +
    '<p id="judgemsg" class="small" role="status"></p>' +
    '<div id="judgeans" class="judgeans" hidden aria-live="polite"></div>' +
    '<p id="judgenote" class="mute small" hidden>Answers come from Claude, an AI. It looks up the real card text and rules, but can still be wrong. The rule numbers let you check.</p>';
  ideas.parentNode.insertBefore(box, ideas);

  const $ = (id) => document.getElementById(id);
  const text = $("judgetext"), send = $("judgesend"), msg = $("judgemsg"), ans = $("judgeans"), leftEl = $("judgeleft");
  const get = (s, k, d) => { try { const v = s.getItem(k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } };
  const put = (s, k, v) => { try { s.setItem(k, JSON.stringify(v)); } catch (e) { /* storage blocked */ } };
  const room = () => { const r = get(localStorage, ROOM_KEY, null); return r && typeof r.code === "string" ? r.code : ""; };

  let busy = false, left = null, full = null, leftFor = "";   // full: "game", "device", "total" or null

  const state = () => {
    $("judgecount").textContent = text.value.length + " / " + MAX;
    send.disabled = busy || text.value.trim().length < 3 || left === 0;   // a daily limit can lift, so only the game count turns Ask off
  };
  const say = (t, bad) => { msg.textContent = t; msg.className = "small" + (bad ? " bad" : " mute"); };
  const showLeft = () => {
    leftEl.textContent = left === 0 ? "You've used all your questions for this game."
      : full === "device" ? "You've used all your questions for today."
      : full === "total" ? "The table has used all of today's questions. They come back tomorrow."
      : left == null ? "Ask a rules question about the cards in this game."
      : "Ask a rules question about the cards in this game. You have " + left + (left === 1 ? " question" : " questions") + " left this game.";
    state();
  };
  // The answer's light formatting (**bold**, numbered and "- " lists, small
  // tables) drawn as page elements. Answer text only ever goes in as text,
  // never as HTML, so nothing in it can run.
  const el = (tag, parent) => { const e = document.createElement(tag); if (parent) parent.appendChild(e); return e; };
  const inline = (parent, t) => {
    const parts = String(t).replace(/^#+\s+/, "").split(/\*\*(.+?)\*\*/g);
    parts.forEach((x, i) => { if (!x) return; if (i % 2) el("strong", parent).textContent = x; else parent.appendChild(document.createTextNode(x)); });
  };
  const cells = (line) => line.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map((c) => c.trim());
  const render = (into, text) => {
    const lines = String(text).replace(/\r/g, "").split("\n");
    let para = null, list = null, kind = "", gap = false, base = 0;   // base: the indent of the list's own items
    const end = () => { para = null; list = null; kind = ""; };
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (!line.trim()) { para = null; gap = true; continue; }   // a list may go on after a blank line
      const after = gap; gap = false;
      if (/^\s*\|.*\|\s*$/.test(line)) {
        end();
        const rows = [];
        while (i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i])) rows.push(lines[i++]);
        i--;
        const sep = rows.length > 1 && /^\s*\|[\s:|-]+\|\s*$/.test(rows[1]);
        const body = sep ? rows.filter((r, n) => n !== 1) : rows;   // only the line under the header is a separator
        const table = el("table", el("div", into)); table.parentNode.className = "tw";
        body.forEach((r, n) => { const tr = el("tr", table); cells(r).forEach((c) => inline(el(sep && n === 0 ? "th" : "td", tr), c)); });
        continue;
      }
      const num = line.match(/^(\s*)(\d+)[.)]\s+(.*)$/), dot = line.match(/^(\s*)[-*\u2022]\s+(.*)$/);
      const item = num || dot, text = num ? num[3] : dot && dot[2];
      if (item && list && list.lastChild && item[1].length >= base + 2) {
        // A bullet or step indented more than the list's items sits under the item above it.
        const li = list.lastChild, tag = num ? "OL" : "UL";
        let sub = li.lastChild && li.lastChild.nodeName === tag ? li.lastChild : null;
        if (!sub) { sub = el(tag.toLowerCase(), li); if (num && +num[2] > 1) sub.start = +num[2]; }
        inline(el("li", sub), text);
        para = null;
        continue;
      }
      if (item) {
        const k = num ? "ol" : "ul";
        // A list that starts again at 1 after a blank line is a new list (one outcome per order).
        if (kind !== k || (num && after && +num[2] === 1)) {
          list = el(k, into); kind = k; base = item[1].length;
          if (num && +num[2] > 1) list.start = +num[2];
        }
        inline(el("li", list), text);
        para = null;
        continue;
      }
      if (list && !after && list.lastChild && line.length - line.trimStart().length > base) {
        // A wrapped line of the item above, however deep it sits (never after a blank line).
        let li = list.lastChild;
        while (li.lastChild && /^(UL|OL)$/.test(li.lastChild.nodeName) && li.lastChild.lastChild) li = li.lastChild.lastChild;
        li.appendChild(document.createTextNode(" "));
        inline(li, line.trim());
        continue;
      }
      list = null; kind = "";
      if (para) el("br", para); else para = el("p", into);
      inline(para, line);
    }
  };
  const showAnswer = (q, a) => {
    ans.textContent = "";
    const qs = document.createElement("span");
    qs.className = "q"; qs.textContent = "You asked: " + q;
    ans.appendChild(qs);
    render(ans, a);
    ans.hidden = false;
    $("judgenote").hidden = false;
  };

  // Which reply's count to trust: a question's reply always (the helper counts
  // or gives back the question then), a count check's only if it was sent after
  // the last question's reply came and no question is out now.
  let tick = 0, askDone = 0, asking = false;
  const fresh = (path, seq) => path === "/ask" || (!asking && seq > askDone);
  async function call(path, body) {
    if (path !== "/ask") return send1(path, body);
    asking = true;
    // Failed or not, a count check sent before this point may be older than the
    // helper's count, so only later checks are trusted.
    try { return await send1(path, body); } catch (e) {
      // A dropped or slow connection leaves the count unknown: the helper may
      // still have answered and counted it, so ask again once this is over.
      if (e.message === "net") again = true;
      throw e;
    } finally {
      asking = false; askDone = ++tick;
      if (again) { again = false; refreshLeft(); }   // a check that waited for the question
    }
  }
  async function send1(path, body) {
    const seq = ++tick;
    const c = await window.MTGRemote.connect();
    const user = c.F.getAuth().currentUser;
    if (!user) throw Object.assign(new Error("signin"), { say: "Your phone isn't signed in. Reload the page." });
    const token = await user.getIdToken();
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), WAIT_MS);
    let res;
    try {
      res = await fetch(base + path, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer " + token },
        body: JSON.stringify(body),
        signal: ctl.signal,
      });
    } catch (e) {
      throw Object.assign(new Error("net"), {
        say: ctl.signal.aborted ? "The judge took too long. Try again." : "Couldn't reach the judge. Check your connection.",
      });
    } finally {
      clearTimeout(timer);
    }
    const data = await res.json().catch(() => ({}));
    if (path === "/ask") { askDone = ++tick; asking = false; }
    if (room() === body.room && fresh(path, seq)) {   // never an earlier game's count, or a stale one
      if (typeof data.left === "number") left = data.left;
      full = typeof data.full === "string" ? data.full : null;
    }
    if (!res.ok) throw Object.assign(new Error(data.error || "http " + res.status), { say: data.message || "The judge couldn't answer that one." });
    return data;
  }

  // Asks the helper how many questions are left, each time the box shows
  // (a new game can reuse a code, and a daily limit can lift). A new room
  // starts from "don't know", never from the last game's count.
  let checking = "", again = false, lastCheck = 0;   // checking: the room whose count is out right now
  async function refreshLeft() {
    const code = room();
    if (!code) return;
    if (code !== leftFor) { left = null; full = null; leftFor = code; showLeft(); }
    // A check sent now would be thrown away (a question is out) or is already out:
    // send one more once that is over.
    if (asking || checking === code) { again = true; return; }
    lastCheck = Date.now();
    checking = code;
    const seq = tick + 1;   // the number call() is about to give this check
    try {
      await call("/left", { room: code });
    } catch (e) {
      // Unknown: let the player try, the helper decides. Not over a newer count, though.
      if (room() === code && fresh("/left", seq)) { left = null; full = null; }
    } finally {
      if (checking === code) checking = "";
    }
    showLeft();
    if (again) { again = false; refreshLeft(); }
  }

  text.value = get(localStorage, DRAFT_KEY, "") || "";
  const last = get(sessionStorage, LAST_KEY, null);
  if (last && last.room === room() && last.q && last.a) showAnswer(last.q, last.a);
  state();

  text.addEventListener("input", () => { put(localStorage, DRAFT_KEY, text.value); if (!busy) say(""); state(); });
  send.addEventListener("click", async () => {
    const q = text.value.trim(), code = room();
    if (busy || q.length < 3) return;
    if (!code) { say("Join a game first.", true); return; }
    busy = true; state();
    say("The judge is looking it up. This can take up to a minute…");
    try {
      const d = await call("/ask", { room: code, question: q });
      showAnswer(q, String(d.answer || ""));
      put(sessionStorage, LAST_KEY, { room: code, q, a: String(d.answer || "") });
      text.value = ""; put(localStorage, DRAFT_KEY, "");
      say("");
    } catch (e) {
      say(e.say || "The judge couldn't answer that one.", true);
    } finally {
      busy = false; showLeft();
    }
  });

  // Show the box exactly when phone.js shows the suggestion box (a player's own screen).
  // phone.js hides and shows that box again on every redraw (each turn, pause or
  // seat change), so a redraw asks for the count only if the last check is a
  // minute old; that still catches a new game under the same code, or a daily
  // limit lifting. The box really appearing, or a new code, always asks.
  const RECHECK_MS = Number(window.MTGSME_JUDGE && window.MTGSME_JUDGE.recheckMs) || 60000;   // tests set it shorter
  let shownFor = "";
  const follow = () => {
    const was = box.hidden;
    box.hidden = ideas.hidden;
    if (box.hidden) return;
    const code = room();
    if (was || code !== shownFor || Date.now() - lastCheck > RECHECK_MS) { shownFor = code; refreshLeft(); }
  };
  // Coming back to the phone (screen on, tab shown) checks too.
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible" && !box.hidden && Date.now() - lastCheck > RECHECK_MS) refreshLeft();
  });
  new MutationObserver(follow).observe(ideas, { attributes: true, attributeFilter: ["hidden"] });
  follow();
})();
