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

  async cardEntry(n) {
    // index.json lists the prefixes that were split into longer ones, so the
    // card's own file is known without walking down through them. Without the
    // list (older data, or index.json unreadable) the walk below still works.
    // Lookups run side by side, so they share one read of the list.
    // Any trouble reading it just means walking, as with older data.
    if (!this.splitP) {
      const p = this.file("index.json")
        .catch((e) => {
          // Out of time or lookups: no fetch was made, so a later lookup may try again.
          if (e instanceof LookupLimit && this.splitP === p) this.splitP = null;
          else if (!(e instanceof DataError)) console.error("index_read_bug", String(e && e.stack || e).slice(0, 300));
          return null;
        })
        .then((index) => new Set(index && Array.isArray(index.split) ? index.split : []));
      this.splitP = p;
    }
    const split = await this.splitP;
    let len = 2;
    while (len < MAX_PREFIX && split.has(prefix(n, len))) len++;
    const jumped = len > 2;
    for (; len <= MAX_PREFIX; len++) {
      const f = await this.file("c/" + prefix(n, len) + ".json");
      if (!f) {
        // No file: either no card starts this way, or the list is out of step
        // with the card files. The file one letter up tells which.
        if (jumped && len > 2) {
          // Out of time or lookups for that check: say so, never "no such card".
          let up;
          try { up = await this.file("c/" + prefix(n, len - 1) + ".json"); } catch (e) {
            if (e instanceof LookupLimit) return { hit: null, near: [], unsure: e.message };
            throw e;
          }
          if (!(up && up._split === true)) { this.splitP = Promise.resolve(new Set()); return this.cardEntry(n); }
        }
        return { hit: null, near: [] };
      }
      if (f._split === true) continue;
      if (typeof f[n] === "string") return { hit: f[n], near: [] };
      const near = closeNames(n, Object.keys(f).filter((k) => typeof f[k] === "string"))
        .map((k) => String(f[k]).split("\n", 1)[0].replace(/^## /, ""));
      return { hit: null, near };
    }
    return { hit: null, near: [] };
  }

  async lookupCard(name) {
    name = String(name || "").trim();
    if (!norm(name)) return "Give the card's name.";
    // The whole name first (some names hold "//", like SP//dr), then each face of "A // B".
    if (!name.includes("//")) {
      const r = await this.cardEntry(norm(name));   // a failed fetch is a failed lookup
      if (r.hit) return cap(r.hit, "more rulings left out");
      return r.unsure ? this.unsure(name, r.unsure) : this.missing(name, r.near);
    }
    // With faces, one part that can't be read doesn't throw away the others.
    let failed = null;
    const entry = async (n) => {
      try { return await this.cardEntry(n); } catch (e) {
        if (!(e instanceof DataError)) throw e;
        if (!(e instanceof LookupLimit)) failed = failed || e;
        return { hit: null, near: [], unsure: e.message };
      }
    };
    const whole = await entry(norm(name));
    if (whole.hit) return cap(whole.hit, "more rulings left out");
    const out = [], seen = new Set();
    let found = false;
    for (const part of name.split("//").map((x) => x.trim()).filter(Boolean).slice(0, 3)) {
      const r = await entry(norm(part));
      if (r.hit) { found = true; if (!seen.has(r.hit)) { seen.add(r.hit); out.push(cap(r.hit, "more rulings left out")); } }
      else out.push(r.unsure ? this.unsure(part, r.unsure) : this.missing(part, r.near));
    }
    if (failed && !found) throw failed;   // nothing to show: report the failure itself
    // The whole name couldn't be checked: say so first, so nothing below reads as "no such card".
    if (whole.unsure) out.unshift(this.unsure(name, whole.unsure));
    return cap(out.join("\n\n") || this.missing(name, whole.near), "ask for one card at a time");
  }

  unsure(name, why) {
    return `Couldn't finish looking up "${name}" (${String(why || "no more lookups for this question").replace(/; answer from what you have$/, "")}). Don't say it isn't a card; answer from what you have.`;
  }

  missing(name, near) {
    return near.length ? `No card is named exactly "${name}". Close names: ${near.join("; ")}.`
      : `No card named "${name}" was found. Check the spelling, or ask the player for more of the name.`;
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

const STOP = new Set(["the", "and", "for", "with", "that", "this", "what", "when", "does", "how", "can",
  "into", "from", "your", "you", "are", "its", "has", "have", "who", "why", "will", "would",
  "rule", "rules", "card", "cards", "magic", "about", "there", "then", "than", "while", "which"]);
