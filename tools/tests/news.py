"""Offline checks for tools/fetch_news.py and tools/build_secretlair.py (no network). Run before pushing: python3 tools/tests/news.py
The page snippets are small copies of what Wizards' pages looked like on 2026-11-30."""
import os, sys, unittest
from datetime import datetime, timedelta, timezone

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
import fetch_news as F
import build_secretlair as S

NOW = datetime(2026, 11, 30, 12, 0, tzinfo=timezone.utc)
iso = lambda dt: dt.isoformat()
item = lambda link, date="", **kw: {"title": "Title " + link, "link": link, "date": date, "source": "Wizards", "img": "", **kw}

HUB = """
<a href="/en/news/announcements/secret-lair-my-arrakis-my-superdrop"><h3 class="x">Secret Lair: My Arrakis, My Superdrop</h3></a>
<a href="/en/news/mtg-arena/announcements-november-23-2026"><h3>MTG Arena Announcements &ndash; November 23, 2026</h3></a>
<a href="/en/news/announcements/secret-lair-my-arrakis-my-superdrop">Read more</a>
<a href="/en/news/announcements">Announcements</a>
<a href="/en/news/archive?author=1">Wizards of the Coast</a>
<a href="https://magic.wizards.com/en/news/feature/magic-rules-blog-mana-abilities"><h3>Magic Rules Blog: Mana Abilities</h3></a>
"""
ARTICLE = """<meta property="og:image" content="https://images.ctfassets.net/a/b.webp?x=1&amp;y=2">
<script type="application/ld+json">{"datePublished": "2026-11-18T09:00-07:00", "dateModified": "2026-11-23T19:35:53.871Z"}</script>
<p>Your journey begins when this Superdrop launches on November 30, 2026, on MagicSecretLair.</p><time>Nov 18, 2026</time>"""


class Wizards(unittest.TestCase):
    def test_category_from_link(self):
        self.assertEqual(F.wizards_cat("https://magic.wizards.com/en/news/mtg-arena/x"), "MTG Arena")
        self.assertEqual(F.wizards_cat("https://magic.wizards.com/en/news/making-magic/x"), "Making Magic")
        self.assertEqual(F.wizards_cat("https://magic.wizards.com/en/news/announcements/x"), "Announcements")

    def test_page_links_titles_and_dedupe(self):
        items = F.parse_wizards_page(HUB)
        self.assertEqual([i["link"].rsplit("/", 1)[1] for i in items], ["secret-lair-my-arrakis-my-superdrop", "announcements-november-23-2026", "magic-rules-blog-mana-abilities"])
        self.assertEqual(items[0]["title"], "Secret Lair: My Arrakis, My Superdrop")   # the second, "Read more" link to the same article is ignored
        self.assertTrue(items[1]["title"].startswith("MTG Arena Announcements") and "&ndash;" not in items[1]["title"])
        self.assertEqual(items[0]["cat"], "Announcements")

    def test_article_date_picture_and_launch(self):
        date, img, launch = F.parse_article(ARTICLE, True)
        self.assertEqual(date[:19], "2026-11-18T16:00:00")   # 09:00 at UTC-7, in UTC
        self.assertEqual(img, "https://images.ctfassets.net/a/b.webp?x=1&y=2")
        self.assertEqual(launch, "2026-11-30")
        self.assertEqual(F.parse_article(ARTICLE, False)[2], "")   # only Secret Lair articles are read for a launch date

    def test_article_date_falls_back_to_the_time_tag(self):
        self.assertEqual(F.parse_article("<time>Nov 18, 2026</time>")[0][:10], "2026-11-18")
        self.assertEqual(F.parse_article("nothing here"), ("", "", ""))

    def test_launch_wordings(self):
        L = lambda text, pub="2026-10-27T00:00:00+00:00": F.parse_launch(text, pub)
        self.assertEqual(L("Prepare for the launch of Set Phasers to Superdrop on November 9! Here's a checklist"), "2026-11-09")
        self.assertEqual(L("The Superdrop launches Dec. 3"), "")   # an abbreviated month isn't read; better no date than a wrong one
        self.assertEqual(L("It launches on January 5", "2026-12-20T00:00:00+00:00"), "2027-01-05")   # no year: next year when the month has passed
        self.assertEqual(L("It launches on November 31, 2026"), "")   # not a real date
        self.assertEqual(L("<script>launches on May 5, 2026</script> nothing else"), "")
        self.assertEqual(L("Sale is over. Something else was in May 5, 2026."), "")
        self.assertEqual(L("Since the launch of Secret Lair in May 2019, we have made a lot of drops", "2026-11-18T00:00:00+00:00"), "")   # a year is not a day
        self.assertEqual(L("It launches on March 3, 2019", "2026-11-18T00:00:00+00:00"), "")   # far from the article's own date: not the on-sale date
        self.assertEqual(L("It launches on December 7", "2026-11-18T00:00:00+00:00"), "2026-12-07")
        self.assertEqual(L("This trio of drops arrives in the Secret Lair storefront on December 16, 2026, with the film.", "2026-12-14T17:00:00+00:00"), "2026-12-16")   # the Doomsdrop wording
        self.assertEqual(L("The Superdrop goes on sale in the Secret Lair store December 9", "2026-12-01T00:00:00+00:00"), "2026-12-09")
        # "arrives" and "goes on sale" only count next to Secret Lair or its storefront: other products and other places don't set the drop's date
        self.assertEqual(L("The Foil Edition arrives January 20. The drop itself launches December 16.", "2026-12-14T00:00:00+00:00"), "2026-12-16")
        self.assertEqual(L("Cards arrive in stores on January 20, 2027.", "2026-12-14T00:00:00+00:00"), "")
        self.assertEqual(L("The set arrives on Magic Online December 18", "2026-12-14T00:00:00+00:00"), "")

    def test_enrich_reuses_known_dates_and_respects_the_budget(self):
        known = {"secret-lair-a": {"date": "2026-11-01T00:00:00+00:00", "img": "pic", "launch": "2026-11-09"}}
        items = [item("secret-lair-a"), item("b"), item("c")]
        calls = []
        real_get, F.get = F.get, (lambda url: calls.append(url) or ARTICLE.encode())
        try:
            F.enrich(items, known, [1])
        finally:
            F.get = real_get
        self.assertEqual(items[0]["date"], "2026-11-01T00:00:00+00:00")
        self.assertEqual((items[0]["img"], items[0]["launch"]), ("pic", "2026-11-09"))
        self.assertEqual(calls, ["b"])   # one read allowed: "b" got it, "c" waits for the next run
        self.assertTrue(items[1]["date"].startswith("2026-11-18") and items[2]["date"] == "")

    def test_secret_lair_articles_are_read_for_a_launch_date_once(self):
        calls = []
        real_get, F.get = F.get, (lambda url: calls.append(url) or ARTICLE.encode())
        try:
            # an archive article already dated but never read for a launch date is read again; one that was read (even with none) is not
            known = {"secret-lair-a": {"date": "2026-11-01T00:00:00+00:00"}, "secret-lair-b": {"date": "2026-11-02T00:00:00+00:00", "launch": ""}}
            items = [item("secret-lair-a"), item("secret-lair-b")]
            F.enrich(items, known, [5])
            self.assertEqual(calls, ["secret-lair-a"])
            self.assertEqual((items[0]["launch"], items[1]["launch"]), ("2026-11-30", ""))
            # a news-page article only counts as Secret Lair when its title or link says so
            other = [item("zzz")]
            F.enrich(other, {}, [5])
            self.assertNotIn("launch", other[0])
        finally:
            F.get = real_get

    def test_the_archive_search_keeps_only_secret_lair_articles(self):
        real_get = F.get
        def fake(url):
            if "/archive" in url:
                if "page=2" in url:
                    raise OSError("page 2 is a bonus")
                return HUB.encode()   # the hub snippet has one Secret Lair article and two others
            return ARTICLE.encode()
        F.get = fake
        try:
            out = F.wizards_secret_lair({}, [10])
        finally:
            F.get = real_get
        self.assertEqual([i["link"].rsplit("/", 1)[1] for i in out], ["secret-lair-my-arrakis-my-superdrop"])
        self.assertEqual(out[0]["launch"], "2026-11-30")

    def test_newest_first_puts_undated_last(self):
        out = F.newest_first([item("x"), item("old", "2026-01-01"), item("new", "2026-11-01"), item("y")])
        self.assertEqual([i["link"] for i in out], ["new", "old", "x", "y"])


class Staleness(unittest.TestCase):
    def good(self, n=1):
        return lambda: [item("l%d" % i, iso(NOW)) for i in range(n)]

    def failing(self):
        def f():
            raise OSError("down")
        return f

    def test_a_working_source_is_recorded(self):
        r = F.run_source(self.good(2), {}, NOW)
        self.assertEqual((r["ok"], len(r["items"]), r["error"], r["at"]), (True, 2, "", iso(NOW)))

    def test_a_failed_source_keeps_fresh_headlines_but_says_so(self):
        prev = {"items": [item("old", iso(NOW - timedelta(days=9)))], "at": iso(NOW - timedelta(days=1))}
        r = F.run_source(self.failing(), prev, NOW)
        self.assertEqual((r["ok"], [i["link"] for i in r["items"]], r["at"]), (False, ["old"], prev["at"]))
        self.assertIn("OSError", r["error"])

    def test_a_failed_source_drops_headlines_older_than_the_limit(self):
        prev = {"items": [item("old")], "at": iso(NOW - timedelta(days=F.STALE_DAYS + 1))}
        r = F.run_source(self.failing(), prev, NOW)
        self.assertEqual((r["ok"], r["items"]), (False, []))
        self.assertIn("last worked 2026-11-26", r["error"])

    def test_an_old_file_without_at_uses_its_newest_headline(self):   # news.json from before "at" existed: Reddit's were from mid-November
        prev = {"items": [item("a", "2026-11-16T22:45:00+00:00"), item("b", "2026-11-17T11:30:00+00:00")]}
        r = F.run_source(self.failing(), prev, NOW)
        self.assertEqual(r["items"], [])
        self.assertIn("last worked 2026-11-17", r["error"])

    def test_an_empty_answer_counts_as_failure(self):
        r = F.run_source(lambda: [], {"items": [item("a")], "at": iso(NOW)}, NOW)
        self.assertEqual((r["ok"], len(r["items"]), r["error"]), (False, 1, "no items found"))


class SecretLairList(unittest.TestCase):
    def test_merge_dedupes_fills_in_and_expires(self):
        prev = {"items": [item("keep", iso(NOW - timedelta(days=100)), launch="2026-08-10"), item("ancient", iso(NOW - timedelta(days=F.SL_KEEP_DAYS + 5))), item("dup", iso(NOW - timedelta(days=3)))]}
        archive = {"items": [item("dup", iso(NOW - timedelta(days=3)), img="pic"), item("new", iso(NOW))]}
        others = [item("edh", iso(NOW - timedelta(days=1)), source="EDHREC")]
        out = F.secret_lair(archive, others, prev, NOW)
        self.assertEqual([i["link"] for i in out], ["new", "edh", "dup", "keep"])
        self.assertEqual(next(i for i in out if i["link"] == "dup")["img"], "pic")
        self.assertEqual(next(i for i in out if i["link"] == "keep")["launch"], "2026-08-10")   # fields an earlier run found survive a later copy without them

    def test_an_item_that_never_gets_a_date_still_expires(self):
        first = F.secret_lair({"items": [item("nodate")]}, [], {}, NOW)
        self.assertEqual(len(first), 1)
        self.assertEqual(first[0]["seen"], NOW.isoformat())
        later = NOW + timedelta(days=F.SL_KEEP_DAYS + 1)
        self.assertEqual(F.secret_lair({"items": []}, [], {"items": first}, later), [])

    def test_merge_caps_the_list(self):
        archive = {"items": [item("n%d" % i, iso(NOW - timedelta(hours=i))) for i in range(F.SL_KEEP + 10)]}
        self.assertEqual(len(F.secret_lair(archive, [], {}, NOW)), F.SL_KEEP)

    def test_secret_lair_matcher(self):
        for t in ("Secret Lair: My Arrakis", "Reality Fracture Secret Lair Bundle", "SecretLair drop", "A Perfectly Normal Superdrop"):
            self.assertTrue(F.SL_RE.search(t), t)
        self.assertFalse(F.SL_RE.search("Star Trek Commander Decklists"))


STORE_PAGE = """<html><head><title>Secret Lair | Magic: The Gathering | Official Online Store</title></head><body><script>
$scope.upcoming_event_slides = [];
$scope.upcoming_events_subscribed = [];
function f() { $scope.upcoming_event_slides = [{"visible":true,"event_name":"Doomsdrop","title":"Doomsdrop","subtitle":"Coming Soon","anchor_link":"doomsdrop","description":"Say \\"hi\\" [now]","target":{"home":{"enabled":true}}},{"visible":false,"title":"Hidden","anchor_link":"hidden"},{"visible":true,"title":"Set Phasers to Superdrop","subtitle":"Coming Soon","anchor_link":"set_phasers",}]; }
if ($scope.upcoming_event_slides.length > 0 && $scope.upcoming_events_subscribed && x[0]) {}
</script></body></html>"""


class StoreTeasers(unittest.TestCase):
    def test_reads_the_visible_teasers_and_skips_the_empty_initialiser_and_code_that_mentions_the_name(self):
        out = F.parse_store(STORE_PAGE, [], NOW)
        self.assertEqual([(i["title"], i["status"], i["link"]) for i in out],
                         [("Doomsdrop", "Coming Soon", "https://secretlair.wizards.com/us#doomsdrop"),
                          ("Set Phasers to Superdrop", "Coming Soon", "https://secretlair.wizards.com/us#set_phasers")])   # trailing comma tolerated; quotes and brackets inside a string don't end the array
        self.assertEqual(out[0]["seen"], iso(NOW))

    def test_each_teaser_has_its_own_link_even_without_an_anchor(self):
        page = '<title>Secret Lair</title><script>$scope.upcoming_event_slides = [{"title":"Alpha Drop"},{"title":"Beta Drop"}];</script>'
        out = F.parse_store(page, [{"link": "https://secretlair.wizards.com/us#alpha-drop", "seen": "2026-12-01T00:00:00+00:00"}], NOW)
        self.assertEqual([(i["link"], i["seen"]) for i in out], [("https://secretlair.wizards.com/us#alpha-drop", "2026-12-01T00:00:00+00:00"), ("https://secretlair.wizards.com/us#beta-drop", iso(NOW))])

    def test_a_teaser_list_changed_after_it_is_set_is_not_trusted(self):
        page = '<title>Secret Lair</title><script>$scope.upcoming_event_slides = [{"title":"Alpha Drop"}].filter(function (s) { return false; });</script>'
        with self.assertRaises(ValueError):
            F.parse_store(page, [], NOW)

    def test_first_seen_survives_later_runs(self):
        prev = [{"link": "https://secretlair.wizards.com/us#doomsdrop", "seen": "2026-12-11T00:00:00+00:00"}]
        out = F.parse_store(STORE_PAGE, prev, NOW)
        self.assertEqual((out[0]["seen"], out[1]["seen"]), ("2026-12-11T00:00:00+00:00", iso(NOW)))

    def test_no_teasers_is_an_answer_but_a_broken_page_is_an_error(self):
        empty = "<title>Secret Lair | x</title><script>$scope.upcoming_event_slides = [];</script>"
        self.assertEqual(F.parse_store(empty, [], NOW), [])
        full = "<title>Secret Lair | x</title>" + "<div>store</div>" * 10000   # a full page with no teaser block at all: nothing is teased
        self.assertGreater(len(full), F.MIN_STORE_PAGE)
        self.assertEqual(F.parse_store(full, [], NOW), [])
        for bad in ("<title>Queue-it</title>" + STORE_PAGE, "<title>Secret Lair</title> no data here",
                    "<title>Secret Lair</title><script>$scope.upcoming_event_slides = [{\"title\": oops}];</script>",
                    "<title>Secret Lair</title><script>$scope.upcoming_event_slides = [{\"title\": \"never closes\"</script>"):
            with self.assertRaises(ValueError, msg=bad[:60]):
                F.parse_store(bad, [], NOW)

    def test_a_failed_store_read_keeps_the_last_teasers_for_a_while_and_an_empty_one_clears_them(self):
        prev = {"items": [{"title": "Doomsdrop", "link": "l", "date": ""}], "at": iso(NOW - timedelta(days=1))}
        boom = lambda: (_ for _ in ()).throw(ValueError("queue"))
        r = F.run_source(boom, prev, NOW, empty_ok=True)
        self.assertEqual((r["ok"], len(r["items"])), (False, 1))
        r = F.run_source(lambda: [], prev, NOW, empty_ok=True)
        self.assertEqual((r["ok"], r["items"], r["error"]), (True, [], ""))   # no teasers is a real answer
        r = F.run_source(lambda: [], prev, NOW)
        self.assertFalse(r["ok"])   # for the other sources an empty answer still counts as a failure


class DropDates(unittest.TestCase):
    def test_a_drops_date_is_the_most_common_card_date_and_only_differences_are_kept(self):
        drops = [
            {"d": "2026-12-16", "main": [[1, 0, "sld", "2729"], [1, 0, "sld", "2730"], [1, 0, "sld", "2731"]]},   # mtg.wtf is late
            {"d": "2026-11-13", "main": [[1, 0, "sld", "2902"]]},                                                  # agrees
            {"d": "2026-01-01", "main": [[1, 0, "xyz", "5"]]},                                                     # not a Secret Lair card
            {"d": "2026-02-02", "main": [[1, 0, "sld", "9999"]]},                                                  # Scryfall doesn't have it yet
        ]
        by_num = {"2729": "2026-11-09", "2730": "2026-11-09", "2731": "2026-11-10", "2902": "2026-11-13"}
        self.assertEqual(S.mode_dates(drops, by_num), {"2729": "2026-11-09"})
        # a partial card list (the incremental run only sees recent cards) must not decide a drop's date
        self.assertEqual(S.mode_dates(drops, {"2729": "2026-11-09", "2730": "2026-11-09"}, True), {})
        self.assertEqual(S.mode_dates(drops, by_num, True), {"2729": "2026-11-09"})

    def test_a_number_with_an_a_matches_scryfalls_plain_number(self):
        self.assertEqual(S.scry_num("2744a", {"2744": "x"}), "2744")
        self.assertEqual(S.scry_num("2744", {"2744": "x"}), "2744")
        self.assertEqual(S.scry_num("2744a", {"2744a": "x", "2744": "y"}), "2744a")   # an exact match wins
        self.assertIsNone(S.scry_num("2744a", {"9": "x"}))
        self.assertIsNone(S.scry_num("123★", {"123": "x"}))   # only the plain "a" is a known difference
        drops = [{"d": "2026-12-16", "main": [[1, 0, "sld", "2744a"], [1, 0, "sld", "2745a"]]}]
        self.assertEqual(S.mode_dates(drops, {"2744": "2026-11-09", "2745": "2026-11-09"}), {"2744a": "2026-11-09"})

    def test_slim_card(self):
        c = {"name": "Treasure", "collector_number": "2931", "released_at": "2026-11-30", "prices": {"usd": None, "usd_foil": "1.5"}}
        self.assertEqual(S.slim(c), ["Treasure", "2931", "2026-11-30", 0, 1.5])


if __name__ == "__main__":
    unittest.main(verbosity=1)
