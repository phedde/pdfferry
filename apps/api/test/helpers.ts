import { createExecutionContext, env, waitOnExecutionContext } from "cloudflare:test";
import { app } from "../src/index";
import { ipHash } from "../src/lib/iphash";
import { signSession } from "../src/lib/session";

export const IP = "203.0.113.7";

export async function iphashFor(ip = IP) {
  return ipHash(ip, env.IP_SALT);
}

export async function sessionFor(ip = IP) {
  return (await signSession(await iphashFor(ip), env.SESSION_HMAC_KEY)).token;
}

/** Call the Hono app directly so tests can override bindings and send any Content-Length. */
export async function call(req: Request, overrides: Partial<Env> = {}) {
  const ctx = createExecutionContext();
  const res = await app.fetch(req, { ...env, ...overrides } as Env, ctx);
  await waitOnExecutionContext(ctx);
  return res;
}

export function bytes(s: string, size = s.length) {
  const b = new Uint8Array(Math.max(size, s.length));
  for (let i = 0; i < s.length; i++) b[i] = s.charCodeAt(i);
  return b;
}

export const EPUB_BYTES = bytes("PK\x03\x04\x14\x00\x00\x00mimetypeapplication/epub+zip", 6000);

export async function uploadReq(opts: {
  body?: Uint8Array;
  session?: string | null;
  query?: string;
  headers?: Record<string, string>;
}) {
  const body = opts.body ?? EPUB_BYTES;
  const headers: Record<string, string> = {
    "CF-Connecting-IP": IP,
    "Content-Type": "application/octet-stream",
    "Content-Length": String(body.byteLength),
    "X-Filename": encodeURIComponent("My Book.epub"),
    ...opts.headers,
  };
  const session = opts.session === undefined ? await sessionFor() : opts.session;
  if (session) headers["X-Session"] = session;
  return new Request(`http://localhost/api/jobs?${opts.query ?? "format=epub&paper=a4&font=m"}`, {
    method: "POST",
    headers,
    body,
  });
}

export async function insertTestJob(f: {
  id?: string;
  status?: string;
  createdAt?: number;
  updatedAt?: number;
  iphash?: string;
  format?: string;
  attempts?: number;
  withInput?: boolean;
  withOutput?: boolean;
}) {
  const id = f.id ?? crypto.randomUUID();
  const now = Date.now();
  await env.DB.prepare(
    `INSERT INTO jobs (id, created_at, updated_at, status, source_format, options_json, input_key, output_key,
      input_bytes, download_name, locale, ip_hash, attempts) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
  )
    .bind(
      id,
      f.createdAt ?? now,
      f.updatedAt ?? f.createdAt ?? now,
      f.status ?? "queued",
      f.format ?? "epub",
      JSON.stringify({ paper: "a4", font: "m" }),
      `in/${id}`,
      `out/${id}.pdf`,
      100,
      "My Book.pdf",
      "en",
      f.iphash ?? "x",
      f.attempts ?? 0,
    )
    .run();
  if (f.withInput) await env.FILES.put(`in/${id}`, EPUB_BYTES);
  if (f.withOutput) await env.FILES.put(`out/${id}.pdf`, bytes("%PDF-1.7 test", 2048));
  return id;
}
