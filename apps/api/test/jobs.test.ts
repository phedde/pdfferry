import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { EPUB_BYTES, bytes, call, insertTestJob, iphashFor, uploadReq } from "./helpers";

const captureQueue = () => {
  const sent: unknown[] = [];
  return { sent, JOBS: { send: async (m: unknown) => void sent.push(m), sendBatch: async () => {} } as unknown as Queue };
};

describe("POST /api/jobs", () => {
  it("stores the upload, records the job and queues it", async () => {
    const q = captureQueue();
    const res = await call(await uploadReq({}), { JOBS: q.JOBS });
    expect(res.status).toBe(202);
    const { jobId } = (await res.json()) as { jobId: string };
    expect(q.sent).toEqual([{ jobId }]);
    const row = await env.DB.prepare("SELECT * FROM jobs WHERE id = ?").bind(jobId).first<Record<string, unknown>>();
    expect(row).toMatchObject({ status: "queued", source_format: "epub", download_name: "My Book.pdf", input_bytes: EPUB_BYTES.byteLength });
    expect(JSON.parse(row!.options_json as string)).toEqual({ paper: "a4", font: "m" });
    const obj = await env.FILES.get(`in/${jobId}`);
    expect(obj?.size).toBe(EPUB_BYTES.byteLength);
    expect(new Uint8Array(await obj!.arrayBuffer())).toEqual(EPUB_BYTES);
  });

  it("401 without a valid session", async () => {
    expect((await call(await uploadReq({ session: null }))).status).toBe(401);
    expect((await call(await uploadReq({ session: "garbage.token" }))).status).toBe(401);
  });

  it("400 on invalid options", async () => {
    expect((await call(await uploadReq({ query: "format=pdf" }))).status).toBe(400);
    expect((await call(await uploadReq({ query: "format=epub&paper=fit" }))).status).toBe(400);
    expect((await call(await uploadReq({ query: "format=epub&evil=1" }))).status).toBe(400);
  });

  it("413 when Content-Length is over MAX_UPLOAD_MB, before reading the body", async () => {
    const res = await call(await uploadReq({ headers: { "Content-Length": String(96 * 1024 * 1024) } }));
    expect(res.status).toBe(413);
    expect(await res.json()).toEqual({ code: "FILE_TOO_LARGE" });
  });

  it("415 when magic bytes don't match the format", async () => {
    const png = bytes("\x89PNG\r\n\x1a\n", 5000);
    const res = await call(await uploadReq({ body: png }));
    expect(res.status).toBe(415);
    expect(await res.json()).toEqual({ code: "UNSUPPORTED_FORMAT" });
  });

  it("429 when the per-minute rate limit trips", async () => {
    const RL_JOBS = { limit: async () => ({ success: false }) } as unknown as RateLimit;
    const res = await call(await uploadReq({}), { RL_JOBS });
    expect(res.status).toBe(429);
    expect(await res.json()).toEqual({ code: "RATE_LIMITED" });
  });

  it("429 when the daily cap is reached", async () => {
    const h = await iphashFor("192.0.2.50");
    const cap = Number(env.DAILY_JOB_CAP);
    for (let i = 0; i < cap; i++) await insertTestJob({ iphash: h, status: "done" });
    const { sessionFor } = await import("./helpers");
    const req = await uploadReq({ session: await sessionFor("192.0.2.50"), headers: { "CF-Connecting-IP": "192.0.2.50" } });
    const res = await call(req, captureQueue());
    expect(res.status).toBe(429);
  });
});

describe("GET /api/jobs/:id and download", () => {
  it("reports status and serves the PDF with the right headers", async () => {
    const id = await insertTestJob({ status: "done", withOutput: true });
    await env.DB.prepare("UPDATE jobs SET output_bytes = 2048, download_name = ? WHERE id = ?").bind("كتاب.pdf", id).run();

    const s = await call(new Request(`http://localhost/api/jobs/${id}`));
    expect(await s.json()).toEqual({ status: "done", outputBytes: 2048, downloadUrl: `/api/jobs/${id}/download` });
    expect(s.headers.get("Cache-Control")).toBe("no-store");

    const d = await call(new Request(`http://localhost/api/jobs/${id}/download`));
    expect(d.status).toBe(200);
    expect(d.headers.get("Content-Type")).toBe("application/pdf");
    expect(d.headers.get("X-Robots-Tag")).toBe("noindex");
    expect(d.headers.get("Content-Disposition")).toBe(
      `attachment; filename="file.pdf"; filename*=UTF-8''${encodeURIComponent("كتاب.pdf")}`,
    );
    expect(new TextDecoder().decode((await d.arrayBuffer()).slice(0, 5))).toBe("%PDF-");
  });

  it("404 for unknown, malformed, unfinished and expired jobs", async () => {
    expect((await call(new Request(`http://localhost/api/jobs/${crypto.randomUUID()}`))).status).toBe(404);
    expect((await call(new Request("http://localhost/api/jobs/not-a-uuid"))).status).toBe(404);
    const queued = await insertTestJob({ status: "queued" });
    expect((await call(new Request(`http://localhost/api/jobs/${queued}/download`))).status).toBe(404);
    const expired = await insertTestJob({ status: "expired" });
    expect((await call(new Request(`http://localhost/api/jobs/${expired}/download`))).status).toBe(404);
  });

  it("includes the error code for failed jobs", async () => {
    const id = await insertTestJob({ status: "failed" });
    await env.DB.prepare("UPDATE jobs SET error_code = 'DRM_PROTECTED' WHERE id = ?").bind(id).run();
    expect(await (await call(new Request(`http://localhost/api/jobs/${id}`))).json()).toEqual({
      status: "failed",
      errorCode: "DRM_PROTECTED",
    });
  });
});
