// "Ask the judge" helper for the Magic app's phone remote.
//
// The phone sends a rules question with its Firebase sign-in token. This
// Worker checks the token, checks that the player holds a seat in a live game,
// takes one question from their allowance, asks Claude (with the current
// game from the room), and sends back the answer. The Claude key lives only
// here, as a Worker secret.
//
// POST /ask   {room, question}  ->  {answer, left}
// POST /left  {room}            ->  {left, full}
//   left: the player's questions left this game; full: which limit is used up
//   ("game", "device" for this phone today, "total" for everyone today) or null.
//
// The answer is text with light markup (**bold**, "- " bullets, numbered steps, small | tables)
// that the phone draws. A later voice step would need to strip that markup before reading it aloud.

import { verifyIdToken, AuthError, KeysError, GOOGLE_JWKS } from "./auth.js";
import { checkSeat, readState, RoomError } from "./room.js";
import { gameSummary } from "./game.js";
import { Data, DataError } from "./data.js";
import { askJudge, JudgeError } from "./judge.js";
export { Limits } from "./limits.js";

const MAX_BODY = 4096;
const MAX_QUESTION = 500;

// Plain words the phone shows as is.
const SAY = {
  bad_request: "That question couldn't be sent. Try again.",
  signin: "Your phone's sign-in ran out. Reload the page and try again.",
  room_gone: "This game has ended. Join a new game to ask.",
  not_seated: "Pick your seat first, then ask.",
  limit_game: "You've used all your questions for this game.",
  limit_device: "You've used all your questions for today.",
  limit_total: "The table has used all of today's questions. They come back tomorrow.",
  busy: "The judge is busy right now. Your question wasn't counted. Try again in a minute.",
  failed: "The judge couldn't answer that one. Your question wasn't counted.",
  off: "Ask the judge isn't set up yet.",
};

function num(v, dflt, lo, hi) {
  const n = Number(v);
  return Number.isInteger(n) && n >= lo && n <= hi ? n : dflt;
}

export function settings(env) {
  return {
    origins: String(env.ALLOWED_ORIGINS || "").split(",").map((s) => s.trim()).filter(Boolean),
    project: env.FIREBASE_PROJECT || "",
    dbURL: env.FIREBASE_DB_URL || "",
    jwksURL: env.JWKS_URL || GOOGLE_JWKS,
    perGame: num(env.PER_PLAYER_PER_GAME, 5, 1, 100),
    perDevice: num(env.PER_PLAYER_PER_DAY, 15, 1, 1000),
    perDay: num(env.PER_DAY_TOTAL, 60, 1, 10000),
    timeZone: env.TIME_ZONE || "America/New_York",
  };
}

function today(timeZone) {
  try {
    return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
  } catch {
    return new Date().toISOString().slice(0, 10);
  }
}

function cors(origin, s) {
  if (!origin || !s.origins.includes(origin)) return {};
  return {
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "Authorization, Content-Type",
    "Access-Control-Max-Age": "86400",
    "Vary": "Origin",
  };
}

function reply(status, body, headers) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...headers },
  });
}

function fail(status, code, headers, extra = {}) {
  return reply(status, { error: code, message: SAY[code] || SAY.failed, ...extra }, headers);
}

function log(event, fields) {
  // Shows in the Cloudflare dashboard's logs. Never the question text or the token.
  console.log(JSON.stringify({ event, ...fields }));
}

export default {
  async fetch(request, env, ctx) {
    try {
      return await handle(request, env);
    } catch (e) {
      log("bug", { msg: String(e && e.message).slice(0, 300) });
      let h = {};
      try { h = cors(request.headers.get("Origin") || "", settings(env)); } catch { /* no headers */ }
      return fail(500, "failed", h);
    }
  },
};

async function handle(request, env) {
  const arrived = Date.now();
  const s = settings(env);
  const origin = request.headers.get("Origin") || "";
  const h = cors(origin, s);
  const url = new URL(request.url);
  const route = url.pathname.replace(/\/+$/, "");

  if (request.method === "OPTIONS") {
    return new Response(null, { status: h["Access-Control-Allow-Origin"] ? 204 : 403, headers: h });
  }
  if (route === "" && request.method === "GET") return reply(200, { ok: true }, h);
  if (route !== "/ask" && route !== "/left") return fail(404, "bad_request", h);
  if (request.method !== "POST") return fail(405, "bad_request", h);
  // Only the app's own pages may ask. (Other callers would still need a seat in a game.)
  if (!h["Access-Control-Allow-Origin"]) return fail(403, "bad_request", h);
  if (!s.project || !s.dbURL || !env.DATA_URL || !env.LIMITS) return fail(503, "off", h);

  // ---- read the request ----
  if (Number(request.headers.get("content-length")) > MAX_BODY) return fail(400, "bad_request", h);
  const raw = await request.text().catch(() => "");
  if (!raw || new TextEncoder().encode(raw).length > MAX_BODY) return fail(400, "bad_request", h);
  let body;
  try { body = JSON.parse(raw); } catch { return fail(400, "bad_request", h); }
  if (!body || typeof body !== "object") return fail(400, "bad_request", h);
  const room = typeof body.room === "string" ? body.room.trim().toUpperCase() : "";
  const question = route === "/ask" && typeof body.question === "string"
    ? body.question.replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, "").trim() : "";
  if (route === "/ask" && (question.length < 3 || question.length > MAX_QUESTION)) return fail(400, "bad_request", h);

  // ---- who is asking, and are they in this game ----
  const token = (request.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
  let uid;
  try {
    uid = await verifyIdToken(token, s.project, { jwksURL: s.jwksURL });
  } catch (e) {
    if (e instanceof AuthError) return fail(401, "signin", h);
    if (e instanceof KeysError) { log("keys_error", { msg: e.message }); return fail(503, "busy", h); }
    throw e;
  }
  // The game itself is read alongside the seat check, so it adds no wait. It only
  // helps the answer, so it never fails the question (readState gives null on any trouble).
  // A question that is then turned away has made one read for nothing; the phone
  // turns Ask off when the game's questions are used up, so that stays rare.
  const state = route === "/ask" ? readState(s.dbURL, room, token) : null;
  let seat;
  try {
    seat = await checkSeat(s.dbURL, room, uid, token);
  } catch (e) {
    if (e instanceof RoomError) {
      if (e.code === "bad_request") return fail(400, "bad_request", h);
      if (e.code === "db") { log("db_error", { msg: e.message }); return fail(503, "busy", h); }
      return fail(403, e.code, h);
    }
    throw e;
  }

  // ---- the allowance ----
  const day = today(s.timeZone);
  const items = [
    { name: "game", k: `g|${room}|${seat.created}|${uid}`, max: s.perGame },
    { name: "device", k: `u|${day}|${uid}`, max: s.perDevice },
    { name: "total", k: `d|${day}`, max: s.perDay },
  ];
  const limits = env.LIMITS.get(env.LIMITS.idFromName("all"));
  if (route === "/left") {
    const p = await limits.peek(items);
    return reply(200, { left: p.left, full: p.full }, h);
  }
  const r = await limits.reserve(items);
  if (!r.ok) {
    log("limit", { full: r.full });
    return fail(429, "limit_" + r.full, h, { left: r.left, full: r.full });
  }

  // ---- ask ----
  const started = Date.now();
  try {
    const data = new Data(env.DATA_URL);
    let game = "";
    try { game = gameSummary(await state, seat.seat); } catch (e) { log("game_unreadable", { msg: String(e && e.message).slice(0, 200) }); }
    const out = await askJudge(env, data, question, { start: arrived, game });
    log("answered", { model: out.model, rounds: out.rounds, ms: Date.now() - started, refused: out.refused, game: !!game, ...out.usage });
    const answer = out.refused
      ? "I can't answer that one. Try asking it a different way."
      : out.text + (out.cut ? "\n(The answer was cut short.)" : "");
    return reply(200, { answer, left: r.left }, h);
  } catch (e) {
    // Give the player their question back. Once Claude has been paid for,
    // the daily counters keep it, so a fault can't run up the bill.
    const back = [items[0].k];
    if (!(e instanceof JudgeError && e.spent)) back.push(items[1].k, items[2].k);
    const gaveBack = await limits.refund(back).then(() => true, (err) => { log("refund_failed", { msg: String(err && err.message).slice(0, 200) }); return false; });
    const leftNow = gaveBack ? r.left + 1 : r.left;
    // "Wasn't counted" only when every count went back down.
    const allBack = gaveBack && back.length === 3;
    const say = (code) => allBack ? {} : { message: SAY[code].replace(" Your question wasn't counted.", "") };
    const kind = e instanceof JudgeError ? e.kind : e instanceof DataError ? "data" : "bug";
    log("ask_failed", { kind, spent: !!(e && e.spent), msg: String(e && e.message).slice(0, 300), ms: Date.now() - started });
    if (kind === "config") return fail(503, "off", h, { left: leftNow });
    if (kind === "busy") return fail(503, "busy", h, { left: leftNow, ...say("busy") });
    return fail(502, "failed", h, { left: leftNow, ...say("failed") });
  }
}
