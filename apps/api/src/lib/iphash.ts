import { toHex } from "./encoding";

/** Client IP as seen by Cloudflare. Falls back to a fixed value in local dev. */
export function clientIp(req: Request): string {
  return req.headers.get("CF-Connecting-IP") ?? "127.0.0.1";
}

/** sha256(ip + IP_SALT + yyyy-mm-dd). Rotates daily (UTC) so stored hashes can't be linked across days. */
export async function ipHash(ip: string, salt: string, now = Date.now()): Promise<string> {
  const day = new Date(now).toISOString().slice(0, 10);
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${ip}${salt}${day}`));
  return toHex(digest);
}
