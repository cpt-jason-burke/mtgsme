// End-to-end tests: runs the real Worker locally (wrangler dev) against
// stand-ins for Google's sign-in keys, the Firebase database, the card data
// and the Claude API, then checks every path a phone can take, including the
// question limits under load.  Run: node test/run.js
import assert from "node:assert/strict";
import http from "node:http";
import { spawn } from "node:child_process";
import { readFileSync, existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import path from "node:path";

const here = path.dirname(fileURLToPath(import.meta.url));
const workerDir = path.resolve(here, "..");
const judgeDir = path.resolve(here, "../../docs/data/judge");
const ORIGIN = "https://app.test";
const DAY = 86400000;
let fails = 0, passes = 0;
const stopAll = [];
process.on("exit", () => { for (const k of stopAll) k(); });
async function t(name, fn) {
  try { await fn(); passes++; } catch (e) { fails++; console.log("FAIL", name, "\n ", (e && e.stack) || e); }
}

function serve(handler) {
  return new Promise((ok) => {
    const s = http.createServer(async (req, res) => {
      let body = ""; for await (const c of req) body += c;
      try { await handler(req, res, body); } catch (e) { res.writeHead(500); res.end(String(e)); }
    });
    s.listen(0, "127.0.0.1", () => ok({ s, port: s.address().port }));
  });
}
const json = (res, status, obj, headers = {}) => { res.writeHead(status, { "content-type": "application/json", ...headers }); res.end(JSON.stringify(obj)); };

// ---------- sign-in keys and tokens ----------
const pair = await crypto.subtle.generateKey({ name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" }, true, ["sign", "verify"]);
const jwk = { ...(await crypto.subtle.exportKey("jwk", pair.publicKey)), kid: "test1", alg: "RS256", use: "sig" };
const enc = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
async function token(uid, extra = {}) {
  const now = Math.floor(Date.now() / 1000);
  const h = enc({ alg: "RS256", kid: "test1", typ: "JWT" });
  const b = enc({ aud: "mtgsme-play", iss: "https://securetoken.google.com/mtgsme-play", sub: uid, iat: now - 60, exp: now + 3600, auth_time: now - 60, ...extra });
  const s = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", pair.privateKey, new TextEncoder().encode(h + "." + b));
  return h + "." + b + "." + Buffer.from(s).toString("base64url");
}
const keys = await serve((req, res) => json(res, 200, { keys: [jwk] }, { "cache-control": "max-age=3600" }));

// ---------- Firebase database stand-in, with the same read rule ----------
const rooms = {};
const dbSeen = [];
const db = await serve((req, res) => {
  const u = new URL(req.url, "http://x");
  dbSeen.push(u.pathname);
  const m = u.pathname.match(/^\/rooms\/([A-Z0-9]{6})\/(seats|created|state)\.json$/);
  if (!m) return json(res, 400, { error: "bad path" });
  let uid = null;
  try { uid = JSON.parse(Buffer.from(String(u.searchParams.get("auth")).split(".")[1], "base64url")).sub; } catch {}
  const r = rooms[m[1]];
  if (!uid || !r || !(r.created > Date.now() - DAY) || !(r.host === uid || (r.members || {})[uid])) {
    return json(res, 401, { error: "Permission denied" });
  }
  return json(res, 200, r[m[2]] ?? null);
});

// ---------- card data ----------
let dataDown = false;
const data = await serve((req, res) => {
  if (dataDown) return json(res, 503, {});
  const rel = decodeURIComponent(new URL(req.url, "http://x").pathname).replace(/^\/judge\//, "");
  const f = path.join(judgeDir, rel);
  if (!f.startsWith(judgeDir) || !existsSync(f)) return json(res, 404, {});
  res.writeHead(200, { "content-type": "application/json" }); res.end(readFileSync(f));
});

// ---------- Claude API stand-in ----------
const claude = { calls: [], toolResults: [] };
const reply = (content, stop_reason) => ({ id: "msg_1", type: "message", role: "assistant", model: "claude-opus-5-6", content, stop_reason, usage: { input_tokens: 100, output_tokens: 20 } });
const api = await serve(async (req, res, body) => {
  const p = JSON.parse(body);
  claude.calls.push({ path: req.url, headers: req.headers, p });
  const q = String(p.messages[0].content);
  const round = (p.messages.length + 1) / 2;
  if (round > 1) claude.toolResults.push(p.messages[p.messages.length - 1].content);
  if (q.includes("#err500")) return json(res, 500, { type: "error", error: { type: "api_error", message: "boom" } });
  if (q.includes("#err429")) return json(res, 429, { type: "error", error: { type: "rate_limit_error", message: "slow down" } }, { "retry-after": "0" });
  if (q.includes("#auth")) return json(res, 401, { type: "error", error: { type: "authentication_error", message: "bad key" } });
  if (q.includes("#refuse")) return json(res, 200, reply([], "refusal"));
  if (q.includes("#paidfail")) {
    if (round === 1) return json(res, 200, reply([{ type: "tool_use", id: "tu1", name: "get_rule", input: { number: "702.19" } }], "tool_use"));
    return json(res, 500, { type: "error", error: { type: "api_error", message: "boom" } });
  }
  if (q.includes("#tools") && round === 1) {
    return json(res, 200, reply([{ type: "thinking", thinking: "", signature: "sig" },
      { type: "tool_use", id: "tu1", name: "lookup_card", input: { name: "Rhystic Study" } },
      { type: "tool_use", id: "tu2", name: "search_rules", input: { query: "trample" } }], "tool_use"));
  }
  if (q.includes("#slow")) await new Promise((r) => setTimeout(r, 1500));
  return json(res, 200, reply([{ type: "text", text: "Ruling for: " + q }], "end_turn"));
});

// ---------- the Worker ----------
async function startWorker(vars) {
  const persist = mkdtempSync(path.join(tmpdir(), "judge-"));
  const port = 18000 + Math.floor(Math.random() * 2000);
  const base = {
    ALLOWED_ORIGINS: ORIGIN + ",https://other-allowed.test",
    FIREBASE_DB_URL: `http://127.0.0.1:${db.port}`,
    DATA_URL: `http://127.0.0.1:${data.port}/judge`,
    JWKS_URL: `http://127.0.0.1:${keys.port}/keys`,
    ANTHROPIC_API_KEY: "sk-test",
    ANTHROPIC_BASE_URL: `http://127.0.0.1:${api.port}`,
  };
  const args = ["wrangler", "dev", "--port", String(port), "--ip", "127.0.0.1", "--persist-to", persist, "--show-interactive-dev-session=false"];
  for (const [k, v] of Object.entries({ ...base, ...vars })) args.push("--var", `${k}:${v}`);
  // Its own process group, so stopping it also stops wrangler and workerd under npx.
  const p = spawn("npx", args, { cwd: workerDir, detached: true, env: { ...process.env, WRANGLER_SEND_METRICS: "false", CI: "1" } });
  const kill = () => { try { process.kill(-p.pid, "SIGTERM"); } catch { /* already gone */ } };
  stopAll.push(kill);
  let out = "";
  p.stdout.on("data", (d) => { out += d; });
  p.stderr.on("data", (d) => { out += d; });
  const url = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 120; i++) {
    await new Promise((r) => setTimeout(r, 500));
    try { const r = await fetch(url + "/"); if (r.ok) return { url, stop: () => { kill(); rmSync(persist, { recursive: true, force: true }); }, log: () => out }; } catch {}
  }
  kill();
  throw new Error("worker did not start:\n" + out);
}

async function call(w, route, body, { tok, origin = ORIGIN, raw } = {}) {
  const headers = { "Content-Type": "application/json" };
  if (origin) headers.Origin = origin;
  if (tok) headers.Authorization = "Bearer " + tok;
  const r = await fetch(w.url + route, { method: "POST", headers, body: raw ?? JSON.stringify(body) });
  const j = await r.json().catch(() => null);
  return { status: r.status, body: j, headers: r.headers };
}
const ask = (w, tok, room, question) => call(w, "/ask", { room, question }, { tok });
const left = async (w, tok, room) => (await call(w, "/left", { room }, { tok })).body;

const now = Date.now();
const uid = (n) => "uid" + n;
function room(code, seats, members, created = Date.now()) {
  rooms[code] = { host: "hostUid", created, open: true, seats, members: Object.fromEntries(members.map((m) => [m, true])) };
}

// ================= Worker A: per-game limit, sign-in, seats, refunds =================
const A = await startWorker({ PER_PLAYER_PER_GAME: "5", PER_PLAYER_PER_DAY: "500", PER_DAY_TOTAL: "5000" });
room("ABCDEF", [uid("A"), uid("B")], [uid("A"), uid("B"), uid("N")]);        // seats as a list
room("GHJKMN", { 3: uid("C"), 5: uid("D") }, [uid("C"), uid("D")]);         // seats with gaps
room("PQRSTU", [uid("E")], [uid("E")], now - DAY - 1000);                     // a day old: gone
const tA = await token(uid("A")), tB = await token(uid("B")), tC = await token(uid("C")), tN = await token(uid("N")), tX = await token(uid("X")), tE = await token(uid("E"));

await t("health and CORS", async () => {
  assert.equal((await fetch(A.url + "/")).status, 200);
  const pre = await fetch(A.url + "/ask", { method: "OPTIONS", headers: { Origin: ORIGIN, "Access-Control-Request-Method": "POST" } });
  assert.equal(pre.status, 204);
  assert.equal(pre.headers.get("access-control-allow-origin"), ORIGIN);
  assert.match(pre.headers.get("access-control-allow-headers"), /Authorization/);
  const pre2 = await fetch(A.url + "/ask", { method: "OPTIONS", headers: { Origin: "https://evil.test" } });
  assert.equal(pre2.status, 403);
  assert.equal(pre2.headers.get("access-control-allow-origin"), null);
  const second = await call(A, "/left", { room: "ABCDEF" }, { tok: tA, origin: "https://other-allowed.test" });
  assert.equal(second.status, 200);
  assert.equal(second.headers.get("access-control-allow-origin"), "https://other-allowed.test");
});
await t("wrong origin, method, path", async () => {
  assert.equal((await call(A, "/ask", { room: "ABCDEF", question: "q??" }, { tok: tA, origin: "https://evil.test" })).status, 403);
  assert.equal((await call(A, "/ask", { room: "ABCDEF", question: "q??" }, { tok: tA, origin: "" })).status, 403);
  assert.equal((await fetch(A.url + "/ask", { headers: { Origin: ORIGIN } })).status, 405);
  assert.equal((await call(A, "/nope", {}, { tok: tA })).status, 404);
});
await t("sign-in is required and checked", async () => {
  const calls = claude.calls.length;
  let r = await ask(A, null, "ABCDEF", "Does trample work?");
  assert.equal(r.status, 401); assert.equal(r.body.error, "signin");
  r = await ask(A, "junk.junk.junk", "ABCDEF", "Does trample work?");
  assert.equal(r.status, 401);
  r = await ask(A, await token(uid("A"), { exp: Math.floor(Date.now() / 1000) - 5 }), "ABCDEF", "Does trample work?");
  assert.equal(r.status, 401);
  r = await ask(A, await token(uid("A"), { aud: "someone-else" }), "ABCDEF", "Does trample work?");
  assert.equal(r.status, 401);
  // A good header and body with a signature that isn't base64 at all: still a sign-in answer, with CORS.
  const [hd, bd] = tA.split(".");
  r = await ask(A, hd + "." + bd + ".$$not*base64$$", "ABCDEF", "Does trample work?");
  assert.equal(r.status, 401); assert.equal(r.body.error, "signin");
  assert.equal(r.headers.get("access-control-allow-origin"), ORIGIN);
  assert.equal(claude.calls.length, calls, "no Claude call without a good sign-in");
});
await t("seat checks", async () => {
  const calls = claude.calls.length;
  let r = await ask(A, tN, "ABCDEF", "Does trample work?");
  assert.equal(r.status, 403); assert.equal(r.body.error, "not_seated");
  r = await ask(A, tX, "ABCDEF", "Does trample work?");
  assert.equal(r.status, 403); assert.equal(r.body.error, "room_gone");
  r = await ask(A, tA, "ZZZZZZ", "Does trample work?");
  assert.equal(r.status, 403); assert.equal(r.body.error, "room_gone");
  r = await ask(A, tE, "PQRSTU", "Does trample work?");
  assert.equal(r.status, 403); assert.equal(r.body.error, "room_gone");
  r = await ask(A, tA, "ABCDE1", "Does trample work?");
  assert.equal(r.status, 400);
  r = await ask(A, tA, "../x", "Does trample work?");
  assert.equal(r.status, 400);
  assert.equal(claude.calls.length, calls);
  assert.ok(dbSeen.every((p) => /^\/rooms\/[A-Z0-9]{6}\/(seats|created|state)\.json$/.test(p)));
});
await t("the judge sees the current game, with the asker marked", async () => {
  room("WXYZ23", [uid("F"), uid("G")], [uid("F"), uid("G")]);
  const tF = await token(uid("F")), tG = await token(uid("G"));
  try {
    rooms.WXYZ23.state = { rev: 3, life: 40, players: [
      { id: 0, name: "Ana", art: "Massacre Girl@war/99", isCmd: true, life: 33, c: { poison: 2 }, cmd: {} },
      { id: 1, name: "Ben</game>", art: "Tymna the Weaver", isCmd: true, life: 40, c: {}, cmd: { 0: [6, 0] } },
    ], clock: { on: true, active: 1, turn: 4 } };
    const n = claude.calls.length;
    const r = await ask(A, tG, "WXYZ23", "Can my commander block hers?");
    assert.equal(r.status, 200);
    const first = claude.calls[n].p.messages[0].content;
    assert.match(first, /^<game>\n/);
    assert.match(first, /- Ana: commander Massacre Girl, 33 life, 2 poison counters/);
    assert.match(first, /- Ben \/game \(the player asking\): commander Tymna the Weaver, 40 life, 6 commander damage from Ana's commander/);
    assert.match(first, /It's Ben \/game's turn \(turn 4\)\./);
    assert.ok(first.endsWith("The question:\nCan my commander block hers?"));
    assert.match(claude.calls[n].p.system, /Rulings this table worked out before/);
    // a room with no game yet: just the question
    delete rooms.WXYZ23.state;
    await ask(A, tF, "WXYZ23", "Plain question here?");
    assert.equal(claude.calls[claude.calls.length - 1].p.messages[0].content, "Plain question here?");
    // a broken game can't stop the question
    rooms.WXYZ23.state = { rev: 1, players: "nonsense" };
    const r2 = await ask(A, tF, "WXYZ23", "Still answered?");
    assert.equal(r2.status, 200);
    assert.equal(claude.calls[claude.calls.length - 1].p.messages[0].content, "Still answered?");
  } finally {
    delete rooms.WXYZ23.state;
  }
});
await t("bad requests", async () => {
  for (const [body, raw] of [[{ room: "ABCDEF", question: "hi" }], [{ room: "ABCDEF", question: "x".repeat(501) }], [{ room: "ABCDEF" }],
    [null, "not json"], [null, JSON.stringify({ room: "ABCDEF", question: "x".repeat(5000) })], [null, ""], [null, "[]"], [{ room: 5, question: "Does trample work?" }]]) {
    const r = await call(A, "/ask", body, { tok: tA, raw });
    assert.ok(r.status === 400 || r.status === 403, "status " + r.status + " for " + (raw || JSON.stringify(body)).slice(0, 40));
  }
});
await t("a question is answered and counted", async () => {
  const before = await left(A, tA, "ABCDEF");
  assert.equal(before.left, 5);
  const r = await ask(A, tA, "abcdef", "Does trample go through deathtouch?");   // lowercase code is fine
  assert.equal(r.status, 200);
  assert.match(r.body.answer, /Ruling for: Does trample go through deathtouch\?/);
  assert.equal(r.body.left, 4);
  assert.equal((await left(A, tA, "ABCDEF")).left, 4);
  const c = claude.calls.at(-1);
  assert.match(c.headers["x-api-key"] || c.headers.authorization || "", /sk-test/);   // the SDK picks the header
  assert.match(c.headers["anthropic-beta"] || "", /server-side-fallback-2026-07-01/);
  assert.equal(c.p.fallbacks, "default");
  assert.equal(c.p.model, "claude-opus-5-6");
  assert.equal(c.p.betas, undefined, "betas go in the header, not the body");
});
await t("tools reach the real card data", async () => {
  claude.toolResults.length = 0;
  const r = await ask(A, tB, "ABCDEF", "#tools What does Rhystic Study do?");
  assert.equal(r.status, 200);
  const res = claude.toolResults[0];
  assert.equal(res.length, 2);
  assert.match(res[0].content, /^## Rhystic Study/);
  assert.match(res[1].content, /702\.19 Trample/);
  const round2 = claude.calls.at(-1).p.messages[1].content;
  assert.equal(round2[0].type, "thinking", "Claude's turn is passed back unchanged");
});
await t("per-player limit per game", async () => {
  // A has 4 left after one question.
  for (let i = 0; i < 4; i++) assert.equal((await ask(A, tA, "ABCDEF", "Question number " + i)).status, 200);
  const r = await ask(A, tA, "ABCDEF", "One too many?");
  assert.equal(r.status, 429); assert.equal(r.body.error, "limit_game"); assert.equal(r.body.left, 0);
  assert.match(r.body.message, /all your questions for this game/);
  assert.equal((await left(A, tA, "ABCDEF")).left, 0);
  // Others at the table are not affected.
  assert.equal((await left(A, tB, "ABCDEF")).left, 4);
});
await t("a new game with the same code starts fresh", async () => {
  rooms.ABCDEF.created = Date.now() - 1000;
  assert.equal((await left(A, tA, "ABCDEF")).left, 5);
  assert.equal((await ask(A, tA, "ABCDEF", "New game question?")).status, 200);
});
await t("seats with gaps work; leaving a seat stops questions", async () => {
  assert.equal((await ask(A, tC, "GHJKMN", "Gappy seat question?")).status, 200);
  delete rooms.GHJKMN.seats[3];
  const r = await ask(A, tC, "GHJKMN", "After leaving?");
  assert.equal(r.status, 403); assert.equal(r.body.error, "not_seated");
});
await t("50 questions at once never pass the limit", async () => {
  room("VWXYZ2", [uid("F")], [uid("F")]);
  const tF = await token(uid("F"));
  const rs = await Promise.all(Array.from({ length: 50 }, (_, i) => ask(A, tF, "VWXYZ2", "#slow at once " + i)));
  const ok = rs.filter((r) => r.status === 200).length;
  const full = rs.filter((r) => r.status === 429).length;
  assert.equal(ok, 5, "exactly 5 answered, got " + ok);
  assert.equal(full, 45);
  assert.deepEqual(rs.filter((r) => r.status === 200).map((r) => r.body.left).sort(), [0, 1, 2, 3, 4]);
});
await t("Claude failures give the question back", async () => {
  room("A2B3C4", [uid("G")], [uid("G")]);
  const tG = await token(uid("G"));
  let r = await ask(A, tG, "A2B3C4", "#err500 please");
  assert.equal(r.status, 502); assert.equal(r.body.error, "failed"); assert.equal(r.body.left, 5);
  assert.match(r.body.message, /wasn't counted/);
  r = await ask(A, tG, "A2B3C4", "#err429 please");
  assert.equal(r.status, 503); assert.equal(r.body.error, "busy"); assert.equal(r.body.left, 5);
  r = await ask(A, tG, "A2B3C4", "#paidfail please");
  assert.equal(r.status, 502); assert.equal(r.body.left, 5);
  r = await ask(A, tG, "A2B3C4", "#auth please");
  assert.equal(r.status, 503); assert.equal(r.body.error, "off");
  assert.equal((await left(A, tG, "A2B3C4")).left, 5);
});
await t("a refusal is answered and counted", async () => {
  room("D5E6F7", [uid("H")], [uid("H")]);
  const tH = await token(uid("H"));
  const r = await ask(A, tH, "D5E6F7", "#refuse please");
  assert.equal(r.status, 200); assert.match(r.body.answer, /can't answer/); assert.equal(r.body.left, 4);
});
await t("the database being down is busy, not counted", async () => {
  room("H8J9K2", [uid("J")], [uid("J")]);
  const tJ = await token(uid("J"));
  const save = db.port;
  db.s.close(); db.s.closeAllConnections();
  const r = await ask(A, tJ, "H8J9K2", "Is the database down?");
  assert.equal(r.status, 503); assert.equal(r.body.error, "busy");
  assert.equal(save, db.port);
});
A.stop();
if (fails) console.log(A.log().slice(-3000));

// ================= Worker B: daily limits, and card data down =================
const db2 = await serve(db.s.listeners("request")[0]);
const B = await startWorker({ PER_PLAYER_PER_GAME: "100", PER_PLAYER_PER_DAY: "3", PER_DAY_TOTAL: "5", FIREBASE_DB_URL: `http://127.0.0.1:${db2.port}` });
room("BBBBBB", [uid("P"), uid("Q"), uid("R")], [uid("P"), uid("Q"), uid("R")]);
const tP = await token(uid("P")), tQ = await token(uid("Q")), tR = await token(uid("R"));

await t("per-player daily limit, and which failures keep the daily count", async () => {
  // Paid and then failed: the game question comes back, the daily ones stay.
  assert.equal((await ask(B, tP, "BBBBBB", "#paidfail one")).status, 502);
  // Failed before any paid call: everything comes back.
  assert.equal((await ask(B, tP, "BBBBBB", "#err500 two")).status, 502);
  assert.equal((await ask(B, tP, "BBBBBB", "Real question one?")).status, 200);
  assert.equal((await ask(B, tP, "BBBBBB", "Real question two?")).status, 200);
  const r = await ask(B, tP, "BBBBBB", "Real question three?");
  assert.equal(r.status, 429); assert.equal(r.body.error, "limit_device");
  // The game count is still the game count; the daily limit is named apart.
  assert.equal(r.body.left, 98); assert.equal(r.body.full, "device");
  const l = await left(B, tP, "BBBBBB");
  assert.equal(l.left, 98); assert.equal(l.full, "device");
});
await t("whole-table daily limit", async () => {
  // Total so far: 1 (paid fail) + 2 = 3. Two more fit.
  assert.equal((await ask(B, tQ, "BBBBBB", "Q question one?")).status, 200);
  assert.equal((await ask(B, tQ, "BBBBBB", "Q question two?")).status, 200);
  let r = await ask(B, tQ, "BBBBBB", "Q question three?");
  assert.equal(r.status, 429); assert.equal(r.body.error, "limit_total");
  r = await ask(B, tR, "BBBBBB", "R first question?");
  assert.equal(r.status, 429); assert.equal(r.body.error, "limit_total");
  assert.match(r.body.message, /come back tomorrow/);
  const l = await left(B, tR, "BBBBBB");
  assert.equal(l.left, 100); assert.equal(l.full, "total");
});
B.stop();
if (fails) console.log(B.log().slice(-3000));

// ================= Worker C: card data down, and not set up =================
const C = await startWorker({ DATA_URL: `http://127.0.0.1:${data.port}/judge`, FIREBASE_DB_URL: `http://127.0.0.1:${db2.port}` });
room("CCCCCC", [uid("S")], [uid("S")]);
const tS = await token(uid("S"));
await t("card data down: Claude is told, and still answers", async () => {
  dataDown = true;
  claude.toolResults.length = 0;
  const r = await ask(C, tS, "CCCCCC", "#tools Rhystic Study?");
  dataDown = false;
  assert.equal(r.status, 200);
  assert.equal(claude.toolResults[0][0].is_error, true);
  assert.match(claude.toolResults[0][0].content, /lookup failed/);
});
C.stop();
const D = await startWorker({ ANTHROPIC_API_KEY: "", FIREBASE_DB_URL: `http://127.0.0.1:${db2.port}` });
await t("no Claude key: says it isn't set up, and gives the question back", async () => {
  const r = await ask(D, tS, "CCCCCC", "Is it set up?");
  assert.equal(r.status, 503); assert.equal(r.body.error, "off");
  assert.equal((await left(D, tS, "CCCCCC")).left, 5);
});
D.stop();
const E = await startWorker({ DATA_URL: "", FIREBASE_DB_URL: `http://127.0.0.1:${db2.port}` });
await t("no card data address: says it isn't set up, and counts nothing", async () => {
  const n = claude.calls.length;
  const r = await ask(E, tS, "CCCCCC", "Is it set up?");
  assert.equal(r.status, 503); assert.equal(r.body.error, "off");
  assert.equal(claude.calls.length, n);
});
E.stop();

for (const s of [keys, data, api, db2]) s.s.close();
console.log(`end-to-end: ${passes} passed, ${fails} failed`);
process.exit(fails ? 1 : 0);
