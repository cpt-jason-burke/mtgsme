// Card and rules lookups for the judge, read from the small files that
// tools/build_judge.py writes to docs/data/judge/ (served by GitHub Pages).
// norm() and prefix() must match tools/build_judge.py exactly.

export const FETCH_MS = 8000;          // longest wait for one card or rules file
export const MAX_TOOL_TEXT = 6000;   // most characters one lookup hands to Claude
export const MAX_PREFIX = 12;       // longest card-file prefix; keep in step with MAXLEN in tools/build_judge.py
// Most files one question may fetch. Cloudflare's free plan allows 50 outside
// calls per request; the rest go to sign-in keys (1), the game database (3) and
// Claude (up to 7 rounds).
export const MAX_FETCHES = 28;

export function norm(s) {
  return String(s).toLowerCase().replace(/æ/g, "ae").replace(/œ/g, "oe")
    .normalize("NFKD").replace(/\p{M}/gu, "").replace(/[^a-z0-9]/g, "");
}

export function prefix(n, length) {
  return (n + "_".repeat(length)).slice(0, length);
}

function cap(text, note) {
  if (text.length <= MAX_TOOL_TEXT) return text;
  return text.slice(0, MAX_TOOL_TEXT) + "\n[cut short: " + note + "]";
}

export class DataError extends Error {}
// Out of time or of lookups for this question: nothing is wrong with the data.
export class LookupLimit extends DataError {}

// Edit distance, with a swap of two neighbouring letters counted as one change,
// stopping early once it passes max. Names here are short, so this stays cheap.
export function distance(a, b, max) {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let prev2 = null, prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    let best = i;
    for (let j = 1; j <= b.length; j++) {
      let v = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (prev2 && i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) v = Math.min(v, prev2[j - 2] + 1);
      cur.push(v);
      if (v < best) best = v;
    }
    if (best > max) return max + 1;
    prev2 = prev; prev = cur;
  }
  return prev[b.length];
}

// Up to 5 names from one file that the player probably meant: ones that start
// with what they typed (or that it starts with) first, then near misspellings.
export function closeNames(n, keys) {
  const starts = keys.filter((k) => k.startsWith(n) || n.startsWith(k));
  const max = Math.min(3, Math.max(1, Math.floor(n.length / 4)));
  const typos = keys.filter((k) => !starts.includes(k))
    .map((k) => [k, distance(n, k, max)]).filter(([, d]) => d <= max)
    .sort((x, y) => x[1] - y[1] || (x[0] < y[0] ? -1 : 1)).map(([k]) => k);
  return [...starts, ...typos].slice(0, 5);
}

// One cache per Worker instance. Files change at most once a day.
const cache = new Map();   // url -> { v, until }
const CACHE_MAX = 40;
const CACHE_MS = 3600 * 1000;

export class Data {
  constructor(baseURL, fetcher = fetch) {
    if (!/^https?:\/\/[^\s]+$/.test(baseURL || "")) throw new DataError("DATA_URL is not set");
    this.base = baseURL.replace(/\/+$/, "");
    this.fetcher = (...a) => fetcher(...a);   // a bare fetch must not be called as a method
    this.until = Infinity;   // Date.now() time after which lookups give up (set by the judge loop)
    this.fetches = 0;        // files fetched for this question (cached ones don't count)
    this.inflight = new Map();   // url -> promise of a fetch under way
  }

  // Returns the parsed file, or null when it doesn't exist.
  async file(path) {
    if (!/^[a-z0-9_]+(\/[a-z0-9_]+)?\.json$/.test(path)) throw new DataError("bad path " + path);
    const url = this.base + "/" + path;
    const hit = cache.get(url);
    if (hit && hit.until > Date.now()) {
      cache.delete(url); cache.set(url, hit);   // most recently used last
      return hit.v;
    }
    // Lookups side by side can want the same file: they share one fetch.
    const pending = this.inflight.get(url);
    if (pending) return pending;
    const p = this.fetchFile(url);
    this.inflight.set(url, p);
    try { return await p; } finally { this.inflight.delete(url); }
  }

  async fetchFile(url) {
    const wait = Math.min(FETCH_MS, this.until - Date.now());
    if (!(wait > 0)) throw new LookupLimit("ran out of time for lookups");
    if (this.fetches >= MAX_FETCHES) throw new LookupLimit("no more lookups for this question; answer from what you have");
    this.fetches++;
    let res;
    try {
      res = await this.fetcher(url, { cf: { cacheTtl: 3600, cacheEverything: true }, signal: AbortSignal.timeout(wait) });
    } catch (e) {
      throw new DataError("could not reach the card data: " + e.message);
    }
    let v;
    if (res.status === 404) v = null;
    else if (!res.ok) throw new DataError("card data answered " + res.status);
    else {
      try { v = await res.json(); } catch { throw new DataError("card data was not readable"); }
      if (!v || typeof v !== "object") throw new DataError("card data was not readable");
    }
    cache.delete(url);
    cache.set(url, { v, until: Date.now() + CACHE_MS });
    while (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value);
    return v;
  }

  // ---- cards ----

  // index.json, read once per question and shared by the lookups running
  // side by side. Any trouble reading it gives null: card lookups then walk
  // down the prefix files, as with older data.
  // (Out of time or lookups stays that way for the question, so no retry.)
  indexFile() {
    this.indexP = this.indexP || this.file("index.json").catch((e) => {
      if (!(e instanceof DataError)) console.error("index_read_bug", String(e && e.stack || e).slice(0, 300));
      return null;
    });
    return this.indexP;
  }

  // The file in dir/ for the normalized name n: the one with the longest
  // prefix that isn't split. Returns { f } (f is null when there's no file),
  // or { unsure } when time or lookups ran out while checking.
  // splitKey names the property holding the split list's promise ("splitP"
  // for cards, "ksplitP" for combos), so a stale list can be dropped.
  async walk(dir, splitKey, n) {
    const split = await this[splitKey];
    let len = 2;
    while (len < MAX_PREFIX && split.has(prefix(n, len))) len++;
    const jumped = len > 2;
    for (; len <= MAX_PREFIX; len++) {
      const f = await this.file(dir + "/" + prefix(n, len) + ".json");
      if (!f) {
        // No file: either no name starts this way, or the list is out of step
        // with the files. The file one letter up tells which.
        if (jumped && len > 2) {
          // Out of time or lookups for that check: say so, never "no such card".
          let up;
          try { up = await this.file(dir + "/" + prefix(n, len - 1) + ".json"); } catch (e) {
            if (e instanceof LookupLimit) return { unsure: e.message };
            throw e;
          }
          if (!(up && up._split === true)) { this[splitKey] = Promise.resolve(new Set()); return this.walk(dir, splitKey, n); }
        }
        return { f: null };
      }
      if (f._split === true) continue;
      return { f };
    }
    return { f: null };
  }

  async cardEntry(n) {
    // index.json lists the prefixes that were split into longer ones, so the
    // card's own file is known without walking down through them.
    this.splitP = this.splitP || this.indexFile()
      .then((index) => new Set(index && Array.isArray(index.split) ? index.split : []));
    const { f, unsure } = await this.walk("c", "splitP", n);
    if (unsure) return { hit: null, near: [], unsure };
    if (!f) return { hit: null, near: [] };
    if (typeof f[n] === "string") return { hit: f[n], near: [] };
    const near = closeNames(n, Object.keys(f).filter((k) => typeof f[k] === "string"))
      .map((k) => String(f[k]).split("\n", 1)[0].replace(/^## /, ""));
    return { hit: null, near };
  }

  async lookupCard(name) {
    name = String(name || "").trim();
    if (!norm(name)) return "Give the card's name.";
    // The whole name first (some names hold "//", like SP//dr), then each face
    // of "A // B". A name that can't be read doesn't throw away the others.
    const parts = [name];
    if (name.includes("//")) parts.push(...name.split("//").map((x) => x.trim()).filter(Boolean).slice(0, 3));
    const UNSURE = "Couldn't finish looking up";
    let first = null, fault = null, unchecked = 0, wholeNear = [];
    const notes = [], out = [], seen = new Set();
    for (let i = 0; i < parts.length; i++) {
      let r;
      try {
        r = await this.cardEntry(norm(parts[i]));
      } catch (e) {
        if (!(e instanceof DataError)) throw e;
        first = first || e;
        if (!(e instanceof LookupLimit)) fault = fault || e;
        r = { hit: null, near: [], unsure: e.message };
      }
      if (r.hit) {
        if (i === 0) return cap(r.hit, "more rulings left out");   // the whole name is a card
        if (!seen.has(r.hit)) { seen.add(r.hit); out.push(cap(r.hit, "more rulings left out")); }
      } else if (r.unsure) {
        unchecked++;
        notes.push(`${UNSURE} "${parts[i]}" (${String(r.unsure).replace(/; answer from what you have$/, "")}).`);
      } else if (i > 0 || parts.length === 1) out.push(this.missing(parts[i], r.near));
      else wholeNear = r.near;
    }
    // Nothing could be read at all: report the failure itself, as for one name.
    if (first && unchecked === parts.length) throw first;
    if (unchecked) {
      // The unchecked notes come first, so nothing below reads as "no such card".
      notes.push(fault
        ? "Don't say those aren't cards, and don't fill in their text from memory."
        : "Don't say those aren't cards; answer from what you have.");
      out.unshift(notes.join("\n"));
    }
    return cap(out.join("\n\n") || this.missing(name, wholeNear), "ask for one card at a time");
  }

  missing(name, near) {
    return near.length ? `No card is named exactly "${name}". Close names: ${near.join("; ")}.`
      : `No card named "${name}" was found. Check the spelling, or ask the player for more of the name.`;
  }

  // ---- combos (Commander Spellbook's list, from docs/data/judge/k/) ----

  // { entry: [name, total, rows] } for the normalized name n, { none: true }
  // when the list has no combo with it, or { unsure } when it couldn't be checked.
  async comboEntry(n) {
    this.ksplitP = this.ksplitP || this.indexFile()
      .then((index) => new Set(index && Array.isArray(index.ksplit) ? index.ksplit : []));
    const { f, unsure } = await this.walk("k", "ksplitP", n);
    if (unsure) return { unsure };
    if (!f || !Array.isArray(f[n])) return { none: true };
    return { entry: unpackCombos(f, f[n]) };
  }

  async findCombos(cards) {
    const list = (Array.isArray(cards) ? cards : [cards]).map((x) => String(x == null ? "" : x).trim());
    const names = [], keys = new Set();
    for (const x of list) {
      const k = norm(x);
      if (k && !keys.has(k)) { keys.add(k); names.push(x); }
    }
    if (!names.length) return "Give one to four card names.";
    if (names.length > 4) return "Ask about four cards at most at a time.";
    const index = await this.indexFile();
    const NOT_NO = "Don't say there's no combo.";
    if (index && !index.combos) return `The combo list isn't available right now, so you can't check for known combos. ${NOT_NO}`;
    const looked = await Promise.all(names.map(async (name) => {
      try { return { name, ...(await this.comboEntry(norm(name))) }; } catch (e) {
        if (!(e instanceof DataError)) throw e;
        return { name, unsure: e.message };
      }
    }));
    // One card asked for by two names (its full name and a face) counts once.
    const cardsSeen = new Set();
    const found = looked.filter((x) => {
      if (!x.entry) return true;
      const k = norm(x.entry[0]);
      if (cardsSeen.has(k)) return false;
      cardsSeen.add(k); return true;
    });
    const dated = index && index.combos && index.combos !== "unknown date";
    const head = `Commander Spellbook's list of known combos${dated ? " (as of " + index.combos + ")" : ""}. `
      + "It lists combos players have found, not every way cards interact, and it isn't a rules check.";
    const notes = [];
    for (const x of found) {
      if (x.unsure) notes.push(`Couldn't check "${x.name}" (${String(x.unsure).replace(/; answer from what you have$/, "")}). ${NOT_NO}`);
      else if (x.none && !index) {
        // Without index.json it can't tell a card with no combos from data with no combo files.
        x.none = false; x.unsure = true;
        notes.push(`Couldn't check "${x.name}" (the data list couldn't be read). ${NOT_NO}`);
      } else if (x.none) notes.push(`No combo with "${x.name}" is listed. (If that isn't the card's exact name, look the card up and try again.)`);
    }
    const ok = found.filter((x) => x.entry);
    const out = [head];
    if (found.length === 1 && ok.length) {
      const [name, total, rows] = ok[0].entry;
      const shown = Math.min(rows.length, SHOW_COMBOS);
      out.push(`${total} combo${total === 1 ? "" : "s"} with ${name}.` + (total > shown ? ` ${shown} of the most played, by rounded deck counts:` : ""));
      out.push(...rows.slice(0, SHOW_COMBOS).map(comboLine));
      if (total > SHOW_COMBOS) out.push(`(${total - SHOW_COMBOS} more not shown; name a second card to narrow it down.)`);
    } else if (found.length > 1) {
      // Combos holding every card asked about. Each card's file keeps only
      // its most played combos, so check every list that was found.
      const all = found.every((x) => x.entry);
      // A card that couldn't be checked can still turn up in the other cards' lists.
      const partial = !all && ok.length > 0 && found.every((x) => x.entry || x.unsure);
      const want = found.map((x) => norm(x.entry ? x.entry[0] : x.name));
      const seen = new Set(), hits = [];
      if (all || partial) {
        for (const x of ok) for (const r of x.entry[2]) {
          // Full names and each face, so a face name the player typed still matches.
          const have = new Set(r.c.flatMap((c) => [c, ...c.split(" // ")]).map(norm));
          if (!seen.has(r.id) && want.every((w) => have.has(w))) { seen.add(r.id); hits.push(r); }
        }
      }
      // The most played first. Each file is already in that order, and the sort keeps it within a rounded count.
      hits.sort((a, b) => b.p - a.p);
      // Complete when some card's whole list was in its file.
      const complete = ok.some((x) => x.entry[1] <= x.entry[2].length);
      // Every card asked about: found ones by their full name, unchecked ones as typed.
      const named = found.map((x) => x.entry ? x.entry[0] : x.name).join(" + ");
      if (hits.length) {
        out.push(`${hits.length} listed combo${hits.length === 1 ? "" : "s"} with ${named}, most played first:`);
        out.push(...hits.slice(0, SHOW_COMBOS).map(comboLine));
        if (hits.length > SHOW_COMBOS) out.push(`(${hits.length - SHOW_COMBOS} more not shown.)`);
        if (partial) out.push("(Not every card could be checked, so these come only from the cards that could. Spellbook may list more.)");
        else if (!complete) out.push("(Only each card's most played combos were checked, so Spellbook may list more.)");
      } else if (partial) {
        const checked = ok.map((x) => x.entry[0]).join(" and ");
        const unchecked = found.filter((x) => !x.entry).map((x) => x.name).join(" and ");
        out.push(complete
          ? `No listed combo uses ${named} together: the whole combo list of ${ok.find((x) => x.entry[1] <= x.entry[2].length).entry[0]} was checked, though ${unchecked} couldn't be looked up.`
          : `None of the most played combos of ${checked} include ${unchecked}. ${unchecked} couldn't be checked, so Spellbook may still list one.`);
      } else if (all) {
        out.push(complete ? `No listed combo uses ${named} together.`
          : `None of the most played combos use ${named} together. Spellbook may still list a rarer one, so say "none found among the most played combos".`);
        for (const x of ok) out.push(`${x.entry[0]} is in ${x.entry[1]} listed combo${x.entry[1] === 1 ? "" : "s"} in all.`);
      }
    }
    if (notes.length) out.splice(1, 0, ...notes);
    return cap(out.join("\n"), "ask about fewer cards");
  }

  // ---- rules ----

  async getRule(number) {
    const raw = String(number || "").trim();
    const m = raw.replace(/^(cr|rule)\s*/i, "").replace(/\s+/g, "").replace(/\.$/, "")
      .match(/^(\d{3})(?:\.(\d{1,3})([a-z])?)?$/i);
    if (!m) return `"${raw}" is not a rule number. Rule numbers look like 702.19 or 702.19b.`;
    const sec = m[1];
    const num = m[2] ? `${sec}.${m[2]}${(m[3] || "").toLowerCase()}` : sec;
    const rules = await this.file("r/" + sec + ".json");
    if (!rules || typeof rules[num] !== "string") return `There is no rule ${num}.`;
    const lines = [];
    if (num === sec) {
      // A whole section is too long, so list its parts.
      lines.push(`${sec}. ${rules[sec]}`);
      for (const [k, t] of Object.entries(rules)) {
        if (/^\d{3}\.\d+$/.test(k)) lines.push(`${k} ${t.length > 90 ? t.slice(0, 90) + "..." : t}`);
      }
      return cap(lines.join("\n"), `look up one part, like ${sec}.1`);
    }
    const kids = m[3] ? null : new RegExp("^" + num.replace(".", "\\.") + "[a-z]$");
    for (const [k, t] of Object.entries(rules)) {
      if (k === num || (kids && kids.test(k))) lines.push(`${k} ${t}`);
    }
    return cap(lines.join("\n"), `look up one subrule, like ${num}a`);
  }

  async searchRules(query) {
    const q = String(query || "").toLowerCase();
    const words = [...new Set(q.match(/[a-z0-9]+/g) || [])].filter((w) => w.length >= 3 && !STOP.has(w));
    if (!words.length) return "Give a few words to search for, like \"trample deathtouch\".";
    const index = await this.file("index.json");
    if (!index) throw new DataError("rules index is missing");
    const score = (text) => {
      const t = text.toLowerCase();
      const tw = new Set(t.match(/[a-z0-9]+/g) || []);
      let s = 0;
      for (const w of words) if (tw.has(w)) s += 2; else if (t.includes(w)) s += 1;
      if (t.length >= 3 && q.includes(t)) s += 3;   // the whole name is in the question
      return s;
    };
    const hits = [];
    for (const [num, title] of Object.entries(index.headings || {})) {
      const s = score(title);
      if (s) hits.push({ s: s + 1, line: `${num} ${title}` });
    }
    for (const [phrase, num] of Object.entries(index.kw || {})) {
      const s = score(phrase);
      if (s) hits.push({ s, line: `${num} (keyword "${phrase}")` });
    }
    const terms = [];
    for (const term of index.glossary || []) {
      const s = score(term);
      if (s) terms.push({ s: s + 1, term });
    }
    terms.sort((a, b) => b.s - a.s);
    if (terms.length) {
      const g = (await this.file("g.json")) || {};
      for (const { s, term } of terms.slice(0, 4)) {
        const d = String(g[term] || "").replace(/\u2028/g, " ");
        hits.push({ s, line: `Glossary "${term}": ${d.length > 400 ? d.slice(0, 400) + "..." : d}` });
      }
    }
    hits.sort((a, b) => b.s - a.s);
    const seen = new Set();
    const lines = [];
    for (const h of hits) {
      if (seen.has(h.line)) continue;
      seen.add(h.line); lines.push(h.line);
      if (lines.length >= 10) break;
    }
    if (!lines.length) return `Nothing matched "${query}". Try other words, or look up a rule number.`;
    return cap(`Comprehensive Rules (effective ${index.effective || "unknown"}). Matches:\n` + lines.join("\n"),
      "search with fewer words");
  }
}

const SHOW_COMBOS = 8;   // combos shown from one lookup
const BRACKETS = { R: "Ruthless", S: "Spicy", P: "Powerful", O: "Oddball", C: "Core", E: "Exhibition", B: "not legal in Commander" };

// A combo file stores names and results once, in _s; rows point into it.
function unpackCombos(f, raw) {
  const table = Array.isArray(f._s) ? f._s : [];
  const at = (i) => {
    const v = table[i];
    if (typeof v !== "string") throw new DataError("combo data was not readable");
    return v;
  };
  const many = (xs) => (Array.isArray(xs) ? xs : []).map(at);
  if (!Array.isArray(raw) || typeof raw[0] !== "string" || !Array.isArray(raw[2])) throw new DataError("combo data was not readable");
  const rows = raw[2].filter((r) => r && typeof r === "object").map((r) => ({
    id: String(r.id || ""), c: many(r.c), r: many(r.r), n: many(r.n), k: many(r.k),
    q: Object.entries(r.q && typeof r.q === "object" ? r.q : {}).map(([i, q]) => [at(+i), q]),
    p: Number(r.p) || 0, b: typeof r.b === "string" ? r.b : "",
  }));
  return [raw[0], Math.max(Number(raw[1]) || 0, rows.length), rows];
}

function comboLine(r, i) {
  const more = r.r.length > 4 ? `, and ${r.r.length - 4} more` : "";
  return `${i + 1}. ${r.c.join(" + ")}` + (r.n.length ? `, plus ${r.n.join(", ")}` : "")
    + `. Result: ${r.r.slice(0, 4).join("; ")}${more}.`
    + (r.k.length ? ` ${r.k.join(" and ")} must be the commander.` : "")
    + (r.q.length ? ` Needs ${r.q.map(([n, q]) => `${q} copies of ${n}`).join(", ")}.` : "")
    + (BRACKETS[r.b] ? ` Bracket: ${BRACKETS[r.b]}.` : "")
    + ` ${r.p >= 10 ? `In roughly ${r.p.toLocaleString("en-US")}+ decks` : r.p ? "In under 10 decks" : "In few or no decks"} on EDHREC. Spellbook combo ${r.id}.`;
}

const STOP = new Set(["the", "and", "for", "with", "that", "this", "what", "when", "does", "how", "can",
  "into", "from", "your", "you", "are", "its", "has", "have", "who", "why", "will", "would",
  "rule", "rules", "card", "cards", "magic", "about", "there", "then", "than", "while", "which"]);
