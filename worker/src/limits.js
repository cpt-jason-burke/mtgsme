// Question counters, kept in one Durable Object so that two questions sent at
// the same moment can never both take the last one. Each method runs start to
// finish without any other request in between (the object handles one event
// at a time, and its SQL calls don't wait).

import { DurableObject } from "cloudflare:workers";

const KEEP_MS = 3 * 24 * 3600 * 1000;   // counters older than this are deleted

export class Limits extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec("CREATE TABLE IF NOT EXISTS counts (k TEXT PRIMARY KEY, n INTEGER NOT NULL, t INTEGER NOT NULL)");
  }

  used(k) {
    const rows = this.sql.exec("SELECT n FROM counts WHERE k = ?", k).toArray();
    return rows.length ? rows[0].n : 0;
  }

  // items: [{ name, k, max }]. Takes one question from every counter, or from
  // none if any is used up. Returns { ok, full, left } where full names the
  // first used-up counter and left is the player's own questions left this game.
  async reserve(items) {
    for (const it of items) {
      if (this.used(it.k) >= it.max) return { ok: false, full: it.name, left: this.leftOf(items) };
    }
    const now = Date.now();
    for (const it of items) {
      this.sql.exec("INSERT INTO counts (k, n, t) VALUES (?, 1, ?) ON CONFLICT(k) DO UPDATE SET n = n + 1, t = excluded.t",
        it.k, now);
    }
    if ((await this.ctx.storage.getAlarm()) == null) await this.ctx.storage.setAlarm(now + 24 * 3600 * 1000);
    return { ok: true, full: null, left: this.leftOf(items) };
  }

  // Gives questions back to the named counters (never below zero).
  refund(keys) {
    for (const k of keys) this.sql.exec("UPDATE counts SET n = MAX(n - 1, 0) WHERE k = ?", k);
    return true;
  }

  // Same answer as reserve() gives, without taking a question.
  peek(items) {
    const full = items.find((it) => this.used(it.k) >= it.max);
    return { ok: !full, full: full ? full.name : null, left: this.leftOf(items) };
  }

  leftOf(items) {
    const game = items.find((it) => it.name === "game");
    return game ? Math.max(game.max - this.used(game.k), 0) : null;
  }

  async alarm() {
    this.sql.exec("DELETE FROM counts WHERE t < ?", Date.now() - KEEP_MS);
    const rows = this.sql.exec("SELECT COUNT(*) AS c FROM counts").toArray();
    if (rows[0].c > 0) await this.ctx.storage.setAlarm(Date.now() + 24 * 3600 * 1000);
  }
}
