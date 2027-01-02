// End-to-end check of phone remotes: the Play table and two phones in separate browsers, synced through the
// local Firebase emulator. Run with: bash tools/tests/remote.sh   (it starts the emulator, then this script)
"use strict";
const path = require("path"), http = require("http"), fs = require("fs");
const { chromium } = require("playwright");
const ROOT = process.argv[2] || path.join(__dirname, "..", "..");
const DOCS = path.join(ROOT, "docs");
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".json": "application/json", ".png": "image/png", ".txt": "text/plain", ".svg": "image/svg+xml" };

const server = http.createServer((req, res) => {
  const u = decodeURIComponent(req.url.split("?")[0].split("#")[0]);
  const f = path.join(DOCS, u === "/" ? "index.html" : u);
  if (!f.startsWith(DOCS) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); return res.end(); }
  res.writeHead(200, { "content-type": TYPES[path.extname(f)] || "application/octet-stream" });
  fs.createReadStream(f).pipe(res);
});
const CONFIG = `window.MTGSME_FIREBASE = { apiKey: "demo-key", authDomain: "demo-mtg.firebaseapp.com", projectId: "demo-mtg", databaseURL: "https://demo-mtg-default-rtdb.firebaseio.com", appId: "1:1:web:1" };
window.MTGSME_FIREBASE_EMU = { auth: "127.0.0.1:9099", dbHost: "127.0.0.1", dbPort: 9000 };
window.MTGSME_NTFY = "https://ntfy.test/topic";`;

let pass = 0, fail = 0;
async function t(name, fn) { try { await fn(); pass++; } catch (e) { fail++; console.log("FAIL " + name + ": " + String(e.message).split("\n").slice(0, process.env.DBG ? 8 : 1).join(" | ")); } }
const eq = (a, b, what) => { if (a !== b) throw new Error((what || "value") + ": expected " + JSON.stringify(b) + ", got " + JSON.stringify(a)); };
async function until(fn, what, ms) {
  const end = Date.now() + (ms || 8000); let last;
  while (Date.now() < end) { try { last = await fn(); if (last) return last; } catch (e) { last = e.message; } await new Promise((r) => setTimeout(r, 100)); }
  throw new Error("timed out waiting for " + what + (last ? " (last: " + last + ")" : ""));
}

(async () => {
  await new Promise((r) => server.listen(8123, "127.0.0.1", r));
  const base = "http://127.0.0.1:8123/";
  // CHROMIUM_PATH: a Chromium to use when Playwright's own browsers aren't installed (remote.sh sets it)
  // Each device gets its own browser: pages sharing one browser can stall on clicks while another page is in front.
  const launch = () => chromium.launch(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH, args: ["--no-sandbox", "--disable-setuid-sandbox", "--no-zygote", "--use-gl=angle", "--use-angle=swiftshader", "--in-process-gpu"] } : {});
  const browsers = [];
  const errors = [];
  async function device(w, h, mobile) {
    const browser = await launch(); browsers.push(browser);
    const ctx = await browser.newContext({ viewport: { width: w, height: h }, isMobile: !!mobile, hasTouch: !!mobile });
    ctx.setDefaultTimeout(60000);   // a busy test machine can take a while to reload a page
    await ctx.addInitScript(CONFIG);
    await ctx.route(/api\.scryfall\.com|scryfall\.io/, (r) => r.abort());
    const page = await ctx.newPage();
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("dialog", (d) => d.accept(page._answer || undefined));
    return page;
  }
  const table = await device(1024, 768);
  await table.goto(base + "index.html");
  await table.waitForFunction(() => window.MTGSME && window.MTGPlay, null, { timeout: 60000 });
  await table.click('nav.tabbar [data-tab="play"]');
  await table.click('[data-p="count"][data-v="3"]');
  await table.click('[data-p="start"]');
  await table.waitForSelector("#game .pinner");
  const tlife = (pid) => table.$eval('[data-life="' + pid + '"]', (e) => +e.textContent);

  let code;
  await t("table opens the phone window and makes a code", async () => {
    await table.click('[data-g="phones"]');
    await table.click("[data-rstart]");
    code = await until(() => table.$eval(".gm-code", (e) => e.textContent).catch(() => ""), "the code");
    if (!/^[A-Z2-9]{6}$/.test(code)) throw new Error("bad code " + code);
    await until(() => table.$(".gm-qr svg"), "the QR code");
  });

  const p1 = await device(390, 844, true), p2 = await device(390, 844, true), p3 = await device(390, 844, true);
  await t("phone 1 joins from the link and sees the players", async () => {
    await p1.goto(base + "remote.html#" + code);
    await until(() => p1.$$eval(".seat", (s) => s.length === 3), "3 seats");
  });
  await t("phone 1 takes player 1", async () => {
    await p1.click('.seat[data-seat="0"]');
    await until(() => p1.$("#life"), "the controls");
    eq(await p1.$eval("#life", (e) => e.textContent), "40", "phone life");
  });
  await t("table marks player 1 as on a phone", async () => {
    await until(() => table.$eval('[data-badges="0"]', (e) => e.textContent.includes("📱")), "phone badge");
    await until(() => table.$eval(".gm[data-phones]", (e) => e.textContent.includes("1 phone has joined")), "phone count");
  });
  await t("life taps on the phone reach the table", async () => {
    for (let i = 0; i < 3; i++) await p1.click('.lb[data-d="-1"]');
    await p1.click('.steps [data-d="5"]');
    await until(async () => (await tlife(0)) === 42, "table life 42");
    await until(async () => (await p1.$eval("#life", (e) => e.textContent)) === "42", "phone life 42");
  });
  await t("fast taps are all counted", async () => {
    for (let i = 0; i < 10; i++) await p1.click('.lb[data-d="1"]', { delay: 0 });
    await until(async () => (await tlife(0)) === 52, "table life 52");
  });
  await t("holding + on the phone adds 10 at a time, like the table", async () => {
    const before = await tlife(0);
    await p1.bringToFront();
    const box = await p1.$('.lb[data-d="1"]').then((b) => b.boundingBox());
    await p1.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    // held until it has repeated, not for a set time: timers run slowly when several test pages share one machine
    const plife = () => p1.$eval("#life", (e) => +e.textContent);
    await p1.mouse.down();
    await until(async () => (await plife()) >= before + 20, "held life on the phone", 15000);
    await p1.mouse.up();
    await p1.waitForTimeout(800);
    const got = await until(async () => { const v = await tlife(0); return v === (await plife()) ? v - before : 0; }, "table caught up") ;
    if (got < 20 || got % 10) throw new Error("held change was " + got + ", expected tens with no extra +1");
    await p1.click('.steps button:nth-child(2)'); await p1.click('.steps button:nth-child(2)');   // −5 twice to get back toward 40
    await until(async () => (await tlife(0)) === before + got - 10, "steps still work");
    const life = await tlife(0);
    await p1.click('.lb[data-d="-1"]'); await until(async () => (await tlife(0)) === life - 1, "a quick tap still counts 1");
  });
  await t("phone 2 joins by typing the code and can't take player 1", async () => {
    await p2.bringToFront();   // a page in the background gets no animation frames, so clicks there wait forever
    await p2.goto(base + "remote.html");
    await p2.fill("#code", code.toLowerCase());
    await p2.click('[data-a="join"]');
    await until(() => p2.$$eval(".seat", (s) => s.length === 3), "seats on phone 2");
    await p2.waitForTimeout(3000);   // on a busy test machine a page just brought to the front gets no animation frames for a moment, and clicks wait on those
    eq(await p2.$eval('.seat[data-seat="0"]', (e) => e.classList.contains("taken")), true, "player 1 shown as taken");
    if (process.env.DBG) { await p2.evaluate(() => { window.__r = 0; new MutationObserver(() => window.__r++).observe(document.querySelector("#app"), { childList: true, subtree: true }); }); await p2.waitForTimeout(3000); console.log("DBG seat rerenders in 3s", await p2.evaluate(() => window.__r)); }
    await p2.click('.seat[data-seat="0"]');
    await until(() => p2.$eval(".err", (e) => e.textContent.includes("tap Free next to")), "taken seat explains how to free it");
    eq(await p2.$("#life"), null, "a taken seat isn't joined");
    await p2.click('.seat[data-seat="1"]');
    await until(() => p2.$("#life"), "phone 2 controls");
  });
  await t("commander damage from the phone also costs life", async () => {
    await p2.click('[data-cmd="0:0:1"]'); await p2.click('[data-cmd="0:0:1"]');
    await until(async () => (await tlife(1)) === 38, "player 2 at 38");
    await until(() => table.$eval('[data-cv="1:0:0"]', (e) => e.textContent === "2"), "commander tile 2");
    await until(() => p2.$eval('[data-cv="0:0"]', (e) => e.textContent === "2"), "phone tile 2");
  });
  await t("counters from the phone", async () => {
    await p2.click('[data-ct="poison:1"]');
    await p2.click('[data-ct="monarch:1"]');
    await until(() => table.$eval('[data-badges="1"]', (e) => e.textContent.includes("Φ1") && e.textContent.includes("♛")), "badges");
    await p1.click('[data-ct="monarch:1"]');
    await until(() => table.$eval('[data-badges="0"]', (e) => e.textContent.includes("♛")), "monarch moves");
    await until(() => table.$eval('[data-badges="1"]', (e) => !e.textContent.includes("♛")), "monarch leaves player 2");
  });
  await t("holding a counter's + repeats it", async () => {
    await p2.bringToFront();   // a page in the background has its timers paused
    const btn = await p2.$('[data-ct="energy:1"]'); await btn.scrollIntoViewIfNeeded();
    const box = await btn.boundingBox();
    await p2.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    const before = await p2.$eval('[data-ctv="energy"]', (e) => +e.textContent);
    await p2.mouse.down();
    await until(() => p2.$eval('[data-ctv="energy"]', (e, b) => +e.textContent >= b + 2, before), "energy up by 2 or more while held", 15000);
    await p2.mouse.up();
  });
  await t("while one finger holds, another finger's tap still counts once", async () => {
    await p2.bringToFront();
    const r = await p2.evaluate(async () => {
      const q = (s) => document.querySelector(s), wait = (ms) => new Promise((r) => setTimeout(r, ms));
      const life = () => +q("#life").textContent, exp = () => +q('[data-ctv="exp"]').textContent;
      const fire = (el, type, id) => el.dispatchEvent(new PointerEvent(type, { pointerId: id, bubbles: true, isPrimary: id === 1 }));
      const l0 = life(), x0 = exp();
      fire(q('.lb[data-d="1"]'), "pointerdown", 1);
      const t0 = Date.now(); while (life() < l0 + 10 && Date.now() - t0 < 15000) await wait(50);
      const tap = q('[data-ct="exp:1"]');
      fire(tap, "pointerdown", 2); fire(tap, "pointerup", 2); tap.click();   // a second finger taps a counter
      await wait(100);
      fire(q('.lb[data-d="1"]'), "pointerup", 1); q('.lb[data-d="1"]').click();   // the held finger lets go
      const t1 = Date.now(); while (exp() !== x0 + 1 && Date.now() - t1 < 8000) await wait(50);
      await wait(800);
      return { life: life() - l0, exp: exp() - x0 };
    });
    if (r.life < 10 || r.life % 10 || r.exp !== 1) throw new Error(JSON.stringify(r));
  });
  if (process.env.SHOTS) {   // SHOTS=folder saves pictures of the phones (a table picture here stalls the test browser)
    await p2.screenshot({ path: path.join(process.env.SHOTS, "phone.png"), fullPage: true, timeout: 10000 }).catch(() => {});
  }
  await t("phone 1 starts the clock and passes the turn", async () => {
    await until(() => p1.$('[data-a="clock"]'), "clock button");
    await p1.click('[data-a="clock"]');
    await until(() => table.$eval("#gplay", (e) => e.textContent === "❚❚"), "clock running");
    await until(() => p1.$eval('[data-a="clock"]', (e) => e.textContent === "End my turn"), "end turn button");
    await until(() => table.$eval("#gtotal", (e) => /^⏱ 0:0[1-9]$/.test(e.textContent)), "table shows the total game time counting");
    const tot = await p1.$eval("#ptotal", (e) => e.textContent);
    await new Promise((r) => setTimeout(r, 2200));
    eq((await p1.$eval("#ptotal", (e) => e.textContent)) !== tot, true, "phone counts the total forward too");
    await until(() => p2.$('[data-a="tsound"]'), "turn alert settings show once the clock is on");
    eq(await p2.$eval('[data-a="tsound"]', (e) => e.textContent.includes("on")), true, "sound is on to start");
    await p2.evaluate(() => { window.__vib = []; navigator.vibrate = (x) => { window.__vib.push(x); return true; }; });
    await p1.click('[data-a="clock"]');
    await until(() => table.$eval('.pinner[data-pid="1"]', (e) => e.classList.contains("active")), "player 2's turn");
    await until(() => p2.$eval(".clock", (e) => e.textContent.includes("Your turn")), "phone 2 sees its turn");
    await until(() => p2.evaluate(() => document.body.classList.contains("yourturn")), "phone 2 flashes Your turn!");
    eq(await p2.evaluate(() => window.__vib.length), 1, "and buzzes once");
    eq(await p1.evaluate(() => document.body.classList.contains("yourturn")), false, "the player who passed gets no alert");
  });
  await t("Fat Finger Return on the phone takes the turn back", async () => {
    await until(() => p1.$('[data-a="undo"]'), "Fat Finger Return on phone 1");
    eq(await p2.$('[data-a="undo"]'), null, "only the player who passed sees it");
    const turns = () => table.evaluate(() => JSON.parse(localStorage.getItem("game-v1")).log.filter((e) => e.kind === "turn").length);
    await table.waitForTimeout(500);   // the table saves a moment after a change
    const before = await turns();
    await p1.click('[data-a="undo"]');
    await until(() => table.$eval('.pinner[data-pid="0"]', (e) => e.classList.contains("active")), "player 1's turn again");
    await until(() => p1.$eval(".clock", (e) => e.textContent.includes("Your turn")), "phone 1 sees its turn again");
    eq(await p1.evaluate(() => document.body.classList.contains("yourturn")), false, "no alert for taking your own turn back");
    await until(async () => !(await p1.$('[data-a="undo"]')), "Fat Finger Return gone from the phone");
    await until(async () => (await turns()) === before - 1, "the pass is out of the game log");
  });
  await t("Fat Finger Return on the table takes the turn back", async () => {
    const tap = (sel) => table.$eval(sel, (e) => e.click());
    await tap('[data-clock="0"]');
    await until(() => table.$eval('.pinner[data-pid="1"]', (e) => e.classList.contains("active")), "player 2's turn");
    await until(() => table.$eval('[data-undo="0"]', (e) => !e.classList.contains("hidden")), "button on player 1's panel");
    eq(await table.$eval('[data-undo="1"]', (e) => e.classList.contains("hidden")), true, "not on player 2's panel");
    await tap('[data-undo="0"]');
    await until(() => table.$eval('.pinner[data-pid="0"]', (e) => e.classList.contains("active")), "player 1's turn again");
    eq(await table.$eval('[data-undo="0"]', (e) => e.classList.contains("hidden")), true, "button gone");
    // pass for real again, so the game is where the next tests expect it
    await tap('[data-clock="0"]');
    await until(() => p2.$eval(".clock", (e) => e.textContent.includes("Your turn")), "phone 2 sees its turn");
  });
  await t("passing the turn skips a player who has lost", async () => {
    const tap = (sel) => table.$eval(sel, (e) => e.click());
    const active = () => table.$eval(".pinner.active", (e) => +e.dataset.pid);
    for (let i = 0; i < 19; i++) await p2.click('[data-cmd="0:0:1"]');
    await until(() => table.$eval('[data-cv="1:0:0"]', (e) => e.textContent === "21"), "21 commander damage on player 2");
    await until(() => table.$eval('[data-lost="1"]', (e) => !e.classList.contains("hidden")), "table shows player 2 has lost");
    await tap('[data-clock="1"]'); await until(async () => (await active()) === 2, "player 3's turn");
    await tap('[data-clock="2"]'); await until(async () => (await active()) === 0, "player 1's turn");
    await tap('[data-clock="0"]'); await until(async () => (await active()) === 2, "player 2 is skipped");
    // put player 2 back in, and the turn back where the next tests expect it
    for (let i = 0; i < 19; i++) await p2.click('[data-cmd="0:0:-1"]');
    await until(() => table.$eval('[data-lost="1"]', (e) => e.classList.contains("hidden")), "player 2 back in");
    await tap('[data-clock="2"]'); await until(async () => (await active()) === 0, "player 1's turn");
    await tap('[data-clock="0"]'); await until(async () => (await active()) === 1, "player 2's turn again");
  });
  await t("phone's death button marks the player out, with the animation", async () => {
    for (let i = 0; i < 19; i++) await p2.click('[data-cmd="0:0:1"]');
    await until(() => p2.$('[data-a="dead"]'), "phone 2 sees its death button");
    await until(() => table.$eval('[data-lost="1"]', (e) => !e.classList.contains("hidden") && e.textContent.includes("Dead?")), "table shows the death button");
    await p2.click('[data-a="dead"]');
    await until(() => table.$eval('.pinner[data-pid="1"]', (e) => e.classList.contains("ko") && e.classList.contains("dying")), "player 2 out, animation playing");
    await until(() => p2.$eval(".me", (e) => e.classList.contains("ko")), "phone 2 shows it's out");
    eq(await table.$eval('.pinner[data-pid="1"]', (e) => e.classList.contains("active")), false, "their turn passed on");
    // back in, damage undone, and the turn back where the next tests expect it
    await table.$eval('[data-menu="1"]', (e) => e.click());
    await table.$eval("[data-ko]", (e) => e.click());
    await table.$eval("#gmodal [data-x]", (e) => e.click());
    await table.$eval('[data-g="phones"]', (e) => e.click());
    for (let i = 0; i < 19; i++) await p2.click('[data-cmd="0:0:-1"]');
    await until(() => table.$eval('[data-lost="1"]', (e) => e.classList.contains("hidden")), "player 2 back in");
    await until(() => p2.$eval(".me", (e) => !e.classList.contains("ko")), "phone 2 back in");
    const active = () => table.$eval(".pinner.active", (e) => +e.dataset.pid);
    for (let n = 0; n < 4 && (await active()) !== 1; n++) { const a = await active(); await table.$eval('[data-clock="' + a + '"]', (e) => e.click()); await table.waitForTimeout(150); }
    eq(await active(), 1, "player 2's turn again");
  });
  await t("dead and scoop buttons are always there, ask first, and can be undone", async () => {
    eq(await p2.$('[data-a="dead"]'), null, "no lethal, so no lethal button");
    await p2.click('[data-a="scoop"]');
    await until(() => table.$eval('.pinner[data-pid="1"]', (e) => e.classList.contains("ko") && e.classList.contains("scooped")), "table marks player 2 as scooped");
    eq(await table.$eval('[data-scoop="1"]', (e) => getComputedStyle(e).display !== "none" && e.textContent), "I scooped because im a biggity bitch", "with the floating text");
    await until(() => p2.$eval(".scoopmsg", (e) => e.textContent === "I scooped because im a biggity bitch"), "phone shows it too");
    await p2.click('[data-a="revive"]');
    await until(() => table.$eval('.pinner[data-pid="1"]', (e) => !e.classList.contains("ko") && !e.classList.contains("scooped")), "phone brings them back");
    await table.$eval('[data-kob="1"]', (e) => e.click());
    await table.$eval('[data-kogo="dead"]', (e) => e.click());
    await until(() => table.$eval('.pinner[data-pid="1"]', (e) => e.classList.contains("ko") && !e.classList.contains("scooped")), "table's ☠ button marks dead");
    await until(() => p2.$eval(".me", (e) => e.classList.contains("ko")), "phone 2 shows it's out");
    await table.$eval('[data-kob="1"]', (e) => e.click());
    await table.$eval('[data-kogo="back"]', (e) => e.click());
    await until(() => p2.$eval(".me", (e) => !e.classList.contains("ko")), "and back in from the table");
    const active = () => table.$eval(".pinner.active", (e) => +e.dataset.pid);
    for (let n = 0; n < 4 && (await active()) !== 1; n++) { const a = await active(); await table.$eval('[data-clock="' + a + '"]', (e) => e.click()); await table.waitForTimeout(150); }
    eq(await active(), 1, "player 2's turn again");
  });
  await t("whispers: a note goes only to the phone it was sent to", async () => {
    await until(() => p1.$('[data-a="whisper"]'), "phone 1 has a whisper button");
    await p1.click('[data-a="whisper"]');
    await p1.click('[data-wto="1"]');
    await p1.fill("#wtext", "Swing at the blue player, not me");
    await p1.click("[data-wgo]");
    await until(() => p2.$eval(".wlist", (e) => e.textContent.includes("Swing at the blue player")), "phone 2 gets the whisper");
    await until(() => p2.$(".wmsg.in.new"), "and it's highlighted as new");
    await until(() => p1.$eval(".wlist", (e) => e.textContent.includes("Swing at the blue player")), "phone 1 sees what it sent");
    eq(await table.evaluate(() => document.getElementById("game").textContent.includes("Swing at the blue player")), false, "the table never shows the words");
    await until(() => p2.$eval('#wtotal', (e) => !e.hidden && e.textContent === "1"), "phone 2 shows 1 unread whisper");
    await p2.click('details[data-wf="0"] summary');
    await until(() => p2.$eval('#wtotal', (e) => e.hidden), "opening the folder clears the badge");
    await until(() => p2.$eval('details[data-wf="0"]', (e) => e.open), "and the folder stays open");
  });
  await t("group whispers: one note to several players lands in a shared folder", async () => {
    await p1.click('[data-a="whisper"]');
    await p1.click('[data-wto="1"]');
    await p1.click('[data-wto="2"]');
    await p1.fill("#wtext", "Both of you, hit the dragon");
    await p1.click("[data-wgo]");
    await until(() => p2.$eval('details[data-wf="0,2"]', (e) => e.textContent.includes("Both of you, hit the dragon")), "phone 2 gets it in the group folder");
    await until(() => p1.$eval('details[data-wf="1,2"]', (e) => e.querySelectorAll(".wmsg.out").length === 1), "phone 1 sees it once");
    await until(async () => (await table.evaluate(() => (JSON.parse(localStorage.getItem("game-v1")).whispers || []).filter((w) => w.g).length)) === 2, "the table keeps one entry for each player it went to");
  });
  await t("deals: offer, counter and accept, secret on both sides shows nothing on the table", async () => {
    await p1.click('[data-a="whisper"]');
    await p1.click('[data-wto="1"]');
    await until(() => p1.$eval(".dmode", (e) => !e.hidden), "the deal switch shows with one player picked");
    await p1.check("#wdeal");
    await until(() => p1.$eval("[data-wgo]", (e) => e.textContent === "Offer deal"), "the button becomes Offer deal");
    await p1.check('[data-dsec="new"]');
    await p1.fill("#wtext", "I leave you alone for two turns");
    await p1.click("[data-wgo]");
    await until(() => p2.$(".dcue"), "phone 2 gets a quiet cue at the top");
    await p2.click(".dcue");
    await until(() => p2.$eval('details[data-wf="0"] .deal.open.theirs', (e) => e.textContent.includes("two turns")), "phone 2 sees the offer with its answers");
    eq(await p2.$eval('details[data-wf="0"] .deal.open [type=checkbox]', (e) => e.checked), false, "phone 2 can't see phone 1's secret tick");
    await p2.click("[data-dctr]");
    await p2.fill("#wtext", "Three turns and you skip my commander");
    await p2.check('[data-dsec="c"]');
    await p2.click("[data-dsend]");
    await until(() => p1.$eval('details[data-wf="1"] .deal.open.theirs', (e) => e.textContent.includes("Their counter") && e.textContent.includes("Three turns")), "phone 1 gets the counter");
    eq(await p1.$eval('details[data-wf="1"] .deal.open [type=checkbox]', (e) => e.checked), true, "phone 1's tick carries through the counter");
    await p1.click("[data-dyes]");
    await until(() => p2.$eval('details[data-wf="0"]', (e) => e.textContent.includes("Deal made")), "both phones show the deal made");
    await until(() => p1.$eval('details[data-wf="1"]', (e) => e.textContent.includes("Deal made")), "on phone 1 too");
    await table.waitForTimeout(9800);
    eq(await table.$(".gdeal"), null, "a deal both kept secret shows nothing on the table");
    const g = await table.evaluate(() => JSON.parse(localStorage.getItem("game-v1")));
    eq(g.deals[0].sa && g.deals[0].sb, true, "the table kept both ticks");
    eq(JSON.stringify(g.log).includes("deal"), false, "no deal goes in the game log");
    eq(await table.evaluate(() => document.getElementById("game").textContent.includes("Three turns")), false, "the table never shows the words");
  });
  await t("deals: one side not secret gets an anonymous 🤝 on the table; a rejected offer gets nothing", async () => {
    await p2.click('details[data-wf="0"] [data-dmake]');
    await until(() => p2.$eval("#wdeal", (e) => e.checked), "Make a deal opens the sheet set to a deal");
    await p2.fill("#wtext", "Take my treasure, spare my board");
    await p2.click("[data-wgo]");
    await until(() => p1.$('details[data-wf="1"] .deal.open.theirs'), "phone 1 gets the second offer");
    await p1.click('details[data-wf="1"] [data-dno]');
    await until(() => p1.$eval('details[data-wf="1"]', (e) => e.textContent.includes("You rejected it")), "phone 1 rejects it");
    await table.waitForTimeout(9800);
    eq(await table.$(".gdeal"), null, "a rejected offer shows nothing");
    await p2.click('details[data-wf="0"] [data-dmake]');
    await p2.fill("#wtext", "Fine, just spare my board");
    await p2.click("[data-wgo]");
    await until(() => p1.$('details[data-wf="1"] .deal.open.theirs'), "phone 1 gets the third offer");
    await p1.check('details[data-wf="1"] .deal.open [type=checkbox]');
    await p1.click('details[data-wf="1"] [data-dyes]');
    await until(() => table.$(".gdeal"), "the table shows 🤝 within 9 seconds", 12000);
    const txt = await table.$eval(".gdeal", (e) => e.textContent);
    const names = await table.evaluate(() => JSON.parse(localStorage.getItem("game-v1")).players.map((q) => q.name));
    eq(names.some((n) => txt.includes(n)) || txt.includes("spare"), false, "with no names or terms");
    eq(await table.$eval(".gdeal", (e) => !e.closest(".pinner")), true, "and not on anyone's panel");
  });
  await t("deals: an offer can stay open (a new game drops it, checked below)", async () => {
    await p1.click('details[data-wf="1"] [data-dmake]');
    await p1.fill("#wtext", "One more offer");
    await p1.click("[data-wgo]");
    await until(() => p2.$('details[data-wf="0"] .deal.open.theirs'), "phone 2 gets an open offer");
    const before = await table.evaluate(() => (JSON.parse(localStorage.getItem("game-v1")).deals || []).length);
    eq(before > 0, true, "the table has deals");
  });
  await t("reactions: a boo from a phone shows on the table", async () => {
    await p2.click('[data-react="boo"]');
    await until(() => table.$('.pinner[data-pid="1"] .preact'), "a boo shows on player 2's panel");
    eq(await p2.$eval('[data-react="fart"]', (e) => e.disabled), true, "the buttons rest for a few seconds");
  });
  await t("threat vote: phones pick the biggest threat and the table fills that player's meter", async () => {
    await until(() => p1.$('[data-threat="1"]'), "phone 1 can vote for player 2");
    eq(await table.$eval('[data-threat="1"]', (e) => e.classList.contains("on")), false, "no meter before a vote");
    await p1.click('[data-threat="1"]');
    await until(() => table.$eval('[data-threat="1"]', (e) => e.classList.contains("on") && e.title.includes("1 vote")), "table shows 1 vote on player 2");
    await until(() => p1.$eval('[data-threat="1"]', (e) => e.classList.contains("on")), "phone 1 shows its vote");
    await until(() => p2.$('[data-threat="1"]'), "phone 2 can vote for itself");
    await p2.click('[data-threat="0"]');
    await until(() => table.$eval('[data-threat="0"]', (e) => e.classList.contains("on")), "player 1 gets a vote too");
    await p1.click('[data-threat="1"]');
    await until(() => table.$eval('[data-threat="1"]', (e) => !e.classList.contains("on")), "tapping again takes the vote back");
    await table.$eval('[data-g="menu"]', (e) => e.click());
    await table.$eval("[data-resetthreat]", (e) => e.click());
    await until(() => table.$eval('[data-threat="0"]', (e) => !e.classList.contains("on")), "the table can clear every vote");
    await until(() => p2.$eval('[data-threat="0"]', (e) => !e.classList.contains("on")), "and phones see that");
  });
  await t("a long funny name fits on the table's name banner", async () => {
    const long = "Sir Reginald Fluffington the Unshuffled";
    p1._answer = long;
    await p1.click('[data-a="rename"]');
    await until(() => table.$eval('.pinner[data-pid="0"] .pname', (e) => e.textContent === "Sir Reginald Fluffington the Unshuffled"), "long name on table");
    const fit = await table.$eval('.pinner[data-pid="0"]', (el) => {
      const b = el.querySelector(".pname").getBoundingClientRect(), r = el.getBoundingClientRect();
      return { wide: b.width >= r.width - 2, thin: b.height <= 40 };
    });
    eq(fit.wide, true, "the banner runs across the whole panel");
    eq(fit.thin, true, "and stays thin");
    await until(() => p1.$eval("#pnote", (e) => e.textContent.includes("✓")), "the phone says the table has it");
  });
  await t("renaming on the phone", async () => {
    p1._answer = "Jason";
    await p1.click('[data-a="rename"]');
    await until(() => table.$eval('.pinner[data-pid="0"] .pname', (e) => e.textContent === "Jason"), "name on table");
    await until(() => p1.$eval("#pnote", (e) => e.textContent.includes("✓")), "the phone says the table has the name");
  });
  await t("phone picks background art from a card search, and the table shows it", async () => {
    const pr = (set, num, ill) => ({ name: "Solemn Simulacrum", set, set_name: set.toUpperCase() + " set", collector_number: num, released_at: "2020-01-01", illustration_id: ill,
      image_uris: { art_crop: "data:image/gif;base64,R0lGODlhAQABAAAAACw=", small: "", normal: "" }, prices: {} });
    await p1.route(/cards\/search/, (r) => r.fulfill({ json: { object: "list", has_more: false, data: [pr("m21", "1", "a"), pr("c21", "2", "a"), pr("sld", "3", "b")] } }));
    await p1.route(/cards\/autocomplete/, (r) => r.fulfill({ json: { object: "catalog", data: ["Sol Ring", "Solemn Simulacrum"] } }));
    await p1.bringToFront();
    await p1.click('[data-a="art"]');
    await p1.fill("#artq", "sol");
    await until(() => p1.$('[data-art-pick="Solemn Simulacrum"]'), "search results");
    await p1.click('[data-art-pick="Solemn Simulacrum"]');
    await until(() => table.$eval('.pinner[data-pid="0"] .pbg', (e) => e.dataset.art === "Solemn Simulacrum"), "art on the table");
    await until(() => p1.$eval(".me .bg", (e) => e.dataset.art === "Solemn Simulacrum"), "art on the phone");
    await until(() => p1.$eval("#pnote", (e) => e.textContent.includes("✓")), "the phone says the table has the background");
    await until(() => p2.$eval('.cmd span', () => true), "phone 2 still fine");
  });
  await t("phone picks an alternate art of that card", async () => {
    await until(() => p1.$$eval(".artres .alt", (b) => b.length === 2), "two different arts (same picture printed twice shows once)");
    await p1.click('[data-art-pick="Solemn Simulacrum@sld/3"]');
    await until(() => table.$eval('.pinner[data-pid="0"] .pbg', (e) => e.dataset.art === "Solemn Simulacrum@sld/3"), "that art on the table");
    await until(() => p1.$eval('[data-art-pick="Solemn Simulacrum@sld/3"]', (e) => e.classList.contains("on")), "marked as picked");
    // picture position: the slider moves the art on the table and on the phone
    await until(() => p1.$eval("#artpos", (e) => !e.hidden), "position slider shows once there's art");
    eq(await table.$eval('.pinner[data-pid="0"] .pbg', (e) => e.style.backgroundPosition), "center 30%", "starts near the top");
    await p1.$eval("#arty", (e) => { e.value = 80; e.dispatchEvent(new Event("input", { bubbles: true })); });
    await until(() => table.$eval('.pinner[data-pid="0"] .pbg', (e) => e.style.backgroundPosition === "80% 80%"), "table art moved to 80%");
    await until(() => p1.$eval(".me .bg", (e) => e.style.backgroundPosition === "80% 80%"), "phone art moved too");
    await p1.waitForTimeout(500);
    eq(await p1.$eval("#arty", (e) => +e.value), 80, "slider stays where it was put");
    // commander: mark the art as theirs, add a partner, and both names show under the player's name
    await until(() => p1.$eval("#artcmd", (e) => !e.hidden), "commander switch shows once there's art");
    await p1.click("#iscmd");
    await until(() => table.$eval('.pinner[data-pid="0"] .pcn', (e) => e.textContent === "Solemn Simulacrum").catch(() => false), "commander name under the player's name");
    await until(() => p1.$("[data-partner]"), "partner button shows");
    await p1.click("[data-partner]");
    await p1.fill("#artq", "sol");
    await until(() => p1.$('[data-art-pick="Sol Ring"]'), "partner search results");
    await p1.click('[data-art-pick="Sol Ring"]');
    await until(() => table.$eval('.pinner[data-pid="0"] .pcn', (e) => e.textContent === "Solemn Simulacrum & Sol Ring").catch(() => false), "both commanders in the banner");
    await until(() => table.$('[data-cmd="1:0:1"]'), "the partner gets its own commander damage tile");
    eq(await table.$eval('.pinner[data-pid="0"] .pbg1', (e) => e.dataset.art), "Solemn Simulacrum@sld/3", "the first commander keeps its half of the background");
    eq(await table.$eval('.pinner[data-pid="0"] .pbg1', (e) => e.style.backgroundPosition), "80% 80%", "and its position");
    const halves = await table.$eval('.pinner[data-pid="0"] .pbg', (e) => { const a = e.querySelector(".pbg1"), b = e.querySelector(".pbg2"); return [a.offsetWidth, b.offsetWidth, b.offsetLeft - (a.offsetLeft + a.offsetWidth)]; });
    if (!(Math.abs(halves[0] - halves[1]) <= 1 && Math.abs(halves[2]) <= 1)) throw new Error("two even halves side by side: " + halves);
    eq(await table.$eval('.pinner[data-pid="0"] .pbg2', (e) => e.dataset.art), "Sol Ring", "the partner gets the other half");
    await until(() => p1.$eval("#pnote", (e) => e.textContent.includes("✓")), "the phone says the table has the partner");
    await until(() => p1.$eval(".me .bg2", (e) => e.dataset.art === "Sol Ring"), "the phone's own panel splits with the partner");
    await until(() => p1.$eval(".mycmd", (e) => e.textContent.includes("Sol Ring")), "and names both commanders");
    // the partner's picture has its own position, on the phone and the table
    await until(() => p1.$eval("#artcol2", (e) => !e.hidden), "a second picture and slider for the partner");
    await p1.$eval("#arty2", (e) => { e.value = 20; e.dispatchEvent(new Event("input", { bubbles: true })); });
    await until(() => table.$eval('.pinner[data-pid="0"] .pbg2', (e) => e.style.backgroundPosition === "20% 20%"), "table partner picture moved to 20%");
    await until(() => p1.$eval(".me .bg2", (e) => e.style.backgroundPosition === "20% 20%"), "phone partner picture moved too");
    eq(await table.$eval('.pinner[data-pid="0"] .pbg1', (e) => e.style.backgroundPosition), "80% 80%", "the first commander's picture stays put");
    // the other phone lists player 1 once, with both commanders under the name, each with its own damage
    await p2.bringToFront();
    await until(() => p2.$$eval('.opp', (els) => els.filter((e) => e.querySelector('[data-cv^="0:"]')).length === 1), "player 1 listed once");
    await until(() => p2.$eval('.opp:has([data-cv="0:0"])', (e) => e.querySelectorAll(".cmd").length === 2), "with two commander lines");
    const lines = await p2.$$eval('.opp:has([data-cv="0:0"]) .cmd .t', (els) => els.map((e) => e.textContent));
    eq(lines.join(" / "), "Solemn Simulacrum / Sol Ring", "each commander by name");
    const first = await p2.$eval('[data-cv="0:0"]', (e) => e.textContent);
    await p2.click('[data-cmd="0:1:1"]');
    await until(() => p2.$eval('[data-cv="0:1"]', (e) => e.textContent === "1"), "partner damage counts on its own");
    eq(await p2.$eval('[data-cv="0:0"]', (e) => e.textContent), first, "the first commander's count stays");
    await p2.click('[data-cmd="0:1:-1"]');
    await until(() => p2.$eval('[data-cv="0:1"]', (e) => e.textContent === "0"), "back to 0");
    // close and reopen the sheet: the partner and its position are still there
    await p1.bringToFront();
    await p1.click("[data-art-close]");
    await until(async () => !(await p1.$(".artpick")), "closed");
    await p1.click('[data-a="art"]');
    await until(() => p1.$eval("#arty2", (e) => +e.value === 20), "partner slider reopens where it was");
    await p1.click("[data-partner-clear]");
    await until(async () => !(await table.$('[data-cmd="1:0:1"]')), "partner removed");
    eq(await table.$('.pinner[data-pid="0"] .pbg2'), null, "and the background is whole again");
    await p1.click("#iscmd");
    await until(async () => !(await table.$('.pinner[data-pid="0"] .pcn')), "commander line gone when unticked");
    await p1.click("[data-art-close]");
    await until(async () => !(await p1.$(".artpick")), "Done closes it");
  });
  await t("phone's Look & seat tab sets color, panel direction and tilt", async () => {
    const sv = () => table.evaluate(() => { const o = JSON.parse(localStorage.getItem("play-opts-v1") || "{}"), k = (innerHeight >= innerWidth ? "p" : "l") + JSON.parse(localStorage.getItem("game-v1")).players.length; return ((o.seatView || {})[k] || [])[0] || {}; });
    await p1.bringToFront();
    await p1.click('[data-a="art"]');
    await p1.click('[data-ptab="look"]');
    await until(() => p1.$eval('[data-pane="look"]', (e) => !e.hidden), "the Look tab opens");
    eq(await p1.$eval('[data-pane="art"]', (e) => e.hidden), true, "the Art tab hides");
    eq(await p1.$eval("#pname", (e) => e.value), "Jason", "name filled in");
    eq(await p1.$eval("#tiltrow", (e) => e.hidden), true, "no tilt switch while the table has tilt off");
    await p1.$eval("#phue", (e) => { e.value = 60; e.dispatchEvent(new Event("input", { bubbles: true })); });
    await until(() => table.$eval('.pinner[data-pid="0"]', (e) => e.style.getPropertyValue("--pc") === "#4a7fcf"), "the table panel takes the new color");
    await p1.waitForTimeout(400);
    eq(await p1.$eval("#phue", (e) => +e.value), 60, "the color slider stays where it was put");
    await p1.click('[data-turn="2"]');
    await until(async () => (await sv()).turn === 180, "the table turns the panel upside down");
    await until(() => p1.$eval('[data-turn="2"]', (e) => e.classList.contains("on")), "the phone marks Upside down");
    await p1.click('[data-turn="0"]');
    await until(async () => !(await sv()).turn, "and back to its seat");
    // the tilt switch shows once the table has tilted panels on
    await table.bringToFront();
    await table.click('[data-g="menu"]');
    await table.click("[data-tilt]");
    await table.click(".gm [data-x]");
    await p1.bringToFront();
    await until(() => p1.$eval("#tiltrow", (e) => !e.hidden), "the tilt switch shows");
    eq(await p1.$eval("#ptilt", (e) => e.checked), true, "tilted by default");
    await p1.click("#ptilt");
    await until(async () => (await sv()).off === true, "the table stops tilting that panel");
    await p1.click("#ptilt");
    await until(async () => (await sv()).off === false, "and tilts it again");
    if (process.env.SHOTS) {
      await p1.screenshot({ path: path.join(process.env.SHOTS, "phone-look.png"), timeout: 10000 }).catch(() => {});
      await p1.click('[data-ptab="art"]'); await p1.waitForTimeout(300);
      await p1.screenshot({ path: path.join(process.env.SHOTS, "phone-art.png"), timeout: 10000 }).catch(() => {});
      await p1.click('[data-ptab="look"]');
    }
    await table.bringToFront();
    await table.click('[data-g="menu"]');
    await table.click("[data-tilt]");
    await table.click(".gm [data-x]");
    await p1.bringToFront();
    await until(() => p1.$eval("#tiltrow", (e) => e.hidden), "the switch hides again when tilt is off");
    // each player's own life number and turn glow, set from their phone
    const slide = (pg, sel, v) => pg.$eval(sel, (e, v) => { e.value = v; e.dispatchEvent(new Event("input", { bubbles: true })); e.dispatchEvent(new Event("change", { bubbles: true })); }, v);
    const lzOf = (pid) => table.$eval('.pinner[data-pid="' + pid + '"]', (e) => e.style.getPropertyValue("--lz"));
    await slide(p1, "#plz", 40);
    await until(async () => (await lzOf(0)) === "0.4", "the phone's slider makes its own life number smaller than the old Smaller");
    eq(await lzOf(1), "1", "other players keep theirs");
    await slide(p1, "#plz", 170);
    await until(async () => (await lzOf(0)) === "1.7", "and larger than the old Big");
    await p1.click('[data-pl2="tz"]');
    await until(() => table.$eval('.pinner[data-pid="0"]', (e) => e.dataset.tz === "lr"), "the phone switches its taps to left and right");
    const lr = await table.$eval('.pinner[data-pid="0"]', (el) => { const pl = el.querySelector(".pzone.plus"), mi = el.querySelector(".pzone.minus"); return pl.offsetHeight > el.clientHeight * 0.9 && mi.offsetHeight > el.clientHeight * 0.9 && Math.abs(pl.offsetWidth - el.clientWidth / 2) < 3 && pl.offsetLeft > mi.offsetLeft; });
    eq(lr, true, "plus is the right half and minus the left half");
    eq(await p1.$eval('[data-pl2="tz"]', (e) => e.checked && e.parentNode.querySelectorAll("i")[1].classList.contains("on")), true, "the phone's switch lights Left & right");
    await p1.click('[data-pl2="tz"]');
    await until(() => table.$eval('.pinner[data-pid="0"]', (e) => e.dataset.tz === "tb"), "and back to top and bottom");
    await slide(p1, "#plz", 100);
    await p1.selectOption("#pgl", "red");
    await until(() => table.$eval('.pinner[data-pid="0"]', (e) => e.dataset.gl === "red" && e.style.getPropertyValue("--glow") === "#ff4d4d"), "the phone picks its own turn glow color");
    await p1.selectOption("#plc", "gold");
    await until(() => table.$eval('.pinner[data-pid="0"]', (e) => e.dataset.lc === "gold"), "and its life number color");
    await p1.selectOption("#pgl", "ember"); await p1.selectOption("#plc", "player");
    await until(async () => (await lzOf(0)) === "1" && (await table.$eval('.pinner[data-pid="0"]', (e) => e.dataset.gl === "ember" && e.dataset.lc === "player")), "and back");
    await p1.click("[data-art-close]");
  });
  await t("table's player menu shows the other arts too", async () => {
    const pr = (set, num, ill) => ({ name: "Solemn Simulacrum", set, set_name: set.toUpperCase() + " set", collector_number: num, released_at: "2020-01-01", illustration_id: ill,
      image_uris: { art_crop: "data:image/gif;base64,R0lGODlhAQABAAAAACw=", small: "", normal: "" }, prices: {} });
    await table.route(/cards\/search/, (r) => r.fulfill({ json: { object: "list", has_more: false, data: [pr("m21", "1", "a"), pr("sld", "3", "b")] } }));
    await table.$eval('[data-menu="0"]', (e) => e.click());
    await until(() => table.$$eval("#partalt .gm-alt", (b) => b.length === 2), "two arts in the menu");
    eq(await table.$eval('#partalt [data-setalt="Solemn Simulacrum@sld/3"]', (e) => e.classList.contains("on")), true, "the phone's pick is marked");
    await table.$eval('#partalt [data-setalt="Solemn Simulacrum@m21/1"]', (e) => e.click());
    await until(() => table.$eval('.pinner[data-pid="0"] .pbg', (e) => e.dataset.art === "Solemn Simulacrum@m21/1"), "new art on the table");
    await until(() => p1.$eval(".me .bg", (e) => e.dataset.art === "Solemn Simulacrum@m21/1"), "and on the phone");
    await until(() => table.$("#pary"), "position slider in the table menu");
    eq(await table.$eval("#pary", (e) => +e.value), 30, "a new art starts near the top again");
    await table.$eval("#pary", (e) => { e.value = 10; e.dispatchEvent(new Event("input", { bubbles: true })); });
    eq(await table.$eval('.pinner[data-pid="0"] .pbg', (e) => e.style.backgroundPosition), "10% 10%", "table slider moves the art");
    await until(() => p1.$eval(".me .bg", (e) => e.style.backgroundPosition === "10% 10%"), "and the phone follows");
    await table.$eval("#gmodal [data-x]", (e) => e.click());
    await table.$eval('[data-g="phones"]', (e) => e.click());   // the phone window was open before; later tests use it
    await p1.click('[data-a="art"]');
    await p1.click("[data-art-clear]");
    await until(() => table.$eval('.pinner[data-pid="0"] .pbg', (e) => e.dataset.art === ""), "art cleared on the table");
    if (await p1.$(".artpick")) throw new Error("picker still open");
  });
  await t("suggestion box before the new rules: clear messages, then it turns on by itself", async () => {
    // The emulator's rules, as in ROOT/firebase, with the suggestions part taken out (as before Jason pastes them).
    const full = JSON.parse(fs.readFileSync(path.join(ROOT, "firebase", "database.rules.json"), "utf8"));
    const old = JSON.parse(JSON.stringify(full)); delete old.rules.ideas;
    const putRules = (r) => new Promise((ok, bad) => {
      const body = JSON.stringify(r);
      const q = http.request({ host: "127.0.0.1", port: 9000, method: "PUT", path: "/.settings/rules.json?ns=demo-mtg-default-rtdb", headers: { Authorization: "Bearer owner", "content-type": "application/json", "content-length": Buffer.byteLength(body) } },
        (res) => { res.resume(); res.on("end", () => (res.statusCode === 200 ? ok() : bad(new Error("rules PUT " + res.statusCode)))); });
      q.on("error", bad); q.end(body);
    });
    await putRules(old);
    try {
      await table.reload(); await table.waitForFunction(() => window.MTGSME && window.MTGPlay, null, { timeout: 60000 }); await table.click('nav.tabbar [data-tab="play"]'); await table.click('[data-p="resume"]'); await table.waitForSelector("#game .pinner"); await until(() => table.$eval('[data-badges="1"]', (e) => e.textContent.includes("📱")), "phones back on the table", 30000);
      await p2.bringToFront();
      await p2.fill("#ideatext", "Rules test");
      await p2.click("#ideasend");
      await until(() => p2.$eval("#ideamsg", (e) => e.textContent.includes("aren't switched on")), "phone explains suggestions are off");
      eq(await p2.$eval("#ideatext", (e) => e.value), "Rules test", "text kept");
      await table.$eval('[data-g="phones"]', (e) => e.click());
      await until(() => table.$eval("#gmodal", (e) => e.textContent.includes("Suggestions are off")), "table says suggestions are off");
      await table.$eval("#gmodal [data-x]", (e) => e.click());
    } finally { await putRules(full); }
    await p2.click("#ideasend");
    await until(() => p2.$eval("#ideamsg", (e) => e.textContent.includes("Sent")), "phone sends once the rules are back");
    await until(() => table.evaluate(() => (JSON.parse(localStorage.getItem("play-ideas-v1") || "[]")).some((x) => x.text === "Rules test")), "table picks it up with no reload", 30000);
    await table.evaluate(() => localStorage.setItem("play-ideas-v1", "[]"));
    await table.reload(); await table.waitForFunction(() => window.MTGSME && window.MTGPlay, null, { timeout: 60000 }); await table.click('nav.tabbar [data-tab="play"]'); await table.click('[data-p="resume"]'); await table.waitForSelector("#game .pinner"); await until(() => table.$eval('[data-badges="1"]', (e) => e.textContent.includes("📱")), "phones back on the table", 30000);
    await table.$eval('[data-g="phones"]', (e) => e.click());   // later tests use the phone window
  });
  await t("suggestion box: a phone sends an idea and the table keeps it", async () => {
    await p2.bringToFront();
    eq(await p2.$eval("#ideabox", (e) => e.hidden), false, "box shows under the remote");
    eq(await p2.$eval("#ideasend", (e) => e.disabled), true, "Send waits for some text");
    const pushes = [];
    await p2.route(/ntfy\.test/, async (r) => { pushes.push({ url: r.request().url(), body: r.request().postData(), method: r.request().method() }); await r.fulfill({ status: 200, body: "{}", headers: { "access-control-allow-origin": "*" } }); });
    await p2.fill("#ideatext", "Add a <b>dark</b> mode");
    await p2.click("#ideasend");
    await until(() => p2.$eval("#ideamsg", (e) => e.textContent.includes("Sent")), "phone says it sent");
    eq(await p2.$eval("#ideatext", (e) => e.value), "", "box cleared");
    await until(() => pushes.length === 1, "one phone notification sent");
    eq(pushes[0].method + " " + pushes[0].body, "POST Add a <b>dark</b> mode", "notification carries the text");
    eq(decodeURIComponent(pushes[0].url.split("title=")[1]), "Magic suggestion from Player 2", "and who sent it");
    await until(async () => { const j = await (await fetch("http://127.0.0.1:9000/suggestions.json?ns=demo-mtg-default-rtdb")).json(); return j && Object.values(j).some((v) => v.text === "Add a <b>dark</b> mode" && !v.uid && !v.code && v.t > 0); }, "a public copy with no room code or device id");
    await until(() => table.evaluate(() => (JSON.parse(localStorage.getItem("play-ideas-v1") || "[]")).length === 1), "kept on the table", 30000);
    eq(await table.$("[data-ideas]"), null, "no suggestion box in the table's menu");
    eq(await p1.$("#admin"), null, "no admin section before the table picks an admin");
    // the table marks Jason's phone as admin, and that phone gets the suggestion box
    await table.evaluate(() => { const m = document.querySelector("#gmodal"); if (m) m.innerHTML = ""; });
    await table.$eval('[data-g="phones"]', (e) => e.click());
    await table.evaluate(() => [...document.querySelectorAll("#gmodal .gm-seat")].find((r) => r.textContent.includes("Jason")).querySelector("[data-radmin]").click());
    await until(() => table.$eval("#gmodal", (e) => e.textContent.includes("★ Admin")), "the table shows Jason's phone as admin");
    await p1.bringToFront();
    await until(() => p1.$eval("#admin", (e) => e.textContent.includes("Add a <b>dark</b> mode")), "the admin phone shows the suggestion as plain text");
    eq(await p1.$eval("#admin .idea b", (e) => e.textContent), "Player 2", "with who sent it");
    eq(await p2.$("#admin"), null, "other phones don't get it");
    await p1.click("#admin [data-idel]");
    await until(() => table.evaluate(() => JSON.parse(localStorage.getItem("play-ideas-v1")).length === 0), "deleting on the admin phone removes it from the table");
    await until(() => p1.$eval("#admin", (e) => e.textContent.includes("No suggestions yet")), "and from the phone");
    // the admin phone locks and unlocks joining
    await p1.click("#admjoin");
    await until(() => table.$eval("#gmodal", (e) => e.textContent.includes("Joining is locked")), "the admin phone locks joining");
    await p1.click("#admjoin");
    await until(() => table.$eval("#gmodal", (e) => e.textContent.includes("New phones can join")), "and opens it again");
    await table.$eval("#gmodal [data-x]", (e) => e.click());
    await table.$eval('[data-g="phones"]', (e) => e.click());   // later tests use the phone window
  });
  await t("phone dice roll on the table, and phones show the game log", async () => {
    await p2.bringToFront();
    await p2.click('[data-roll="20"]');
    await until(() => table.$('.pinner[data-pid="1"] .proll'), "the roll shows on that player's panel on the table");
    const v = await table.$eval('.pinner[data-pid="1"] .proll', (e) => e.textContent);
    if (!/^d20([1-9]|1[0-9]|20)$/.test(v)) throw new Error("not a d20 result: " + v);
    const want = "Player 2 rolled a d20: " + v.slice(3);
    await until(async () => (await p1.$eval("#rollres", (e) => e.textContent)) === want, "every phone sees the same result");
    await p2.waitForTimeout(1600);
    await p2.click('[data-roll="p"]');
    await until(() => p2.$eval("#rollres", (e) => e.textContent.startsWith("Player 2 used the Randomizer: ")), "the Randomizer picks a player");
    await p1.bringToFront();
    await p1.click("#glog summary");
    await until(() => p1.$eval("#logbody", (e) => e.querySelectorAll(".lge").length > 0), "the game log opens with entries");
    await p1.click('.liferow [data-d="-1"]');
    await until(() => p1.$eval("#logbody .lge", (e) => e.textContent.startsWith("Jason life −1") || e.textContent.startsWith("Jason life -1")), "a new life change shows at the top");
    eq(await p1.$eval("#glog", (e) => e.open), true, "the log stays open");
    if (process.env.SHOTS) await p1.screenshot({ path: path.join(process.env.SHOTS, "phone-full.png"), fullPage: true, timeout: 10000 }).catch(() => {});
  });
  await t("move players: drag one onto another, or tap two, to swap seats and turns", async () => {
    await table.evaluate(() => { const m = document.querySelector("#gmodal"); if (m) m.innerHTML = ""; });
    const order = () => table.evaluate(() => JSON.parse(localStorage.getItem("game-v1")).players.map((p) => p.id).join(","));
    const before = await order();
    await table.$eval('[data-g="menu"]', (e) => e.click());
    await table.$eval("[data-arrange]", (e) => e.click());
    await until(() => table.$("#game.arranging .garrange"), "seat moving shows its note");
    const box = async (pid) => { const b = await (await table.$('.pinner[data-pid="' + pid + '"]')).boundingBox(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; };
    const life0 = await tlife(0);
    const a = await box(0), b = await box(1);
    await table.mouse.move(a.x, a.y); await table.mouse.down();
    await table.mouse.move((a.x + b.x) / 2, (a.y + b.y) / 2, { steps: 4 });
    await table.mouse.move(b.x, b.y, { steps: 4 });
    await until(() => table.$('.pinner[data-pid="1"].droptarget'), "the panel under the finger lights up");
    await table.mouse.up();
    const ids = before.split(",");
    [ids[0], ids[1]] = [ids[1], ids[0]];
    await until(async () => (await order()) === ids.join(","), "players 1 and 2 swapped by dragging");
    eq(await tlife(0), life0, "a drag doesn't change anyone's life");
    // tap, then tap another
    const c = await box(0), d = await box(2);
    await table.mouse.click(c.x, c.y);
    await until(() => table.$('.pinner[data-pid="0"].picked'), "first tap picks a player");
    await table.mouse.click(d.x, d.y);
    const i0 = ids.indexOf("0"), i2 = ids.indexOf("2"); [ids[i0], ids[i2]] = [ids[i2], ids[i0]];
    await until(async () => (await order()) === ids.join(","), "two taps swap them");
    eq(await tlife(0), life0, "taps in seat moving don't change life");
    // put the seats back as they were, for the tests after this one
    for (let n = 0; n < 6 && (await order()) !== before; n++) {
      const now = (await order()).split(","), want = before.split(","), i = now.findIndex((x, k) => x !== want[k]);
      const e1 = await box(now[i]), e2 = await box(want[i]);
      await table.mouse.click(e1.x, e1.y); await until(() => table.$('.pinner[data-pid="' + now[i] + '"].picked'), "pick");
      await table.mouse.click(e2.x, e2.y); await until(async () => (await order()).split(",")[i] === want[i], "swap back");
    }
    eq(await order(), before, "seats back as before");
    await table.$eval("[data-arrange-done]", (e) => e.click());
    eq(await table.$("#game.arranging"), null, "Done ends seat moving");
    await p1.bringToFront();
    await until(() => p1.$eval(".me", (e) => !!e), "phone still on its player");
    const l = await tlife(0);
    await p1.click('.lb[data-d="-1"]');
    await until(async () => (await tlife(0)) === l - 1, "phone still changes the same player after the move");
    await table.$eval('[data-g="phones"]', (e) => e.click());   // later tests use the phone window
  });
  await t("table frees a seat and the phone is asked to pick again", async () => {
    await p2.click('[data-a="art"]');   // a search window open on the phone closes with the seat
    await table.click('[data-rfree="1"]');
    await until(() => p2.$(".seat"), "seat list on phone 2");
    if (await p2.$(".artpick")) throw new Error("background search still open on the seat list");
    await until(() => p2.$eval(".err", (e) => e.textContent.includes("freed")), "freed message");
    await p2.click('.seat[data-seat="2"]');
    await until(() => p2.$("#life"), "phone 2 on player 3");
  });
  await t("locked room keeps new phones out", async () => {
    await table.click("[data-ropen]");
    await until(() => table.$eval("[data-ropen]", (e) => e.textContent.includes("locked")), "locked");
    await p3.goto(base + "remote.html#" + code);
    await until(() => p3.$eval(".err", (e) => e.textContent.includes("No open game")), "refused");
  });
  await t("table reload keeps the same room and phones keep working", async () => {
    await table.reload();
    await table.waitForFunction(() => window.MTGSME && window.MTGPlay, null, { timeout: 60000 });
    await table.click('nav.tabbar [data-tab="play"]');
    await table.click('[data-p="resume"]');
    await table.waitForSelector("#game .pinner");
    await until(() => table.$eval('[data-badges="0"]', (e) => e.textContent.includes("📱")), "badge after reload");
    const before = await tlife(0);
    await p1.click('.lb[data-d="-1"]');
    await until(async () => (await tlife(0)) === before - 1, "change after reload");
    await table.click('[data-g="phones"]');
    eq(await until(() => table.$eval(".gm-code", (e) => e.textContent).catch(() => "")), code, "same code");
  });
  await t("restart keeps phones on their players", async () => {
    await table.click(".gm [data-x]");
    await table.click('[data-g="menu"]');
    table._answer = undefined;
    await table.click("[data-restart]");
    await until(async () => (await tlife(0)) === 40, "restarted");
    await until(async () => (await p1.$eval("#life", (e) => e.textContent).catch(() => "")) === "40", "phone 1 reset");
    eq(await p1.$eval(".name", (e) => e.textContent.trim()), "Jason ✎", "phone 1 still Jason");
  });
  await t("phone taps its own player again without an error", async () => {
    await p1.click('[data-a="seats"]');
    await until(() => p1.$('.seat.mine'), "seat list on phone 1");
    await p1.click('.seat[data-seat="0"]');
    await until(() => p1.$("#life"), "back to controls");
    eq(await p1.$(".err"), null, "no error");
  });
  await t("after a reload, a smaller new game frees the dropped player's phone", async () => {
    await table.reload();
    await table.waitForFunction(() => window.MTGSME && window.MTGPlay, null, { timeout: 60000 });
    await table.click('nav.tabbar [data-tab="play"]');
    await table.click('[data-p="count"][data-v="2"]');
    await table.click('[data-p="start"]');
    await table.waitForSelector("#game .pinner");
    await until(() => p2.$eval(".err", (e) => e.textContent.includes("freed")), "phone 2 freed");
    eq(await p1.$eval(".name", (e) => e.textContent.trim()), "Jason ✎", "phone 1 still Jason");
    const before = await tlife(0);
    await p1.click('.lb[data-d="1"]');
    await until(async () => (await tlife(0)) === before + 1, "phone 1 still works");
    eq(await table.evaluate(() => (JSON.parse(localStorage.getItem("game-v1")).deals || []).length), 0, "the new game has no deals");
    await until(async () => !(await p1.$(".deal.open")) && !(await p1.$(".dcue")), "phone 1 shows no open deal from the old game");
  });
  await t("stopping disconnects the phones", async () => {
    await table.click('[data-g="phones"]');
    await until(() => table.$("[data-rstop]"), "stop button");
    await table.click("[data-rstop]");
    await until(() => p1.$eval(".err", (e) => e.textContent.includes("ended")), "phone 1 told");
    await until(() => p2.$eval(".err", (e) => e.textContent.includes("ended")), "phone 2 told");
    await until(() => table.$("[data-rstart]"), "start button again");
  });
  await t("after a reload, ending the game disconnects the phones", async () => {
    await table.click("[data-rstart]");
    const c2 = await until(() => table.$eval(".gm-code", (e) => e.textContent).catch(() => ""), "new code");
    await p1.fill("#code", c2);   // phone 1 is back on the join screen
    await p1.click('[data-a="join"]');
    await until(() => p1.$(".seat"), "seats");
    await p1.click('.seat[data-seat="0"]');
    await until(() => p1.$("#life"), "phone 1 controls");
    await table.reload();
    await table.waitForFunction(() => window.MTGSME && window.MTGPlay, null, { timeout: 60000 });
    await table.click('nav.tabbar [data-tab="play"]');
    await table.click('[data-p="discard"]');
    await until(() => p1.$eval(".err", (e) => e.textContent.includes("ended")), "phone 1 told");
  });
  await t("no page errors", async () => { if (errors.length) throw new Error(errors.join(" | ")); });

  // Turning the table sideways, with iPad Safari's habit of reporting the old width and height
  // at the first resize: every panel's name and commander damage tiles must end up inside it.
  await t("turned screen keeps every label inside its panel", async () => {
    const tv = await device(820, 1180);
    try {
      await tv.goto(base + "index.html");
      await tv.waitForFunction(() => window.MTGPlay, null, { timeout: 60000 });
      await tv.click('nav.tabbar [data-tab="play"]');
      await tv.click('[data-p="count"][data-v="4"]');
      await tv.click('[data-p="start"]');
      await tv.waitForSelector("#game .pinner");
      const inside = () => tv.$$eval("#game .pcell", (cs) => cs.every((c) => {
        const r = c.getBoundingClientRect();
        return [".pname", ".ptiles"].every((sel) => {
          const n = c.querySelector(sel).getBoundingClientRect();
          return n.width > 0 && n.left >= r.left - 1 && n.right <= r.right + 1 && n.top >= r.top - 1 && n.bottom <= r.bottom + 1;
        });
      }));
      if (!(await inside())) throw new Error("labels outside their panels before turning");
      // keep reporting the portrait size while the window turns, then put the real values back without another event
      await tv.evaluate(() => {
        const w = innerWidth, h = innerHeight;
        window.__real = ["innerWidth", "innerHeight"].map((k) => [k, Object.getOwnPropertyDescriptor(window, k)]);
        Object.defineProperty(window, "innerWidth", { configurable: true, get: () => w });
        Object.defineProperty(window, "innerHeight", { configurable: true, get: () => h });
      });
      await tv.setViewportSize({ width: 1180, height: 820 });
      await tv.waitForTimeout(100);
      await tv.evaluate(() => window.__real.forEach(([k, d]) => { if (d) Object.defineProperty(window, k, d); else delete window[k]; }));
      eq(await tv.evaluate(() => innerWidth), 1180, "real width back");
      await until(async () => (await tv.$$eval("#game .pcell", (cs) => cs.map((c) => c.dataset.rot).join())) === "180,180,0,0" && (await inside()), "panels laid out for the turned screen", 5000);
      // a menu left open through a turn still works
      await tv.click('[data-g="menu"]');
      await tv.setViewportSize({ width: 820, height: 1180 });
      await until(async () => (await tv.$$eval("#game .pcell", (cs) => cs.map((c) => c.dataset.rot).join())) === "90,-90,-90,90", "portrait again", 5000);
      // TV setting: every panel upright, in both shapes, and the menu keeps working
      await tv.click("button[data-screen]");
      await until(async () => (await tv.$$eval("#game .pcell", (cs) => cs.map((c) => c.dataset.rot).join())) === "0,0,0,0", "upright in portrait", 5000);
      await until(() => tv.$eval("button[data-screen]", (e) => e.getAttribute("aria-checked") === "true"), "the Showing on switch shows TV", 5000);
      await tv.setViewportSize({ width: 1180, height: 820 });
      await until(async () => (await tv.$$eval("#game .pcell", (cs) => cs.map((c) => c.dataset.rot).join())) === "0,0,0,0" && (await inside()), "upright in landscape", 5000);
      // 3D art: two depth layers copy the panel's picture and drift; the toggle turns them off
      await tv.evaluate(() => {
        const c = document.createElement("canvas"); c.width = 320; c.height = 240; const x = c.getContext("2d");
        const g = x.createRadialGradient(160, 110, 10, 160, 120, 200); g.addColorStop(0, "#ffd36b"); g.addColorStop(0.35, "#c0392b"); g.addColorStop(1, "#1b2a4a");
        x.fillStyle = g; x.fillRect(0, 0, 320, 240); x.fillStyle = "#222"; x.beginPath(); x.arc(160, 115, 45, 0, 7); x.fill();
        document.querySelectorAll("#game .pbg").forEach((el) => { el.style.backgroundImage = 'url("' + c.toDataURL() + '")'; });
      });
      const depth = () => tv.$eval("#game .pbg", (el) => { const n = el.querySelector(".pdep.near"); const c = getComputedStyle(n); return c.display === "block" && c.backgroundImage === getComputedStyle(el).backgroundImage && c.animationName === "dnear"; });
      await until(depth, "the art has its depth layers on the TV", 5000);
      await tv.click("button[data-depth]");
      await until(async () => !(await depth()), "3D art turns off", 5000);
      await tv.click("button[data-depth]");
      await until(depth, "and back on", 5000);
      // turn glow and life numbers are each player's own now, set here from that player's panel menu
      await tv.click(".gm [data-x]");
      const apid = await tv.$eval(".pinner.active", (e) => e.dataset.pid);
      await tv.$eval('[data-menu="' + apid + '"]', (e) => e.click());
      const pl = (k, v) => tv.selectOption('#gmodal select[data-plook="' + k + '"]', v);
      await pl("gl", "red");
      await until(() => tv.$eval(".pinner.active", (e) => e.dataset.gl === "red" && getComputedStyle(e).boxShadow.includes("255, 77, 77")), "red turn glow", 5000);
      eq(await tv.$eval(".pinner.active", (e) => getComputedStyle(e, "::before").boxShadow.includes("255, 77, 77") && getComputedStyle(e, "::before").zIndex === "1"), true, "turn ring sits above the background art");
      await pl("gl", "off");
      await until(() => tv.$eval(".pinner.active", (e) => getComputedStyle(e).boxShadow === "none"), "glow off", 5000);
      await pl("gl", "ember");
      const life = () => tv.$eval(".pinner.active .plife", (e) => { const c = getComputedStyle(e); return { size: parseFloat(c.fontSize), color: c.color }; });
      const small = await life();
      eq(small.color === "rgb(255, 255, 255)", false, "life number takes the player's color");
      const lzs = (v) => tv.$eval("#plz", (e, v) => { e.value = v; e.dispatchEvent(new Event("input", { bubbles: true })); e.dispatchEvent(new Event("change", { bubbles: true })); }, v);
      await lzs(40);
      await until(async () => (await life()).size < small.size * 0.6, "the slider makes the life number much smaller", 5000);
      await lzs(170);
      await until(async () => (await life()).size > small.size, "Big makes the life number larger", 5000);
      await pl("lc", "white");
      await until(async () => (await life()).color === "rgb(255, 255, 255)", "White makes it white", 5000);
      await lzs(100); await pl("lc", "player");
      const below = () => tv.$eval(".pinner.active", (el) => el.querySelector(".plife").getBoundingClientRect().top - el.querySelector(".pname").getBoundingClientRect().bottom);
      await tv.click("#gmodal [data-plp]");
      await until(async () => { const g = await below(); return g >= 0 && g < 20; }, "life sits just under the name banner", 5000);
      await tv.click("#gmodal [data-plp]");
      await until(() => tv.$eval(".pinner.active", (e) => e.dataset.lp === "middle"), "the switch puts it back in the middle", 5000);
      await tv.click(".gm [data-x]");
      await tv.click('[data-g="menu"]');
      await tv.click("button[data-screen]");
      await until(async () => (await tv.$$eval("#game .pcell", (cs) => cs.map((c) => c.dataset.rot).join())) === "180,180,0,0", "facing seats again", 5000);
    } finally { await tv.context().close(); }
  });

  await Promise.all(browsers.map((b) => b.close())); server.close();
  console.log("e2e: " + pass + " passed, " + fail + " failed");
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.log("e2e crashed: " + e.stack); process.exit(1); });
