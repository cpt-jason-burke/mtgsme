// Checks a Firebase sign-in token (the phone's anonymous sign-in) with the
// public keys Google publishes. Returns the player's user id, or throws.
// Rules: https://firebase.google.com/docs/auth/admin/verify-id-tokens

export const GOOGLE_JWKS =
  "https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com";

export class AuthError extends Error {}

let keyCache = { url: "", until: 0, keys: new Map() };

function b64url(s) {
  s = s.replace(/-/g, "+").replace(/_/g, "/");
  while (s.length % 4) s += "=";
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function part(s) {
  try { return JSON.parse(new TextDecoder().decode(b64url(s))); } catch { throw new AuthError("unreadable token"); }
}

async function keyFor(kid, jwksURL, fetcher, now) {
  if (keyCache.url !== jwksURL || keyCache.until < now || !keyCache.keys.has(kid)) {
    // Refetch when the cache is old, or when a new key id shows up (Google rotates keys).
    if (keyCache.url === jwksURL && keyCache.until >= now && keyCache.fetchedAt > now - 60) {
      throw new AuthError("unknown key");   // just fetched; don't refetch for every bad token
    }
    let res;
    try { res = await fetcher(jwksURL); } catch { throw new AuthError("could not fetch sign-in keys"); }
    if (!res.ok) throw new AuthError("could not fetch sign-in keys");
    const body = await res.json().catch(() => null);
    if (!body || !Array.isArray(body.keys)) throw new AuthError("bad sign-in keys");
    const keys = new Map();
    for (const jwk of body.keys) {
      if (jwk.kty !== "RSA" || typeof jwk.kid !== "string") continue;
      const k = await crypto.subtle.importKey("jwk", { kty: "RSA", n: jwk.n, e: jwk.e, alg: "RS256", ext: true },
        { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
      keys.set(jwk.kid, k);
    }
    const age = Number((res.headers.get("cache-control") || "").match(/max-age=(\d+)/)?.[1] || 3600);
    keyCache = { url: jwksURL, until: now + Math.min(Math.max(age, 60), 6 * 3600), keys, fetchedAt: now };
  }
  const k = keyCache.keys.get(kid);
  if (!k) throw new AuthError("unknown key");
  return k;
}

export async function verifyIdToken(token, projectId, { jwksURL = GOOGLE_JWKS, fetcher = fetch, now = Date.now() / 1000 } = {}) {
  if (typeof token !== "string" || token.length > 4096) throw new AuthError("no token");
  const bits = token.split(".");
  if (bits.length !== 3) throw new AuthError("bad token");
  const head = part(bits[0]);
  const body = part(bits[1]);
  if (head.alg !== "RS256" || typeof head.kid !== "string") throw new AuthError("bad token type");
  const key = await keyFor(head.kid, jwksURL, fetcher, now);
  let ok;
  try {
    ok = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, b64url(bits[2]),
      new TextEncoder().encode(bits[0] + "." + bits[1]));
  } catch {
    throw new AuthError("bad signature");
  }
  if (!ok) throw new AuthError("bad signature");
  const skew = 300;
  if (body.aud !== projectId) throw new AuthError("wrong project");
  if (body.iss !== "https://securetoken.google.com/" + projectId) throw new AuthError("wrong issuer");
  if (typeof body.exp !== "number" || body.exp <= now) throw new AuthError("token expired");
  if (typeof body.iat !== "number" || body.iat > now + skew) throw new AuthError("token from the future");
  if (body.auth_time != null && (typeof body.auth_time !== "number" || body.auth_time > now + skew)) {
    throw new AuthError("bad sign-in time");
  }
  if (typeof body.sub !== "string" || !body.sub || body.sub.length > 128 || !/^[A-Za-z0-9_-]+$/.test(body.sub)) {
    throw new AuthError("bad user id");
  }
  return body.sub;
}

// For tests only.
export function _resetKeys() { keyCache = { url: "", until: 0, keys: new Map() }; }
