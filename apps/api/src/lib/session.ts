import { b64urlDecode, b64urlEncode } from "./encoding";

export const SESSION_TTL_MS = 30 * 60 * 1000;

interface Payload {
  iphash: string;
  exp: number;
}

async function hmacKey(secret: string) {
  return crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, [
    "sign",
    "verify",
  ]);
}

/** Token = base64url(payload) "." base64url(HMAC-SHA256(payload)). */
export async function signSession(iphash: string, secret: string, now = Date.now()) {
  const exp = now + SESSION_TTL_MS;
  const payload = b64urlEncode(JSON.stringify({ iphash, exp } satisfies Payload));
  const sig = await crypto.subtle.sign("HMAC", await hmacKey(secret), new TextEncoder().encode(payload));
  return { token: `${payload}.${b64urlEncode(new Uint8Array(sig))}`, expiresAt: exp };
}

/** True when the signature is valid, the token is not expired and it was issued to this IP hash. */
export async function verifySession(token: string | null | undefined, iphash: string, secret: string, now = Date.now()) {
  if (!token || token.length > 512) return false;
  const [payload, sig, extra] = token.split(".");
  if (!payload || !sig || extra !== undefined) return false;
  const sigBytes = b64urlDecode(sig);
  const payloadBytes = b64urlDecode(payload);
  if (!sigBytes || !payloadBytes) return false;
  // crypto.subtle.verify is constant-time.
  const ok = await crypto.subtle.verify("HMAC", await hmacKey(secret), sigBytes, new TextEncoder().encode(payload));
  if (!ok) return false;
  try {
    const p = JSON.parse(new TextDecoder().decode(payloadBytes)) as Payload;
    return typeof p.exp === "number" && p.exp > now && p.iphash === iphash;
  } catch {
    return false;
  }
}
