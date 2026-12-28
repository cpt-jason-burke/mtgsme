"""Build the small lookup files that the "Ask the judge" helper (worker/) reads.

The helper runs on a Cloudflare Worker with very little CPU time per request,
so it can't read the big card or rules files. This script splits them into
small JSON files under docs/data/judge/, which GitHub Pages serves:

  c/<prefix>.json  cards, keyed by normalized name (see norm()). A file whose
                   cards would be too big holds {"_split": true} instead, and
                   its cards move to files with one more letter in the prefix.
  r/<section>.json every rule in one section of the Comprehensive Rules,
                   e.g. r/702.json holds 702.1 to 702.190 and their subrules.
  index.json       rule headings, keyword-to-rule map, glossary terms, and the
                   rules' effective date (for search_rules).
  g.json           glossary definitions.

Card text comes from cards_with_rulings/*.txt (built by build_cards.py) and
rules from docs/data/cr.json (built by build_site.py), so run this after both.

Usage: python3 tools/build_judge.py [repo_root]
worker/src/data.js has the same norm() and prefix rules; keep them in step.
"""
import glob, json, os, re, shutil, sys, unicodedata

root = sys.argv[1] if len(sys.argv) > 1 else "."
out = os.path.join(root, "docs", "data", "judge")
LIMIT = 100_000   # bytes per card file before it splits (small files keep each lookup cheap)
MAXLEN = 12       # longest prefix; a file at this length never splits (keep in step with worker/src/data.js)


def norm(s):
    """Lowercase, fold accents and ligatures, keep only a-z and 0-9."""
    s = s.lower().replace("æ", "ae").replace("œ", "oe")
    s = unicodedata.normalize("NFKD", s)
    s = "".join(c for c in s if not unicodedata.category(c).startswith("M"))
    return re.sub(r"[^a-z0-9]", "", s)


def prefix(n, length):
    return (n + "_" * length)[:length]


def dump(path, obj, sort=True):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8") as f:
        json.dump(obj, f, ensure_ascii=False, separators=(",", ":"), sort_keys=sort)


# ---- cards ----
blocks = {}
files = sorted(glob.glob(os.path.join(root, "cards_with_rulings", "cards_*.txt")))
if not files:
    sys.exit("build_judge: no cards_with_rulings/cards_*.txt files found")
for fn in files:
    with open(fn, encoding="utf-8") as f:
        text = f.read()
    for b in re.split(r"\n\n(?=## )", text):
        b = b.strip()
        if not b.startswith("## "):
            continue
        name = b.split("\n", 1)[0][3:].strip()
        blocks[name] = b
if len(blocks) < 20000:
    sys.exit(f"build_judge: only {len(blocks)} cards found, refusing to write")

entries = {}   # normalized name -> block
for name, b in blocks.items():
    entries[norm(name)] = b
for name, b in blocks.items():
    m = re.search(r"^Faces: (.+) \(\w+\)$", b, re.M)
    if not m:
        continue
    for face in m.group(1).split(" // "):
        k = norm(face)
        # A face never hides a card that has that exact name.
        if k and k not in entries:
            entries[k] = b
entries.pop("", None)


split_prefixes = []   # prefixes whose file only says "_split", listed in index.json


def write_cards(keys, length, cdir):
    groups = {}
    for k in keys:
        groups.setdefault(prefix(k, length), []).append(k)
    count = 0
    for p, ks in groups.items():
        data = {k: entries[k] for k in ks}
        size = len(json.dumps(data, ensure_ascii=False).encode())
        if size > LIMIT and length < MAXLEN:
            dump(os.path.join(cdir, p + ".json"), {"_split": True})
            split_prefixes.append(p)
            count += 1 + write_cards(ks, length + 1, cdir)
        else:
            dump(os.path.join(cdir, p + ".json"), data)
            count += 1
    return count


# ---- rules ----
with open(os.path.join(root, "docs", "data", "cr.json"), encoding="utf-8") as f:
    cr = json.load(f)
rules, order = cr["rules"], cr["order"]
if len(rules) < 2000:
    sys.exit(f"build_judge: only {len(rules)} rules found, refusing to write")
sections = {}
for num in order:
    sec = num.split(".")[0]
    if not re.fullmatch(r"\d{3}", sec):
        continue
    sections.setdefault(sec, {})[num] = rules[num]["t"]

# Headings: section titles ("702" -> "Keyword Abilities") and short rules
# without a letter that name a thing ("702.19" -> "Trample").
headings = {}
for num in order:
    t = rules[num]["t"]
    if re.fullmatch(r"\d{3}(\.\d+)?", num) and len(t) <= 60 and not t.endswith("."):
        headings[num] = t

index = {
    "effective": cr.get("effective", ""),
    "headings": headings,   # in rule order
    "kw": {k: v for k, v in cr.get("kw", {}).items() if len(k) <= 60},
    "glossary": sorted(cr.get("glossary", {})),
}

# Write to a fresh folder, then swap it in, so a failed run leaves the old files
# (and no half-written folder behind for the workflow to commit).
tmp, old = out + ".tmp", out + ".old"
shutil.rmtree(tmp, ignore_errors=True)
if os.path.exists(old) and not os.path.exists(out):
    os.rename(old, out)   # an earlier run stopped half way: put its saved copy back first
shutil.rmtree(old, ignore_errors=True)
try:
    ncards = write_cards(sorted(entries), 2, os.path.join(tmp, "c"))
    # The Worker reads this list to fetch a card's own file straight away,
    # instead of one file for each prefix length.
    index["split"] = sorted(split_prefixes)
    for sec, d in sections.items():
        dump(os.path.join(tmp, "r", sec + ".json"), d, sort=False)   # keep rule order
    dump(os.path.join(tmp, "index.json"), index, sort=False)
    dump(os.path.join(tmp, "g.json"), cr.get("glossary", {}))
except BaseException:
    shutil.rmtree(tmp, ignore_errors=True)
    raise
try:
    if os.path.exists(out):
        os.rename(out, old)
    os.rename(tmp, out)
except BaseException:
    if os.path.exists(old) and not os.path.exists(out):
        os.rename(old, out)   # put the previous files back
    shutil.rmtree(tmp, ignore_errors=True)
    raise
finally:
    if os.path.exists(out):
        shutil.rmtree(old, ignore_errors=True)
print(f"build_judge: {len(blocks)} cards ({len(entries)} names) in {ncards} files, "
      f"{len(sections)} rule sections, {len(headings)} headings")
