# Ask the judge: the helper

This small program runs on Cloudflare (free plan) and sits between the phone remotes and Claude.
A seated player types a rules question on their phone; the phone sends it here; this helper checks
the player is really in that game, counts the question against the limits, has Claude answer it
from this repo's own card text and Comprehensive Rules, and sends the answer back.

The Claude key lives only here, as a Cloudflare secret. It is never in the website.

## What it checks, in order

1. The request comes from the Magic site (`ALLOWED_ORIGINS`).
2. The phone is signed in to Firebase (anonymous sign-in, project `mtgsme-play`). The sign-in
   token is checked against Google's public keys.
3. That sign-in holds a seat in the room it names (read from the game database with the phone's
   own token, so the database's own rules decide).
4. The limits, all counted together so two quick taps can't slip past them:
   - `PER_PLAYER_PER_GAME` questions for each player in each game (default 5),
   - `PER_PLAYER_PER_DAY` questions for each phone each day (default 15),
   - `PER_DAY_TOTAL` questions for everyone each day (default 60).
   A day runs midnight to midnight in `TIME_ZONE`.
5. Claude answers, looking up cards, rules and known combos with four tools (`lookup_card`,
   `get_rule`, `search_rules`, `find_combos`) that read the files in `docs/data/judge/` on the
   live site. The combo files (`k/`) hold each card's 40 most played combos from Commander
   Spellbook's list, with deck counts rounded down to a power of ten so the files change little
   from day to day. `tools/build_judge.py` writes them all, after the card and combo builds.

Answers follow the layout of the table's earlier rules chats: **Ruling**, **Cards** (exact Oracle
text), **Step by step** with rule numbers, **Combos/loops**, **Gotchas** and **Confidence**, kept
to a phone screen. The phone (`docs/judge.js`) draws the bold, lists and small tables from the
answer's text without ever treating it as HTML.

Besides the rules, Claude reads two more things before it answers:

- **The table's earlier rulings** (`src/rulings.js`): conclusions the group worked out before,
  each checked against the rules and the cards' official rulings. The tests check that every card
  and rule number in them exists. To add one, copy the shape of the others; mark it Unsettled
  when no official source decides it. Keep it to rules, with nothing about people.
- **The current game** (`src/game.js`): the players, their commanders (when the table has marked
  the art as their commander), life, counters, commander damage and whose turn it is, read from
  the room, with the asking player marked. If the game can't be read, the question goes on
  without it.

If something fails before Claude is asked, the question isn't counted. If Claude was asked but
the answer failed, only the player's game count is given back (the daily counts stay), so a fault
can't run up the bill. A question Claude declines still counts.

The real backstop on cost is the monthly spend limit you set in the Claude Console (step 1).

## Setting it up (one step at a time)

1. **Claude API account.** At https://platform.claude.com make an account (separate from
   claude.ai), add a little prepaid credit, set a monthly spend limit (under Limits in the Console settings),
   and create an API key. Keep the key private.
2. **Cloudflare account.** At https://dash.cloudflare.com make a free account. Open
   Workers & Pages once so Cloudflare gives the account its workers.dev address.
   Then create an API token from the "Edit Cloudflare Workers" template, and copy the
   Account ID from the Workers & Pages overview.
3. **GitHub secrets.** In this repository: Settings > Secrets and variables > Actions >
   New repository secret, three times:
   `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, `ANTHROPIC_API_KEY`.
4. **Deploy.** Actions tab > "Deploy the judge helper" > Run workflow. The log ends with the
   helper's address, like `https://mtgsme-judge.<name>.workers.dev`.
5. **Turn on the box.** Put that address in `JUDGE_URL` at the top of `docs/judge.js`.
   Until then the box stays hidden.

## Changing things

Edit `[vars]` in `wrangler.toml` (model, effort, limits, time zone) and merge to main; the
deploy workflow runs again on its own. `CLAUDE_MODEL` takes a Claude model id. Claude Opus 5.6
(the default) needs the Claude account's 30-day data retention, which is the standard setting.
For a model newer than this code knows, set `CLAUDE_FALLBACKS = "on"` so questions Claude
declines are retried on a fallback model (the logs say `no_fallbacks` when it's off).

## Known limits

- Anyone who knows the site can make their own room and ask from it, because rooms and seats use anonymous sign-in. The most they can use is the table's daily total (`PER_DAY_TOTAL` in wrangler.toml), and the monthly spending limit in the Claude Console caps the bill. If this ever happens, lower the daily total or switch the helper off by emptying `DATA_URL`.
- The game details are what the table app shows. The judge doesn't see the battlefield, so a question about cards in play still needs to name them.
- Card lookups match names closely but not loosely: a very short or very garbled name may come back as "not found", and the judge then asks for more of the name.

## Testing

```
cd worker
npm ci
node test/unit.js                 # lookups, sign-in check, the Claude loop (no network)
node test/run.js                  # the real helper under wrangler dev, with stand-ins for
                                  # Google's keys, Firebase, the card files and Claude
NODE_PATH="$(npm root -g)" node test/phone.cjs   # the phone box in a browser (needs Playwright)
```

Nothing in the tests reaches Claude or Firebase, and nothing is charged.

## Later

- **Spoken answers (DCC voice project):** a second endpoint could turn an answer into speech with
  ElevenLabs, its key kept here as another secret, the same way.
- **Live tracking at the table:** a phone or tablet listening, with speech turned into game events
  (life changes, spells cast) that go into the room. The table should always see when it's
  listening.
