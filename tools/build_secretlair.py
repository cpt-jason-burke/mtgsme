"""Build the Secret Lair data for the app: docs/data/secretlair.json.

Secret Lair cards are Scryfall's set "sld". The card source the rest of the app uses (mtg.wtf) lags behind new drops and,
for most older drops, gives a later date than the one the drop first went on sale (checked 2026-11-30: 675 of 765 drops
differ, and Wizards' own announcements agree with Scryfall: Star Trek went on sale Nov 9, not Dec 16). So this file holds:
  recent: cards Scryfall released in the last RECENT_DAYS days (or later), [name, number, date, usd, usd_foil], newest first.
          The app shows drops mtg.wtf doesn't list yet (Scryfall doesn't name drops) and "just released" from it.
  fix:    {collector number of a drop's first card: Scryfall's date}, only for drops whose date differs from precons.json.
          The app applies it when it loads the drop list.
  total:  Scryfall's card count for the set (a sanity check for the next run).

usage: python3 tools/build_secretlair.py [--full] [--force]
  default: reads just the recent cards (one request) and keeps the earlier "fix", adding to it for drops it can see.
  --full:  reads the whole set (about 17 requests, once a day in the workflow) and recomputes "fix".
Nothing is replaced if Scryfall's answer looks incomplete.
"""
import collections, json, os, re, sys, time, urllib.error, urllib.parse, urllib.request
from datetime import date, datetime, timedelta, timezone

UA = "MTGSME/1.0 (Secret Lair drops for a personal Magic app; +https://github.com/cpt-jason-burke/mtgsme)"
root = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..")
OUT = os.path.join(root, "docs", "data", "secretlair.json")
PRECONS = os.path.join(root, "docs", "data", "precons.json")
RECENT_DAYS = 90
full = "--full" in sys.argv
force = "--force" in sys.argv


def get(url):
    """JSON from Scryfall. A 429 (too many requests) waits as long as Scryfall asks, then tries again."""
    for attempt in range(5):
        req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept": "application/json"})
        try:
            with urllib.request.urlopen(req, timeout=60) as r:
                return json.load(r)
        except urllib.error.HTTPError as e:
            if e.code != 429 or attempt == 4:
                raise
            try:
                wait = int(e.headers.get("Retry-After") or 10)
            except ValueError:   # a date instead of seconds
                wait = 10
            time.sleep(min(60, wait + 1))


def search(q):
    cards, url, total = [], "https://api.scryfall.com/cards/search?" + urllib.parse.urlencode({"q": q, "unique": "prints", "order": "released", "dir": "desc", "include_extras": "true"}), None
    while url:
        try:
            page = get(url)
        except urllib.error.HTTPError as e:
            if e.code == 404 and not cards:   # Scryfall answers 404 when nothing matches
                return [], 0
            raise
        if page.get("object") != "list":
            raise ValueError(str(page.get("details") or page.get("object")))
        total = page.get("total_cards", total)
        cards += page["data"]
        url = page.get("next_page") if page.get("has_more") else None
        time.sleep(0.15)
    if total is not None and len(cards) != total:
        raise ValueError(f"got {len(cards)} of {total} cards")
    for c in cards:
        if not (c.get("collector_number") and c.get("name") and c.get("released_at")):
            raise ValueError("a card without number, name or date")
    return cards, total


def slim(c):
    p = c.get("prices") or {}
    num = lambda x: round(float(x), 2) if x else 0
    return [c["name"], c["collector_number"], c["released_at"], num(p.get("usd")), num(p.get("usd_foil") or p.get("usd_etched"))]


def scry_num(n, by_num):
    """The card source writes some Secret Lair numbers with an "a" Scryfall doesn't have (2744a is Scryfall's 2744)."""
    return n if n in by_num else (n[:-1] if re.fullmatch(r"\d+a", n) and n[:-1] in by_num else None)


def mode_dates(drops, by_num, complete_only=False):
    """{first sld number of a drop (as precons.json writes it): the date most of its cards were released}, for drops whose date
    differs from precons.json. complete_only: skip a drop unless every one of its cards is in by_num (when by_num holds only part of the set)."""
    fix = {}
    for d in drops:
        nums = [r[3] for r in d.get("main", []) if r[2] == "sld"]
        ds = [by_num[k] for k in (scry_num(n, by_num) for n in nums) if k]
        if ds and not (complete_only and len(ds) < len(nums)):
            best = collections.Counter(ds).most_common(1)[0][0]
            if best != d["d"]:
                fix[nums[0]] = best
    return fix


def main():
    old = {}
    if os.path.exists(OUT):
        try:
            old = json.load(open(OUT))
        except ValueError:
            old = {}
    cutoff = (date.today() - timedelta(days=RECENT_DAYS)).isoformat()
    drops = [d for d in json.load(open(PRECONS)).get("d", []) if d.get("y") == "sld"]
    if full or "fix" not in old:
        cards, total = search("set:sld")
        if old.get("total") and total < 0.9 * old["total"]:
            raise SystemExit(f"Scryfall lists {total} Secret Lair cards, far fewer than the {old['total']} last time; keeping the old file")
        by_num = {c["collector_number"]: c["released_at"] for c in cards}
        fix = mode_dates(drops, by_num)
        recent_cards = [c for c in cards if c["released_at"] >= cutoff]
    else:
        recent_cards, _ = search("set:sld date>=" + cutoff)
        total = old.get("total", 0)
        fix = dict(old["fix"])
        fix.update(mode_dates(drops, {c["collector_number"]: c["released_at"] for c in recent_cards}, True))
        # prices move all day; only the daily full run updates the ones already listed, so a price change alone doesn't commit every 6 hours
        had = {c[1]: c[3:] for c in old.get("recent", [])}
        for c in recent_cards:
            if c["collector_number"] in had:
                c["prices"] = {"usd": had[c["collector_number"]][0], "usd_foil": had[c["collector_number"]][1]}
    if not recent_cards and old.get("recent") and not force:
        raise SystemExit("Scryfall returned no recent Secret Lair cards; keeping the old file")
    recent_cards.sort(key=lambda c: (c["released_at"], c["collector_number"].zfill(6)), reverse=True)
    out = {"built": datetime.now(timezone.utc).isoformat(), "total": total, "cutoff": cutoff, "recent": [slim(c) for c in recent_cards], "fix": dict(sorted(fix.items()))}
    strip = lambda j: {k: j.get(k) for k in ("total", "recent", "fix")}
    if old and strip(old) == strip(out) and not force:
        print("Secret Lair data unchanged", file=sys.stderr)
        return
    json.dump(out, open(OUT, "w"), ensure_ascii=False, separators=(",", ":"))
    print(f"Secret Lair: {len(out['recent'])} recent cards, {len(fix)} dates corrected, {total} cards in the set", file=sys.stderr)


if __name__ == "__main__":
    main()
