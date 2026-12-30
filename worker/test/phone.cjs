// Browser check of the phone's "Ask the judge" box (docs/judge.js), with the judge helper and
// Firebase faked in the page. Run: NODE_PATH="$(npm root -g)" node worker/test/phone.cjs
// (needs Playwright; CHROMIUM_PATH can name a Chromium to use).
"use strict";
const path = require("path"), http = require("http"), fs = require("fs");
const { chromium } = require("playwright");
const DOCS = path.join(__dirname, "..", "..", "docs");
const JUDGE = "https://judge.test";

// A bare page with the suggestion box and judge.js, like remote.html once a seat is picked.
const PAGE = `<!doctype html><html><head><meta charset="utf-8"><style>:root{--line:#333;--line2:#444;--ember:#e60;--ember-hi:#f80;--bad:#f44;--mute:#999}</style></head>
<body><div id="app"></div><section id="ideabox" hidden><h2>Suggestions</h2></section>
<script src="judge.js"></script></body></html>`;

const server = http.createServer((req, res) => {
  const u = req.url.split("?")[0];
  if (u === "/test.html") { res.writeHead(200, { "content-type": "text/html" }); return res.end(PAGE); }
  const f = path.join(DOCS, u);
  if (!f.startsWith(DOCS) || !fs.existsSync(f)) { res.writeHead(404); return res.end(); }
  res.writeHead(200, { "content-type": "text/javascript" });
  fs.createReadStream(f).pipe(res);
});

let pass = 0, fail = 0;
async function t(name, fn) { try { await fn(); pass++; } catch (e) { fail++; console.log("FAIL " + name + ": " + String(e.message).split("\n")[0]); } }
const eq = (a, b, what) => { if (a !== b) throw new Error((what || "value") + ": expected " + JSON.stringify(b) + ", got " + JSON.stringify(a)); };
async function until(fn, what, ms) {
  const end = Date.now() + (ms || 5000); let last;
  while (Date.now() < end) { try { last = await fn(); if (last) return last; } catch (e) { last = e.message; } await new Promise((r) => setTimeout(r, 50)); }
  throw new Error("timed out waiting for " + what + (last ? " (last: " + last + ")" : ""));
}

(async () => {
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const base = "http://127.0.0.1:" + server.address().port + "/test.html";
  const browser = await chromium.launch(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH, args: ["--no-sandbox", "--disable-setuid-sandbox", "--no-zygote", "--use-gl=angle", "--use-angle=swiftshader", "--in-process-gpu"] } : {});
  const errors = [];

  // judge: a function(path, body, headers) => {status, json} or "hang" or "drop"
  async function phone({ url = JUDGE, configured = true, room = "ABCDEF", judge, signedIn = true, recheckMs } = {}) {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const calls = [];
    await ctx.addInitScript(({ url, configured, room, signedIn, recheckMs }) => {
      window.MTGSME_JUDGE = { url, recheckMs };
      if (room) localStorage.setItem("phone-remote-v1", JSON.stringify({ code: room }));
      const user = signedIn ? { getIdToken: async () => "tok-123" } : null;
      window.MTGRemote = { available: () => configured, connect: async () => ({ F: { getAuth: () => ({ currentUser: user }) } }) };
    }, { url, configured, room, signedIn, recheckMs });
    await ctx.route(JUDGE + "/**", async (r) => {
      const req = r.request(), p = new URL(req.url()).pathname;
      const body = req.postDataJSON ? (() => { try { return req.postDataJSON(); } catch (e) { return null; } })() : null;
      calls.push({ path: p, body, auth: req.headers().authorization });
      const out = judge ? await judge(p, body) : { status: 200, json: p === "/left" ? { left: 5, full: null } : { answer: "Yes.", left: 4 } };
      if (out === "drop") return r.abort();
      if (out === "hang") return;   // never answers
      return r.fulfill({ status: out.status, contentType: "application/json", body: JSON.stringify(out.json) });
    });
    const page = await ctx.newPage();
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(base);
    page.calls = calls; page.ctx = ctx;
    return page;
  }
  const seat = (p) => p.evaluate(() => { document.getElementById("ideabox").hidden = false; });
  const vis = (p, sel) => p.$eval(sel, (e) => !e.hidden).catch(() => null);
  const txt = (p, sel) => p.$eval(sel, (e) => e.textContent);

  await t("no box when the judge has no address", async () => {
    const p = await phone({ url: "" }); await seat(p);
    eq(await p.$("#judgebox"), null, "box"); await p.ctx.close();
  });
  await t("no box for a plain http address on the real site", async () => {
    const p = await phone({ url: "http://judge.example.com" }); await seat(p);
    eq(await p.$("#judgebox"), null, "box"); await p.ctx.close();
  });
  await t("no box when Firebase isn't set up", async () => {
    const p = await phone({ configured: false }); await seat(p);
    eq(await p.$("#judgebox"), null, "box"); await p.ctx.close();
  });

  await t("box sits above the suggestion box and follows it", async () => {
    const p = await phone();
    eq(await vis(p, "#judgebox"), false, "hidden before a seat");
    eq(p.calls.length, 0, "no calls before a seat");
    await seat(p);
    await until(() => vis(p, "#judgebox"), "box shown");
    eq(await p.evaluate(() => document.getElementById("judgebox").nextElementSibling.id), "ideabox", "order");
    await until(() => txt(p, "#judgeleft").then((s) => s.includes("5 questions left")), "left count");
    eq(p.calls[0].path, "/left"); eq(p.calls[0].body.room, "ABCDEF"); eq(p.calls[0].auth, "Bearer tok-123");
    await p.evaluate(() => { document.getElementById("ideabox").hidden = true; });
    await until(async () => (await vis(p, "#judgebox")) === false, "box hidden again");
    await seat(p);
    await until(() => vis(p, "#judgebox"), "shown again");
    await until(() => p.calls.filter((c) => c.path === "/left").length === 2, "left asked again when the box shows again");
    await p.ctx.close();
  });

  await t("a redraw doesn't ask for the count again", async () => {
    const p = await phone();
    await seat(p);
    await until(() => p.calls.filter((c) => c.path === "/left").length === 1, "first count");
    // phone.js hides and shows the suggestion box in one go on every redraw.
    for (let i = 0; i < 5; i++) await p.evaluate(() => { const b = document.getElementById("ideabox"); b.hidden = true; b.hidden = false; });
    await new Promise((r) => setTimeout(r, 300));
    eq(p.calls.filter((c) => c.path === "/left").length, 1, "count checks after redraws");
    // A redraw for a new game code does ask.
    await p.evaluate(() => { localStorage.setItem("phone-remote-v1", JSON.stringify({ code: "GHJKLM" })); const b = document.getElementById("ideabox"); b.hidden = true; b.hidden = false; });
    await until(() => p.calls.some((c) => c.path === "/left" && c.body.room === "GHJKLM"), "count for the new game");
    await p.ctx.close();
  });

  await t("a new game under the same code is noticed on a later redraw", async () => {
    let fullNow = "game";
    const p = await phone({ recheckMs: 300, judge: async (path) => path === "/left" ? { status: 200, json: fullNow ? { left: 0, full: "game" } : { left: 5 } } : { status: 200, json: { answer: "Yes.", left: 4 } } });
    await seat(p);
    await until(() => txt(p, "#judgeleft").then((s) => s.includes("used all your questions for this game")), "used up");
    fullNow = null;   // the table starts a new game with the same code
    await new Promise((r) => setTimeout(r, 400));
    await p.evaluate(() => { const b = document.getElementById("ideabox"); b.hidden = true; b.hidden = false; });
    await until(() => txt(p, "#judgeleft").then((s) => s.includes("5 questions left")), "new game's count");
    await p.fill("#judgetext", "A question for the new game");
    eq(await p.$eval("#judgesend", (b) => b.disabled), false, "Ask on again");
    await p.ctx.close();
  });

  await t("no count check goes out while a question is out, and one follows it", async () => {
    let lefts = 0, freeAsk;
    const askOut = new Promise((r) => { freeAsk = r; });
    const p = await phone({ judge: async (path) => {
      if (path === "/left") { ++lefts; return { status: 200, json: { left: lefts === 1 ? 5 : 4 } }; }
      await askOut; return "drop";
    } });
    await seat(p);
    await until(() => txt(p, "#judgeleft").then((s) => s.includes("5 questions left")), "first count");
    await p.fill("#judgetext", "Can I respond to a cascade trigger?");
    await p.click("#judgesend");
    // The box really re-shows while the question is out.
    await p.evaluate(async () => { const b = document.getElementById("ideabox"); b.hidden = true; await new Promise((r) => setTimeout(r, 30)); b.hidden = false; });
    await new Promise((r) => setTimeout(r, 200));
    eq(lefts, 1, "count checks while the question is out");
    freeAsk();   // the line drops; the helper may have counted it
    await until(() => txt(p, "#judgemsg").then((s) => s.includes("Couldn't reach the judge")), "dropped");
    await until(() => txt(p, "#judgeleft").then((s) => s.includes("4 questions left")), "the newer count");
    await new Promise((r) => setTimeout(r, 200));
    if (lefts > 3) throw new Error("too many count checks: " + lefts);
    await p.ctx.close();
  });

  await t("a new game while a question is out drops the old game's count at once", async () => {
    let release; const slow = new Promise((r) => { release = r; });
    const p = await phone({ judge: async (path, body) => path === "/left" ? { status: 200, json: { left: body.room === "ABCDEF" ? 1 : 5 } } : (await slow, { status: 200, json: { answer: "Yes.", left: 0 } }) });
    await seat(p);
    await until(() => txt(p, "#judgeleft").then((s) => s.includes("1 question left")), "old game's count");
    await p.fill("#judgetext", "Is this a legal target?");
    await p.click("#judgesend");
    await p.evaluate(async () => { localStorage.setItem("phone-remote-v1", JSON.stringify({ code: "GHJKLM" })); const i = document.getElementById("ideabox"); i.hidden = true; await new Promise((r) => setTimeout(r, 30)); i.hidden = false; });
    await until(() => txt(p, "#judgeleft").then((s) => !s.includes("1 question left")), "old count gone");
    release();
    await until(() => txt(p, "#judgeleft").then((s) => s.includes("5 questions left")), "new game's count after the question");
    await p.ctx.close();
  });

  await t("after a dropped connection the count is asked for again", async () => {
    let lefts = 0;
    const p = await phone({ judge: async (path) => path === "/left" ? { status: 200, json: { left: ++lefts === 1 ? 4 : 3 } } : "drop" });
    await seat(p);
    await until(() => txt(p, "#judgeleft").then((s) => s.includes("4 questions left")), "first count");
    await p.fill("#judgetext", "Does lifelink work with infect?");
    await p.click("#judgesend");
    await until(() => txt(p, "#judgemsg").then((s) => s.includes("Couldn't reach the judge")), "no connection text");
    await until(() => txt(p, "#judgeleft").then((s) => s.includes("3 questions left")), "count asked again");
    await p.ctx.close();
  });

  await t("asking shows the answer as plain text and counts down", async () => {
    const p = await phone({ judge: async (path) => path === "/left" ? { status: 200, json: { left: 2 } }
      : { status: 200, json: { answer: "<img src=x onerror=window.hacked=1>Yes, per CR 702.19c.", left: 1 } } });
    await seat(p);
    await until(() => txt(p, "#judgeleft").then((s) => s.includes("2 questions")), "left 2");
    eq(await p.$eval("#judgesend", (b) => b.disabled), true, "Ask off while empty");
    await p.fill("#judgetext", "ok");
    eq(await p.$eval("#judgesend", (b) => b.disabled), true, "Ask off under 3 letters");
    await p.fill("#judgetext", "Does trample go through deathtouch?");
    await p.click("#judgesend");
    await until(() => vis(p, "#judgeans"), "answer");
    const a = await txt(p, "#judgeans");
    if (!a.includes("You asked: Does trample go through deathtouch?") || !a.includes("<img src=x")) throw new Error("answer text: " + a);
    eq(await p.evaluate(() => !!window.hacked || !!document.querySelector("#judgeans img")), false, "no html run");
    eq(await vis(p, "#judgenote"), true, "AI note");
    eq(await p.$eval("#judgetext", (e) => e.value), "", "box cleared");
    await until(() => txt(p, "#judgeleft").then((s) => s.includes("1 question left")), "left 1 (singular)");
    const ask = p.calls.find((c) => c.path === "/ask");
    eq(ask.body.room, "ABCDEF"); eq(ask.body.question, "Does trample go through deathtouch?");
    await p.reload(); await seat(p);
    await until(() => vis(p, "#judgeans"), "answer kept after reload");
    await p.ctx.close();
  });

  await t("a formatted answer shows bold, lists and a table, still as text only", async () => {
    const answer = [
      "**Ruling:** Yes, **6 damage** goes through (CR 702.19c).",
      "I'm assuming no other effects.",
      "",
      "**Cards:**",
      "- **Colossal Dreadmaw** {4}{G}{G}: \"Trample\"",
      "  - Ruling (2020-01-01): <b onclick=window.hacked=1>x</b>",
      "- **Llanowar Elves** {G}: \"Add {G}.\"",
      "",
      "  - Ruling (2021-02-02): It's a mana ability,",
      "    so it doesn't use the stack.",
      "",
      "**Step by step:**",
      "1. **Blockers are declared.** It's blocked (CR 509.1).",
      "2. **Damage is assigned.** Lethal first,",
      "   then the rest to the player.",
      "",
      "| Player | Life |",
      "|---|---|",
      "| **Ana** | 34 |",
      "| Bo | - |",
      "| <img src=x onerror=window.hacked=1> | 40 |",
      "",
      "**Confidence:** High. A lone ** stays as it is.",
    ].join("\n");
    const p = await phone({ judge: async (path) => path === "/left" ? { status: 200, json: { left: 2 } }
      : { status: 200, json: { answer, left: 1 } } });
    await seat(p);
    await p.fill("#judgetext", "Does trample go through?");
    await p.click("#judgesend");
    await until(() => vis(p, "#judgeans"), "answer");
    const shape = await p.evaluate(() => {
      const a = document.querySelector("#judgeans");
      return {
        strong: [...a.querySelectorAll("strong")].map((e) => e.textContent),
        ul: [...a.querySelectorAll(":scope > ul > li")].map((e) => e.firstChild && e.firstChild.textContent),
        sub: [...a.querySelectorAll("ul ul li")].map((e) => e.textContent),
        ol: [...a.querySelectorAll("ol > li")].map((e) => e.textContent),
        th: [...a.querySelectorAll("th")].map((e) => e.textContent),
        td: [...a.querySelectorAll("td")].map((e) => e.textContent),
        p: [...a.querySelectorAll(":scope > p")].map((e) => e.textContent),
        bad: !!window.hacked || !!a.querySelector("img, b, script"),
      };
    });
    eq(shape.bad, false, "no html run");
    for (const b of ["Ruling:", "6 damage", "Cards:", "Colossal Dreadmaw", "Step by step:", "Blockers are declared.", "Ana", "Confidence:"]) {
      if (!shape.strong.includes(b)) throw new Error("bold missing: " + b + " in " + JSON.stringify(shape.strong));
    }
    eq(shape.ul.length, 2, "two card bullets");
    eq(shape.sub.length, 2, "each ruling under its card, also after a blank line");
    if (shape.sub[1] !== "Ruling (2021-02-02): It's a mana ability, so it doesn't use the stack.") throw new Error("wrapped ruling: " + shape.sub[1]);
    if (!shape.sub[0].includes("<b onclick=window.hacked=1>x</b>")) throw new Error("sub: " + shape.sub[0]);
    eq(shape.ol.length, 2, "two steps");
    if (!shape.ol[1].includes("Lethal first, then the rest to the player.")) throw new Error("wrapped step: " + shape.ol[1]);
    eq(JSON.stringify(shape.th), JSON.stringify(["Player", "Life"]), "table head");
    eq(JSON.stringify(shape.td), JSON.stringify(["Ana", "34", "Bo", "-", "<img src=x onerror=window.hacked=1>", "40"]), "table cells");
    if (!shape.p[0].startsWith("Ruling: Yes, 6 damage goes through") || !shape.p[0].includes("I'm assuming")) throw new Error("p: " + shape.p[0]);
    if (!shape.p.some((x) => x.includes("A lone ** stays as it is."))) throw new Error("lone **: " + JSON.stringify(shape.p));
    await p.ctx.close();
  });

  await t("two outcomes numbered from 1 stay two lists, and steps under a bullet nest", async () => {
    const answer = [
      "If Puzzle Box goes first:",
      "1. Hand goes to the bottom.",
      "2. Omen Machine exiles the top card.",
      "",
      "1. Omen Machine resolves first.",
      "2. Then the hand goes to the bottom.",
      "",
      "- **Omen Machine**",
      "  1. Exile the top card.",
      "  2. Cast it or play it.",
      "- **Teferi's Puzzle Box**",
    ].join("\n");
    const p = await phone({ judge: async (path) => path === "/left" ? { status: 200, json: { left: 2 } }
      : { status: 200, json: { answer, left: 1 } } });
    await seat(p);
    await p.fill("#judgetext", "Two lines\nof question");
    await p.click("#judgesend");
    await until(() => vis(p, "#judgeans"), "answer");
    const shape = await p.evaluate(() => {
      const a = document.querySelector("#judgeans");
      return {
        ols: [...a.querySelectorAll(":scope > ol")].map((o) => o.children.length),
        uls: [...a.querySelectorAll(":scope > ul")].map((u) => u.children.length),
        nested: [...a.querySelectorAll("ul > li > ol > li")].map((e) => e.textContent),
        q: a.querySelector(".q").textContent,
      };
    });
    eq(JSON.stringify(shape.ols), "[2,2]", "two lists of two");
    eq(JSON.stringify(shape.uls), "[2]", "one bullet list with both cards");
    eq(JSON.stringify(shape.nested), JSON.stringify(["Exile the top card.", "Cast it or play it."]), "steps under the bullet");
    eq(shape.q, "You asked: Two lines\nof question", "question keeps its line break");
    await p.ctx.close();
  });

  await t("a list indented as a whole stays one flat list", async () => {
    const answer = ["**Step by step:**", "  1. Cast X.", "  2. Trigger Y.", "  3. Check state.", "", "  I'm assuming nothing else."].join("\n");
    const p = await phone({ judge: async (path) => path === "/left" ? { status: 200, json: { left: 2 } }
      : { status: 200, json: { answer, left: 1 } } });
    await seat(p);
    await p.fill("#judgetext", "Steps?");
    await p.click("#judgesend");
    await until(() => vis(p, "#judgeans"), "answer");
    const shape = await p.evaluate(() => {
      const a = document.querySelector("#judgeans");
      return { top: [...a.querySelectorAll(":scope > ol > li")].map((e) => e.textContent), nested: a.querySelectorAll("li ol, li ul").length,
        p: [...a.querySelectorAll(":scope > p")].map((e) => e.textContent) };
    });
    eq(JSON.stringify(shape.top), JSON.stringify(["Cast X.", "Trigger Y.", "Check state."]), "three steps in a row");
    eq(shape.nested, 0, "nothing nested");
    if (!shape.p.some((x) => x.includes("I'm assuming nothing else."))) throw new Error("line after a blank isn't glued to the list: " + JSON.stringify(shape.p));
    await p.ctx.close();
  });

  await t("only one question goes out per tap", async () => {
    let n = 0;
    const p = await phone({ judge: async (path) => { if (path === "/ask") { n++; await new Promise((r) => setTimeout(r, 400)); } return { status: 200, json: { answer: "Yes.", left: 4 } }; } });
    await seat(p);
    await p.fill("#judgetext", "Does this work twice?");
    await p.evaluate(() => { const b = document.getElementById("judgesend"); b.click(); b.click(); b.click(); });
    await until(() => vis(p, "#judgeans"), "answer");
    eq(n, 1, "asks sent"); await p.ctx.close();
  });

  await t("used up: Ask stays off with a plain message", async () => {
    const p = await phone({ judge: async (path) => path === "/left" ? { status: 200, json: { left: 0, full: "game" } } : { status: 429, json: { error: "limit_game", message: "You've used all 5 of your questions for this game.", left: 0 } } });
    await seat(p);
    await until(() => txt(p, "#judgeleft").then((s) => s.includes("used all your questions")), "used up text");
    await p.fill("#judgetext", "One more question please");
    eq(await p.$eval("#judgesend", (b) => b.disabled), true, "Ask off");
    await p.ctx.close();
  });

  await t("a daily limit says so and leaves Ask on for later", async () => {
    let fullNow = "total";
    const p = await phone({ judge: async (path) => path === "/left" ? { status: 200, json: { left: 4, full: fullNow } }
      : { status: 429, json: { error: "limit_device", message: "You've used all your questions for today.", left: 4, full: "device" } } });
    await seat(p);
    await until(() => txt(p, "#judgeleft").then((s) => s.includes("used all of today's")), "table limit text");
    await p.fill("#judgetext", "Is this still allowed?");
    eq(await p.$eval("#judgesend", (b) => b.disabled), false, "Ask stays on");
    await p.click("#judgesend");
    await until(() => txt(p, "#judgemsg").then((s) => s.includes("for today")), "device message");
    await until(() => txt(p, "#judgeleft").then((s) => s.includes("all your questions for today")), "device text");
    // Next time the box shows, it looks again, and the limit has lifted.
    fullNow = null;
    await p.evaluate(() => { const i = document.getElementById("ideabox"); i.hidden = true; });
    await new Promise((r) => setTimeout(r, 100));
    await seat(p);
    await until(() => txt(p, "#judgeleft").then((s) => s.includes("4 questions left")), "limit lifted");
    await p.ctx.close();
  });

  await t("helper errors show its plain message and keep the question", async () => {
    const p = await phone({ judge: async (path) => path === "/left" ? { status: 200, json: { left: 3 } } : { status: 503, json: { error: "busy", message: "The judge is busy right now. Try again in a minute.", left: 3 } } });
    await seat(p);
    await p.fill("#judgetext", "Does ward stop my spell?");
    await p.click("#judgesend");
    await until(() => txt(p, "#judgemsg").then((s) => s.includes("busy")), "busy message");
    eq(await p.$eval("#judgemsg", (e) => e.className.includes("bad")), true, "shown as a problem");
    eq(await p.$eval("#judgetext", (e) => e.value), "Does ward stop my spell?", "question kept");
    eq(await p.$eval("#judgesend", (b) => b.disabled), false, "can try again");
    eq(await vis(p, "#judgeans"), false, "no answer");
    await p.ctx.close();
  });

  await t("no connection and a reply that isn't JSON are handled", async () => {
    let mode = "drop";
    const p = await phone({ judge: async (path) => path === "/left" ? { status: 200, json: { left: 3 } } : mode === "drop" ? "drop" : { status: 502, json: null } });
    await seat(p);
    await p.fill("#judgetext", "Is this a legal block?");
    await p.click("#judgesend");
    await until(() => txt(p, "#judgemsg").then((s) => s.includes("Couldn't reach the judge")), "no connection text");
    mode = "bad";
    await p.click("#judgesend");
    await until(() => txt(p, "#judgemsg").then((s) => s.includes("couldn't answer")), "fallback text");
    await p.ctx.close();
  });

  await t("the draft is kept if the page reloads", async () => {
    const p = await phone();
    await seat(p);
    await p.fill("#judgetext", "Half typed question");
    await p.reload(); await seat(p);
    await until(() => p.$eval("#judgetext", (e) => e.value === "Half typed question"), "draft back");
    await p.ctx.close();
  });

  await t("not signed in or no room gives a plain message", async () => {
    const p = await phone({ signedIn: false });
    await seat(p);
    await p.fill("#judgetext", "What does ward do?");
    await p.click("#judgesend");
    await until(() => txt(p, "#judgemsg").then((s) => s.includes("isn't signed in")), "sign-in text");
    await p.ctx.close();
    const q = await phone({ room: "" });
    await seat(q);
    await q.fill("#judgetext", "What does ward do?");
    await q.click("#judgesend");
    await until(() => txt(q, "#judgemsg").then((s) => s.includes("Join a game first")), "no room text");
    eq(q.calls.length, 0, "nothing sent without a room");
    await q.ctx.close();
  });

  await t("a slow count check doesn't undo the count after a question", async () => {
    let release; const slow = new Promise((r) => { release = r; });
    let lefts = 0;
    const p = await phone({ judge: async (path) => {
      if (path === "/left") { if (++lefts === 2) await slow; return { status: 200, json: { left: 5 } }; }
      return { status: 200, json: { answer: "Yes.", left: 4 } };
    } });
    await seat(p);
    await until(() => txt(p, "#judgeleft").then((s) => s.includes("5 questions left")), "first count");
    await p.evaluate(async () => { const i = document.getElementById("ideabox"); i.hidden = true; await new Promise((r) => setTimeout(r, 30)); i.hidden = false; });
    await until(() => lefts === 2, "second count asked");
    await p.fill("#judgetext", "Does trample go through deathtouch?");
    await p.click("#judgesend");
    await until(() => txt(p, "#judgeleft").then((s) => s.includes("4 questions left")), "count after the question");
    release();
    await new Promise((r) => setTimeout(r, 200));
    const s2 = await txt(p, "#judgeleft");
    if (!s2.includes("4 questions left")) throw new Error("older count came back: " + s2);
    await p.ctx.close();
  });
  await t("a count check sent before a dropped question can't land after it", async () => {
    let release; const slow = new Promise((r) => { release = r; });
    let lefts = 0;
    const p = await phone({ judge: async (path) => {
      if (path === "/left") { const n = ++lefts; if (n === 2) { await slow; return { status: 200, json: { left: 5 } }; } return { status: 200, json: { left: n === 1 ? 5 : 4 } }; }
      return "drop";
    } });
    await seat(p);
    await until(() => txt(p, "#judgeleft").then((s) => s.includes("5 questions left")), "first count");
    await p.evaluate(async () => { const i = document.getElementById("ideabox"); i.hidden = true; await new Promise((r) => setTimeout(r, 30)); i.hidden = false; });
    await until(() => lefts === 2, "a count check is out");
    await p.fill("#judgetext", "Does ward trigger on copies?");
    await p.click("#judgesend");
    await until(() => txt(p, "#judgemsg").then((s) => s.includes("Couldn't reach the judge")), "dropped");
    release();   // the old check answers late, with the count from before the question
    await until(() => lefts === 3, "a fresh check follows");
    await until(() => txt(p, "#judgeleft").then((s) => s.includes("4 questions left")), "the newer count");
    await new Promise((r) => setTimeout(r, 200));
    const s2 = await txt(p, "#judgeleft");
    if (!s2.includes("4 questions left")) throw new Error("older count came back: " + s2);
    await p.ctx.close();
  });
  await t("a question given back after a failure shows the right count", async () => {
    let release, released = false; const slow = new Promise((r) => { release = () => { released = true; r(); }; });
    let lefts = 0;
    const p = await phone({ judge: async (path) => {
      // While the question is out the helper holds it as counted (4); once given back, 5.
      if (path === "/left") { lefts++; return { status: 200, json: { left: lefts === 1 || released ? 5 : 4 } }; }
      await slow; return { status: 503, json: { error: "busy", message: "The judge is busy right now. Your question wasn't counted.", left: 5 } };
    } });
    await seat(p);
    await until(() => txt(p, "#judgeleft").then((s) => s.includes("5 questions left")), "first count");
    await p.fill("#judgetext", "Does trample go through deathtouch?");
    await p.click("#judgesend");
    await p.evaluate(async () => { const i = document.getElementById("ideabox"); i.hidden = true; await new Promise((r) => setTimeout(r, 30)); i.hidden = false; });
    await new Promise((r) => setTimeout(r, 150));
    eq(lefts, 1, "no count check while the question is out");
    release();
    await until(() => txt(p, "#judgemsg").then((s) => s.includes("busy")), "busy shown");
    await until(() => lefts === 2, "the waiting check goes out after");
    await new Promise((r) => setTimeout(r, 150));
    const s2 = await txt(p, "#judgeleft");
    if (!s2.includes("5 questions left")) throw new Error("wrong count after the give-back: " + s2);
    await p.ctx.close();
  });
  await t("a slow answer about the old game doesn't land on the new one", async () => {
    let release; const slow = new Promise((r) => { release = r; });
    const p = await phone({ judge: async (path, body) => {
      if (body.room === "ABCDEF") { await slow; return { status: 200, json: { left: 0, full: "game" } }; }
      return { status: 200, json: { left: 4 } };
    } });
    await seat(p);
    await until(() => p.calls.length === 1, "old room asked");
    await p.evaluate(() => { localStorage.setItem("phone-remote-v1", JSON.stringify({ code: "GHJKLM" })); const i = document.getElementById("ideabox"); i.hidden = true; });
    await seat(p);
    await until(() => txt(p, "#judgeleft").then((s) => s.includes("4 questions left")), "new room's count shown");
    release();
    await new Promise((r) => setTimeout(r, 200));
    const s2 = await txt(p, "#judgeleft");
    if (!s2.includes("4 questions left")) throw new Error("old game's count landed: " + s2);
    await p.fill("#judgetext", "A question for the new game");
    eq(await p.$eval("#judgesend", (b) => b.disabled), false, "Ask still on");
    await p.ctx.close();
  });
  await t("a new room starts fresh, even if its count can't be read", async () => {
    let n = 0;
    const p = await phone({ judge: async (path) => { if (path === "/left") return ++n === 1 ? { status: 200, json: { left: 0, full: "game" } } : { status: 503, json: { error: "busy", message: "busy" } }; return { status: 200, json: { answer: "ok", left: 4 } }; } });
    await seat(p);
    await until(() => txt(p, "#judgeleft").then((s) => s.includes("used all your questions for this game")), "old game used up");
    await p.evaluate(() => { localStorage.setItem("phone-remote-v1", JSON.stringify({ code: "GHJKLM" })); const i = document.getElementById("ideabox"); i.hidden = true; });
    await seat(p);
    await until(() => p.calls.length === 2, "second left");
    eq(p.calls[1].body.room, "GHJKLM");
    await until(() => txt(p, "#judgeleft").then((s) => !s.includes("used all")), "old count gone");
    await p.fill("#judgetext", "A question for the new game");
    eq(await p.$eval("#judgesend", (b) => b.disabled), false, "Ask on in the new game");
    await p.ctx.close();
  });

  await t("no page errors", async () => { if (errors.length) throw new Error(errors.join(" | ")); });

  await browser.close(); server.close();
  console.log("phone: " + pass + " passed, " + fail + " failed");
  process.exit(fail ? 1 : 0);
})();
