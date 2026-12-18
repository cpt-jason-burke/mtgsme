"""Fetch Magic news headlines for the MTGSME homepage and write docs/data/news.json.

Sources: Wizards' news hub, EDHREC articles, and r/magicTCG (posts flaired as leaks are marked).
A fourth list, "secretlair", collects Secret Lair news: Wizards' archive search for "secret lair", plus anything the
other sources posted about it. It is kept between runs (up to SL_KEEP_DAYS), so older announcements stay findable.
A fifth, "store", is the Secret Lair store's own "Coming Soon" teasers (names only, no dates).
Each source is fetched separately; a source that fails is recorded with its error and skipped. A failed source keeps its
previous headlines for at most STALE_DAYS, then shows none (so the app can ask the reader's own device instead).
Every source records "at", the last time it really worked.
usage: python3 tools/fetch_news.py
"""
import html, json, os, re, sys, urllib.request
import xml.etree.ElementTree as ET
from datetime import datetime, timedelta, timezone
from email.utils import parsedate_to_datetime

OUT = os.path.join(os.path.dirname(__file__), "..", "docs", "data", "news.json")
UA = "MTGSME/1.0 (news headlines for a personal Magic app; +https://github.com/cpt-jason-burke/mtgsme)"
LIMIT = 15
STALE_DAYS = 3        # how long a failing source may keep showing its last headlines
SL_KEEP_DAYS = 180    # how long a Secret Lair item stays on the Secret Lair list
SL_KEEP = 40
MAX_ARTICLE_FETCH = 25  # article pages read per run, for each of the news page and the archive search, to learn a Wizards article's date and picture (only new ones are read)
WIZ = "https://magic.wizards.com"
MIN_STORE_PAGE = 100_000   # the real store page is about 500 KB
STORE = "https://secretlair.wizards.com/us"   # robots.txt allows /us; the "Coming Soon" teasers are in the page's upcoming_event_slides
SL_RE = re.compile(r"secret[ -]?lair|superdrop", re.I)
MONTHS = "January|February|March|April|May|June|July|August|September|October|November|December"
LAUNCH_RE = re.compile(r"(?:launch(?:es)?|(?:arrives?|goes? on sale)(?=[^.!?]{0,60}?(?:storefront|secret ?lair)))\b[^.!?]{0,80}?\b(" + MONTHS + r")\s+(\d{1,2})(?!\d)(?:st|nd|rd|th)?(?:,\s*(\d{4}))?", re.I)


def get(url):
    req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept": "application/rss+xml, application/atom+xml, application/json, text/html;q=0.8, */*;q=0.5"})
    with urllib.request.urlopen(req, timeout=30) as r:
        return r.read()


def iso(text):
    if not text:
        return ""
    try:
        return parsedate_to_datetime(text).astimezone(timezone.utc).isoformat()
    except (TypeError, ValueError):
        pass
    try:
        return datetime.fromisoformat(text.replace("Z", "+00:00")).astimezone(timezone.utc).isoformat()
    except ValueError:
        return ""


def clean(t):
    return re.sub(r"\s+", " ", html.unescape(re.sub(r"<[^>]+>", " ", t or ""))).strip()


def first(*els):
    """First element that exists (an XML element with no children is falsy, so `or` cannot be used)."""
    return next((e for e in els if e is not None), None)


def parse_feed(data, source):
    """RSS 2.0 or Atom."""
    root = ET.fromstring(data)
    ns = {"a": "http://www.w3.org/2005/Atom", "media": "http://search.yahoo.com/mrss/"}
    items = []
    for it in root.iter("item"):
        img = first(it.find("media:content", ns), it.find("media:thumbnail", ns), it.find("enclosure"))
        items.append({"title": clean(it.findtext("title")), "link": (it.findtext("link") or "").strip(), "date": iso(it.findtext("pubDate")), "source": source,
                      "img": img.get("url") if img is not None and (img.get("type") or "image").startswith("image") else ""})
    for e in root.iter("{http://www.w3.org/2005/Atom}entry"):
        link = first(e.find("a:link[@rel='alternate']", ns), e.find("a:link", ns))
        items.append({"title": clean(e.findtext("a:title", default="", namespaces=ns)), "link": link.get("href") if link is not None else "",
                      "date": iso(e.findtext("a:updated", default="", namespaces=ns) or e.findtext("a:published", default="", namespaces=ns)), "source": source, "img": ""})
    return [i for i in items if i["title"] and i["link"]][:LIMIT]


def wizards_cat(link):
    """The category is the first path part after /en/news/ (announcements, feature, mtg-arena, making-magic, card-preview...)."""
    m = re.search(r"/en/news/([a-z0-9-]+)/", link)
    if not m:
        return ""
    c = m.group(1)
    return "MTG Arena" if c == "mtg-arena" else c.replace("-", " ").title()


def parse_wizards_page(page):
    """Article links and titles from a Wizards news page (the news hub, or an archive search)."""
    items, seen = [], set()
    for m in re.finditer(r'<a[^>]+href="((?:https://magic\.wizards\.com)?/en/news/[a-z0-9-]+/[a-z0-9-]+)"[^>]*>(.*?)</a>', page, re.S):
        link, inner = m.group(1), m.group(2)
        if link.startswith("/"):
            link = WIZ + link
        title = clean(inner)
        if link in seen or len(title) < 12:
            continue
        seen.add(link)
        img = re.search(r'<img[^>]+src="([^"]+)"', inner)
        items.append({"title": title[:180], "link": link, "date": "", "source": "Wizards", "cat": wizards_cat(link), "img": img.group(1) if img else ""})
    return items


def parse_launch(page, published):
    """The on-sale date a Secret Lair announcement gives ("... launches on November 30, 2026"), as YYYY-MM-DD, or "".
    A date without a year takes the year it was published in, or the next one if that month has already passed."""
    body = re.sub(r"<(script|style)\b.*?</\1>", " ", page, flags=re.S | re.I)
    m = LAUNCH_RE.search(clean(body))
    if not m:
        return ""
    month = [x.lower() for x in MONTHS.split("|")].index(m.group(1).lower()) + 1
    pub = parse_time(published) if published else None
    year = int(m.group(3)) if m.group(3) else (pub.year + (1 if pub and month < pub.month else 0) if pub else None)
    try:
        when = datetime(year, month, int(m.group(2))) if year else None
    except ValueError:
        return ""
    if when and pub and not (-30 <= (when.date() - pub.date()).days <= 240):
        return ""   # nowhere near the article's own date: probably a date from the story, not the on-sale date
    return when.date().isoformat() if when else ""


def parse_article(page, want_launch=False):
    """(published date, picture, launch date) from a Wizards article page: its JSON-LD datePublished, its og:image, and for Secret Lair
    announcements the on-sale date in the text."""
    d = re.search(r'"datePublished"\s*:\s*"([^"]+)"', page)
    date = iso(d.group(1)) if d else ""
    if not date:
        t = re.search(r"<time[^>]*>\s*([A-Z][a-z]{2}) (\d{1,2}), (\d{4})\s*</time>", page)
        if t:
            try:
                date = datetime.strptime(" ".join(t.groups()), "%b %d %Y").replace(tzinfo=timezone.utc).isoformat()
            except ValueError:
                pass
    im = re.search(r'<meta[^>]+property="og:image"[^>]+content="([^"]+)"', page) or re.search(r'<meta[^>]+content="([^"]+)"[^>]+property="og:image"', page)
    return date, (html.unescape(im.group(1)) if im else ""), (parse_launch(page, date) if want_launch else "")


def is_sl(it):
    return bool(SL_RE.search(it["title"] + " " + it["link"]))


def enrich(items, known, budget):
    """Give each Wizards item its date and picture: reuse what an earlier run found, else read the article page (new ones only).
    A Secret Lair article (its title or link says so) is also read for its on-sale date ("launch"); "launch" is stored even when
    empty, so an article without one isn't read again every run."""
    for it in items:
        old = known.get(it["link"]) or {}
        sl = is_sl(it)
        if old.get("date") and not (sl and "launch" not in old):
            it["date"], it["img"] = old["date"], old.get("img") or it["img"]
            if sl:
                it["launch"] = old.get("launch", "")
        elif budget[0] > 0:
            budget[0] -= 1
            try:
                date, img, launch = parse_article(get(it["link"]).decode("utf-8", "replace"), sl)
                it["date"], it["img"] = date, img or it["img"]
                if sl:
                    it["launch"] = launch
            except Exception:
                pass   # no date this time; the next run tries again
    return items


def newest_first(items):
    """Dated items newest first; undated ones keep their order, after the dated ones."""
    return sorted(items, key=lambda i: i.get("date") or "", reverse=True)


def wizards(known, budget):
    # Wizards offers no feed (the old guesses at rss.xml and news.rss all answer 404, checked 2026-11-30), so read the news page.
    items = enrich(parse_wizards_page(get(WIZ + "/en/news").decode("utf-8", "replace")), known, budget)
    return newest_first(items)[:LIMIT]


def wizards_secret_lair(known, budget):
    """Wizards' archive search for "secret lair": two pages, newest 16 articles."""
    items = parse_wizards_page(get(WIZ + "/en/news/archive?search=secret+lair").decode("utf-8", "replace"))
    try:
        items += parse_wizards_page(get(WIZ + "/en/news/archive?search=secret+lair&page=2").decode("utf-8", "replace"))
    except Exception:
        pass   # the second page is a bonus
    seen, uniq = set(), []
    for i in items:
        if i["link"] not in seen:
            seen.add(i["link"])
            uniq.append(i)
    return newest_first(enrich([i for i in uniq if is_sl(i)], known, budget))   # only real Secret Lair articles, not any other link on the page


def edhrec():
    return parse_feed(get("https://edhrec.com/articles/feed"), "EDHREC")


def reddit():
    # Reddit often refuses cloud servers; try the JSON listing, then the RSS feed (no flairs there, so leaks are guessed from titles).
    try:
        return parse_reddit(json.loads(get("https://www.reddit.com/r/magicTCG/hot.json?limit=40&raw_json=1")))
    except Exception:
        items = parse_feed(get("https://www.reddit.com/r/magicTCG/hot/.rss"), "r/magicTCG")
        for i in items:
            i["leak"] = "leak" in i["title"].lower()
        return items


def parse_reddit(data):
    out = []
    for c in data.get("data", {}).get("children", []):
        p = c.get("data", {})
        if p.get("stickied"):
            continue
        flair = p.get("link_flair_text") or ""
        thumb = p.get("thumbnail") or ""
        out.append({"title": clean(p.get("title")), "link": "https://www.reddit.com" + p.get("permalink", ""), "date": datetime.fromtimestamp(p.get("created_utc", 0), timezone.utc).isoformat(),
                    "source": "r/magicTCG", "flair": flair, "leak": "leak" in flair.lower() or "leak" in (p.get("title") or "").lower()[:40],
                    "score": p.get("score", 0), "comments": p.get("num_comments", 0), "img": thumb if thumb.startswith("http") else ""})
    return out[:25]


def balanced_array(text, start):
    """The JSON array that starts at text[start] == "[", or None if it never closes."""
    depth, in_str, esc = 0, False, False
    for n in range(start, len(text)):
        ch = text[n]
        if in_str:
            if esc:
                esc = False
            elif ch == "\\":
                esc = True
            elif ch == '"':
                in_str = False
        elif ch == '"':
            in_str = True
        elif ch == "[":
            depth += 1
        elif ch == "]":
            depth -= 1
            if depth == 0:
                return text[start:n + 1]
    return None


def parse_store(page, prev=(), now=None):
    """The Secret Lair store's teasers ("Doomsdrop", "Coming Soon") from its home page, as news items. An empty list is a real answer
    (no drop is teased); a page that isn't the store's, or whose teaser data can't be read, raises so the old list is kept instead.
    The idea of reading upcoming_event_slides comes from rilthewiz/secret-lair-watch (MIT)."""
    if "Secret Lair" not in (re.search(r"<title>(.*?)</title>", page, re.S | re.I) or [None, ""])[1]:
        raise ValueError("not the Secret Lair store page (a queue or error page?)")
    arrays = [m.end() for m in re.finditer(r"upcoming_event_slides\s*=\s*(?=\[)", page)]
    if not arrays:
        # With nothing teased the store leaves the whole block out (seen 2026-12-18, after Doomsdrop launched), so that is an answer,
        # but only from a full store page: a short page is a queue or error page.
        if len(page) < MIN_STORE_PAGE:
            raise ValueError("the store page is too short to be the store (a queue or error page?)")
        return []
    seen_at = {i.get("link"): i.get("seen") for i in prev}
    items, keys = [], set()
    for start in arrays:
        raw = balanced_array(page, start)
        if raw is None:
            raise ValueError("the store's upcoming_event_slides never closes")
        if raw != "[]" and re.match(r"\s*\.", page[start + len(raw):]):
            raise ValueError("the store's upcoming_event_slides is filtered or changed after it is set (layout changed?)")
        try:
            slides = json.loads(raw)
        except ValueError:
            try:
                slides = json.loads(re.sub(r",\s*([\]}])", r"\1", raw))   # hand-kept JSON with a trailing comma
            except ValueError:
                raise ValueError("the store's upcoming_event_slides can't be read")
        for sl in slides if isinstance(slides, list) else []:
            if not isinstance(sl, dict) or sl.get("visible") is False:
                continue
            title = clean(str(sl.get("title") or sl.get("event_name") or ""))
            anchor = str(sl.get("anchor_link") or "").strip().lstrip("#/")
            key = re.sub(r"[^a-z0-9]+", "-", (anchor or title).lower()).strip("-")
            if not title or not key or key in keys:
                continue
            keys.add(key)
            link = STORE + "#" + (anchor or key)   # one link per teaser, so each keeps its own "seen"
            items.append({"title": title[:120], "link": link, "date": "", "source": "Secret Lair store", "status": clean(str(sl.get("subtitle") or ""))[:40],
                          "seen": seen_at.get(link) or (now.isoformat() if now else "")})
    return items


def parse_time(text):
    try:
        return datetime.fromisoformat(text)
    except (TypeError, ValueError):
        return None


def last_good(prev):
    """When a source last worked: its recorded "at", else (older files) the date of its newest headline, else None."""
    t = parse_time(prev.get("at"))
    if t:
        return t
    dates = [parse_time(i.get("date")) for i in prev.get("items", [])]
    dates = [d for d in dates if d]
    return max(dates) if dates else None


def run_source(fn, prev, now, empty_ok=False):
    """One source's record: {ok, items, error, at}. A failing source keeps its last headlines only while they are fresh.
    empty_ok: an empty list is a real answer (the store teases nothing), not a failure."""
    try:
        items = fn()
        error = "" if items or empty_ok else "no items found"
    except Exception as e:
        items, error = None, f"{type(e).__name__}: {e}"[:200]
    if items is not None and (items or empty_ok):
        return {"ok": True, "items": items, "error": "", "at": now.isoformat()}
    at = last_good(prev)
    keep = prev.get("items", []) if at and now - at <= timedelta(days=STALE_DAYS) else []
    if not keep and prev.get("items"):
        error = (error + f" (last worked {at.date()})" if at else error)[:200]
    return {"ok": False, "items": keep, "error": error, "at": at.isoformat() if at else ""}


def secret_lair(archive, others, prev, now):
    """The Secret Lair list: the archive search, plus any other headline that mentions Secret Lair, plus what earlier runs kept."""
    by = {}
    for i in prev.get("items", []) + others + archive["items"]:
        cur = by.setdefault(i["link"], {})
        for k, v in i.items():
            if v not in ("", None) or k not in cur:   # a later copy fills in, never blanks
                cur[k] = v
    cutoff = now - timedelta(days=SL_KEEP_DAYS)
    for i in by.values():
        i.setdefault("seen", now.isoformat())   # when it first joined the list, so an item that never gets a date still expires
    keep = [i for i in by.values() if (parse_time(i.get("date")) or parse_time(i["seen"]) or now) >= cutoff]
    return newest_first(keep)[:SL_KEEP]


def main():
    now = datetime.now(timezone.utc)
    result = {"built": now.isoformat(), "sources": {}}
    old, old_built = {}, None
    if os.path.exists(OUT):
        try:
            saved = json.load(open(OUT))
            old, old_built = saved.get("sources", {}), parse_time(saved.get("built"))
        except ValueError:
            old = {}
    # what earlier runs learned about each Wizards article (its date and picture), so only new articles are read
    known = {i["link"]: i for v in old.values() for i in v.get("items", []) if i.get("date")}
    plan = (("wizards", lambda: wizards(known, [MAX_ARTICLE_FETCH])), ("edhrec", edhrec), ("reddit", reddit))
    for key, fn in plan:
        result["sources"][key] = run_source(fn, old.get(key, {}), now)
    archive = run_source(lambda: wizards_secret_lair(known, [MAX_ARTICLE_FETCH]), old.get("secretlair", {}), now)
    old_store = old.get("store", {})
    result["sources"]["store"] = run_source(lambda: parse_store(get(STORE).decode("utf-8", "replace"), old_store.get("items", []), now), old_store, now, empty_ok=True)
    others = [i for k in ("wizards", "edhrec", "reddit") for i in result["sources"][k]["items"] if is_sl(i)]
    sl = {"ok": archive["ok"], "items": secret_lair(archive, others, old.get("secretlair", {}), now), "error": archive["error"], "at": archive["at"]}
    result["sources"]["secretlair"] = sl
    for key, v in result["sources"].items():
        print(key, "ok" if v["ok"] else "FAILED " + v["error"], len(v["items"]), file=sys.stderr)
    # Rewrite the file only when the headlines (or a source's health) changed, or once a day so each source's "at" stays current
    # (the daily price and combo refreshes commit then anyway). A run where nothing changed otherwise publishes nothing.
    strip = lambda r: {k: (v["ok"] or k == "store", [(i.get("link"), i.get("date"), i.get("launch"), i.get("img"), i.get("status")) for i in v["items"]]) for k, v in r["sources"].items()}
    if old and old_built and now - old_built < timedelta(hours=24) and strip({"sources": old}) == strip(result):
        print("headlines unchanged", file=sys.stderr)
        return
    json.dump(result, open(OUT, "w"), ensure_ascii=False, separators=(",", ":"))


if __name__ == "__main__":
    main()
