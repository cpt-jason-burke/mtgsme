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
  k/<prefix>.json  known Commander combos (from docs/data/combos.json, Commander
                   Spellbook's list), keyed by each card's normalized name like
                   c/: the card's most played combos, best first. Split the
                   same way, with the split prefixes in index.json's "ksplit".

Card text comes from cards_with_rulings/*.txt (built by build_cards.py),
rules from docs/data/cr.json (built by build_site.py) and combos from
docs/data/combos.json (built by build_combos.py), so run this after all three.
Without a readable combos.json the k/ files are left out, and the judge says
it can't check combos.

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


def write_files(entries, keys, length, cdir, splits, pack=lambda d: d):
    """Write entries[k] for keys into cdir/<prefix>.json, splitting big files."""
    groups = {}
    for k in keys:
        groups.setdefault(prefix(k, length), []).append(k)
    count = 0
    for p, ks in groups.items():
        data = pack({k: entries[k] for k in ks})
        size = len(json.dumps(data, ensure_ascii=False).encode())
        if size > LIMIT and length < MAXLEN:
            dump(os.path.join(cdir, p + ".json"), {"_split": True})
            splits.append(p)
            count += 1 + write_files(entries, ks, length + 1, cdir, splits, pack)
        else:
            dump(os.path.join(cdir, p + ".json"), data)
            count += 1
    return count


def write_cards(keys, length, cdir):
    return write_files(entries, keys, length, cdir, split_prefixes)


# ---- combos (Commander Spellbook, via docs/data/combos.json) ----
COMBOS_PER_CARD = 40   # a card's most played combos; the count says how many there are in all
combo_entries, combo_splits, combo_date = {}, [], ""
try:
    with open(os.path.join(root, "docs", "data", "combos.json"), encoding="utf-8") as f:
        cb = json.load(f)
    names, feats, temps, rows = cb["cards"], cb["features"], cb["templates"], cb["combos"]
    if len(rows) < 10000:
        raise ValueError(f"only {len(rows)} combos")
    combo_date = str(cb.get("updated", ""))
except Exception as e:   # the rest of the judge data doesn't need it
    print("build_judge: no combos written:", e)
    rows = []

def played(p):
    """Popularity rounded down to a power of ten (0, 1, 10, 100 ... decks).
    The exact counts move every day; rounded, most files stay the same from
    one day to the next, which keeps the repository from growing fast."""
    p = int(p or 0)
    return 0 if p < 1 else 10 ** (len(str(p)) - 1)


def most_played(c):
    # Which combos a card keeps: the exact deck counts decide, before any rounding.
    return (-int(c[2] or 0), len(c[0].split("--")[0].split("-")), c[0])

def combo_row(c):
    x = c[4] if len(c) > 4 and isinstance(c[4], dict) else {}
    ids = c[0].split("--")
    tq = x.get("tq", {})
    row = {"id": c[0], "c": [names.get(i, "?") for i in ids[0].split("-")],
           "r": [feats[str(f)] for f in c[1] if str(f) in feats], "p": played(c[2]), "b": c[3]}
    needs = [(f"{tq[t]}x " if tq.get(t, 1) > 1 else "") + temps.get(t, "another piece") for t in ids[1:]]
    if needs: row["n"] = needs
    if x.get("c"): row["k"] = [names.get(str(i), "?") for i in x["c"]]
    if x.get("q"): row["q"] = {names.get(str(i), "?"): q for i, q in x["q"].items()}
    return row

def card_name(b):
    """A card block's full name: its Faces line for a double-faced or split card, else its heading."""
    m = re.search(r"^Faces: (.+) \(\w+\)$", b, re.M)
    return m.group(1) if m else b.split("\n", 1)[0][3:].strip()


def build_combo_entries():
    by_card = {}
    for c in sorted(rows, key=most_played):
        for cid in dict.fromkeys(c[0].split("--")[0].split("-")):
            by_card.setdefault(cid, []).append(c)

    for cid, cs in by_card.items():
        name = names.get(cid)
        if not name:
            continue
        # Keep the 40 most played by the exact counts, but write them in rounded order, so
        # neighbours whose counts drift past each other don't rewrite the file every day.
        kept = sorted(cs[:COMBOS_PER_CARD], key=lambda c: (-played(c[2]), "--" in c[0], len(c[0].split("--")[0].split("-")), c[0]))
        entry = [name, len(cs), [combo_row(c) for c in kept]]
        # The full name, then each face of a double-faced or split card (as card lookup keys them).
        keys = [norm(name)] + ([norm(f) for f in name.split(" // ")] if " // " in name else [])
        for k in keys:
            if not k:
                continue
            # A face never hides a card that has that exact name (the same rule as card lookup).
            if k != keys[0] and (k in combo_entries or (k in entries and card_name(entries[k]) != name)):
                continue
            combo_entries[k] = entry


try:
    build_combo_entries()
except Exception as e:   # a bad row in the combo list costs only the combo files
    print("build_judge: no combos written:", repr(e))
    combo_entries.clear()


def pack_combos(group):
    """One table of strings per file, so names and results aren't repeated."""
    table, at = [], {}
    def ix(v):
        if v not in at:
            at[v] = len(table); table.append(v)
        return at[v]
    out = {}
    for k, (name, total, rs) in group.items():
        packed = []
        for r in rs:
            q = dict(r)
            q["c"] = [ix(v) for v in r["c"]]
            q["r"] = [ix(v) for v in r["r"]]
            if "n" in r: q["n"] = [ix(v) for v in r["n"]]
            if "k" in r: q["k"] = [ix(v) for v in r["k"]]
            if "q" in r: q["q"] = {str(ix(n)): v for n, v in r["q"].items()}
            packed.append(q)
        out[k] = [name, total, packed]
    out["_s"] = table
    return out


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
    ncombo = 0
    if combo_entries:
        ncombo = write_files(combo_entries, sorted(combo_entries), 2, os.path.join(tmp, "k"), combo_splits, pack_combos)
        index["ksplit"] = sorted(combo_splits)
        index["combos"] = combo_date or "unknown date"   # never empty: the worker reads empty as no combo data
    elif os.path.isdir(os.path.join(out, "k")):
        # No usable combo list this time: keep the last one, so lookups never hit missing files.
        try:
            with open(os.path.join(out, "index.json"), encoding="utf-8") as f:
                prev = json.load(f)
            if prev.get("combos") and isinstance(prev.get("ksplit"), list):
                shutil.copytree(os.path.join(out, "k"), os.path.join(tmp, "k"))
                index["ksplit"], index["combos"] = prev["ksplit"], prev["combos"]
                print("build_judge: kept the previous combo files")
        except (OSError, ValueError) as e:
            print("build_judge: couldn't keep the previous combo files:", e)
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
      f"{len(sections)} rule sections, {len(headings)} headings, "
      f"combos for {len(combo_entries)} names in {ncombo} files")
