// Checks that the player holds a seat in a live game room, by reading the
// room with the player's own sign-in token. The database's own rules
// (firebase/database.rules.json) refuse the read unless the player joined
// the room and the room is less than a day old.

export const CODE_RE = /^[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{6}$/;

export class RoomError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

async function read(dbURL, path, token, fetcher) {
  const url = `${dbURL.replace(/\/+$/, "")}/${path}.json?auth=${encodeURIComponent(token)}`;
  let res;
  try { res = await fetcher(url, { signal: AbortSignal.timeout(5000) }); } catch { throw new RoomError("db", "could not reach the game database"); }
  if (res.status === 401 || res.status === 403) throw new RoomError("room_gone", "not in this game");
  if (!res.ok) throw new RoomError("db", "game database answered " + res.status);
  try { return await res.json(); } catch { throw new RoomError("db", "unreadable game data"); }
}

// Returns { created } (the room's start time, which tells games apart when a
// code is reused), or throws RoomError.
export async function checkSeat(dbURL, code, uid, token, fetcher = fetch) {
  if (!CODE_RE.test(code || "")) throw new RoomError("bad_request", "bad room code");
  const [seats, created] = await Promise.all([
    read(dbURL, `rooms/${code}/seats`, token, fetcher),
    read(dbURL, `rooms/${code}/created`, token, fetcher),
  ]);
  if (typeof created !== "number") throw new RoomError("room_gone", "no such game");
  // The database hands back seats 0, 1, 2 as a list, and gappy seats as an object.
  const holders = seats && typeof seats === "object" ? Object.values(seats) : [];
  if (!holders.includes(uid)) throw new RoomError("not_seated", "no seat");
  return { created };
}
