import { Hono } from "hono";
import { asciiFallbackName, magicMatches, parseJobQuery, toDownloadName } from "@pdfferry/shared";
import { apiError } from "../lib/errors";
import { clientIp, ipHash } from "../lib/iphash";
import { cancelJob, countRecentJobs, getJob, inputKey, insertJob, isJobId, outputKey } from "../lib/jobs";
import { log } from "../lib/log";
import { verifySession } from "../lib/session";
import { peekBody } from "../lib/upload";

export const jobs = new Hono<{ Bindings: Env }>();

// POST /api/jobs: upload a file and queue a conversion.
jobs.post("/", async (c) => {
  const q = parseJobQuery(c.req.query());
  if (!q) return apiError(c, "INVALID_OPTIONS");

  // 1. Session
  const iphash = await ipHash(clientIp(c.req.raw), c.env.IP_SALT);
  if (!(await verifySession(c.req.header("X-Session"), iphash, c.env.SESSION_HMAC_KEY))) {
    return apiError(c, "SESSION_REQUIRED");
  }
  // 2. Per-minute rate limit
  const { success } = await c.env.RL_JOBS.limit({ key: iphash });
  if (!success) return apiError(c, "RATE_LIMITED");
  // 3. Daily cap
  if ((await countRecentJobs(c.env.DB, iphash)) >= Number(c.env.DAILY_JOB_CAP)) return apiError(c, "RATE_LIMITED");
  // 4. Size, checked on the header before reading the body
  const length = Number(c.req.header("Content-Length"));
  if (!Number.isInteger(length) || length <= 0) return apiError(c, "INVALID_OPTIONS");
  if (length > Number(c.env.MAX_UPLOAD_MB) * 1024 * 1024) return apiError(c, "FILE_TOO_LARGE");
  const body = c.req.raw.body;
  if (!body) return apiError(c, "INVALID_OPTIONS");

  // 5. Magic bytes on the first 4 KB
  const { head, stream, pump, cancel } = await peekBody(body, length);
  if (!magicMatches(q.format, head)) {
    await cancel();
    return apiError(c, "UNSUPPORTED_FORMAT");
  }

  // 6. Store input
  const id = crypto.randomUUID();
  try {
    await Promise.all([
      c.env.FILES.put(inputKey(id), stream, { httpMetadata: { contentType: "application/octet-stream" } }),
      pump,
    ]);
  } catch {
    log({ evt: "upload_failed", jobId: id, format: q.format, bytes: length });
    return apiError(c, "INTERNAL");
  }

  // 7. Record and queue
  await insertJob(c.env.DB, {
    id,
    format: q.format,
    options: q.options,
    inputBytes: length,
    downloadName: toDownloadName(c.req.header("X-Filename")),
    country: (c.req.raw.cf?.country as string | undefined) ?? null,
    locale: q.locale,
    iphash,
  });
  await c.env.JOBS.send({ jobId: id });
  log({ evt: "job_created", jobId: id, format: q.format, bytes: length });
  return c.json({ jobId: id }, 202);
});

// GET /api/jobs/:id: status. The UUID acts as an unguessable capability.
jobs.get("/:id", async (c) => {
  const id = c.req.param("id");
  if (!isJobId(id)) return apiError(c, "NOT_FOUND");
  const job = await getJob(c.env.DB, id);
  if (!job) return apiError(c, "NOT_FOUND");
  return c.json({
    status: job.status,
    ...(job.error_code ? { errorCode: job.error_code } : {}),
    ...(job.status === "done"
      ? { outputBytes: job.output_bytes, downloadUrl: `/api/jobs/${id}/download` }
      : {}),
  });
});

// DELETE /api/jobs/:id: cancel. The UUID is the capability, like GET.
// A queued job never runs. A processing job's container keeps going until it finishes,
// but its result is thrown away (markDone only updates active jobs).
jobs.delete("/:id", async (c) => {
  const id = c.req.param("id");
  if (!isJobId(id)) return apiError(c, "NOT_FOUND");
  const job = await getJob(c.env.DB, id);
  if (!job) return apiError(c, "NOT_FOUND");
  if (await cancelJob(c.env.DB, id)) {
    await c.env.FILES.delete([inputKey(id), outputKey(id)]);
    log({ evt: "job_cancelled", jobId: id, format: job.source_format, wasStatus: job.status });
    return c.json({ status: "failed", errorCode: "CANCELLED" });
  }
  // Already finished: report what it is.
  return c.json({ status: job.status, ...(job.error_code ? { errorCode: job.error_code } : {}) });
});

// GET /api/jobs/:id/download
jobs.get("/:id/download", async (c) => {
  const id = c.req.param("id");
  if (!isJobId(id)) return apiError(c, "NOT_FOUND");
  const job = await getJob(c.env.DB, id);
  if (!job || job.status !== "done" || !job.output_key) return apiError(c, "NOT_FOUND");
  const obj = await c.env.FILES.get(job.output_key);
  if (!obj) return apiError(c, "NOT_FOUND");
  const name = job.download_name ?? "document.pdf";
  return new Response(obj.body, {
    headers: {
      "Content-Type": "application/pdf",
      "Content-Length": String(obj.size),
      "Content-Disposition": `attachment; filename="${asciiFallbackName(name)}"; filename*=UTF-8''${encodeURIComponent(name)}`,
      "X-Robots-Tag": "noindex",
      "Cache-Control": "no-store",
    },
  });
});
