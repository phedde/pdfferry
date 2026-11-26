import { Hono } from "hono";
import { sessionRequestSchema } from "@pdfferry/shared";
import { apiError } from "../lib/errors";
import { clientIp, ipHash } from "../lib/iphash";
import { signSession } from "../lib/session";
import { verifyTurnstile } from "../lib/turnstile";

export const session = new Hono<{ Bindings: Env }>().post("/", async (c) => {
  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    return apiError(c, "INVALID_OPTIONS");
  }
  const parsed = sessionRequestSchema.safeParse(body);
  if (!parsed.success) return apiError(c, "INVALID_OPTIONS");

  const ip = clientIp(c.req.raw);
  if (!(await verifyTurnstile(parsed.data.turnstileToken, c.env.TURNSTILE_SECRET, ip))) {
    return apiError(c, "SESSION_REQUIRED");
  }
  const { token, expiresAt } = await signSession(await ipHash(ip, c.env.IP_SALT), c.env.SESSION_HMAC_KEY);
  return c.json({ session: token, expiresAt });
});
