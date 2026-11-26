import { env } from "cloudflare:test";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SESSION_TTL_MS, signSession, verifySession } from "../src/lib/session";
import { IP, call, iphashFor } from "./helpers";

describe("session HMAC", () => {
  it("verifies a fresh token for the same IP hash", async () => {
    const h = await iphashFor();
    const { token } = await signSession(h, env.SESSION_HMAC_KEY);
    expect(await verifySession(token, h, env.SESSION_HMAC_KEY)).toBe(true);
  });

  it("rejects a token for another IP, a bad signature, tampering and expiry", async () => {
    const h = await iphashFor();
    const now = Date.now();
    const { token } = await signSession(h, env.SESSION_HMAC_KEY, now);
    expect(await verifySession(token, await iphashFor("198.51.100.1"), env.SESSION_HMAC_KEY)).toBe(false);
    expect(await verifySession(token, h, "another-key")).toBe(false);
    const [payload, sig] = token.split(".");
    const forged = btoa(JSON.stringify({ iphash: h, exp: now + 10 * SESSION_TTL_MS })).replace(/=+$/, "");
    expect(await verifySession(`${forged}.${sig}`, h, env.SESSION_HMAC_KEY)).toBe(false);
    expect(await verifySession(`${payload}.${sig}.x`, h, env.SESSION_HMAC_KEY)).toBe(false);
    expect(await verifySession(token, h, env.SESSION_HMAC_KEY, now + SESSION_TTL_MS + 1)).toBe(false);
    expect(await verifySession(null, h, env.SESSION_HMAC_KEY)).toBe(false);
  });
});

describe("POST /api/session", () => {
  afterEach(() => vi.restoreAllMocks());

  const req = (body: unknown) =>
    new Request("http://localhost/api/session", {
      method: "POST",
      headers: { "Content-Type": "application/json", "CF-Connecting-IP": IP },
      body: JSON.stringify(body),
    });

  it("issues a session when Turnstile passes, sending remoteip", async () => {
    const spy = vi.spyOn(globalThis, "fetch").mockResolvedValue(Response.json({ success: true }));
    const res = await call(req({ turnstileToken: "tok" }));
    expect(res.status).toBe(200);
    const j = (await res.json()) as { session: string; expiresAt: number };
    expect(await verifySession(j.session, await iphashFor(), env.SESSION_HMAC_KEY)).toBe(true);
    expect(j.expiresAt).toBeGreaterThan(Date.now());
    const sent = spy.mock.calls[0][1]!.body as FormData;
    expect(sent.get("remoteip")).toBe(IP);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
  });

  it("returns 401 when Turnstile fails and 400 on a bad body", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(Response.json({ success: false }));
    expect((await call(req({ turnstileToken: "tok" }))).status).toBe(401);
    expect((await call(req({}))).status).toBe(400);
  });
});
