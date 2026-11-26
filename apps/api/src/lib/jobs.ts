import type { ConvertOptions, ErrorCode, ServerFormat } from "@pdfferry/shared";

export type JobStatus = "queued" | "processing" | "done" | "failed" | "expired";

export interface JobRow {
  id: string;
  created_at: number;
  updated_at: number;
  status: JobStatus;
  source_format: ServerFormat;
  options_json: string;
  input_key: string | null;
  output_key: string | null;
  input_bytes: number | null;
  output_bytes: number | null;
  download_name: string | null;
  error_code: ErrorCode | null;
  attempts: number;
  duration_ms: number | null;
  country: string | null;
  locale: string;
  ip_hash: string;
  instance: number | null;
}

export const inputKey = (id: string) => `in/${id}`;
export const outputKey = (id: string) => `out/${id}.pdf`;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export const isJobId = (id: string) => UUID_RE.test(id);

export async function getJob(db: D1Database, id: string) {
  return db.prepare("SELECT * FROM jobs WHERE id = ?").bind(id).first<JobRow>();
}

export async function countRecentJobs(db: D1Database, iphash: string, now = Date.now()) {
  const r = await db
    .prepare("SELECT COUNT(*) AS n FROM jobs WHERE ip_hash = ? AND created_at > ?")
    .bind(iphash, now - 24 * 60 * 60 * 1000)
    .first<{ n: number }>();
  return r?.n ?? 0;
}

export async function insertJob(
  db: D1Database,
  j: {
    id: string;
    format: ServerFormat;
    options: ConvertOptions;
    inputBytes: number;
    downloadName: string;
    country: string | null;
    locale: string;
    iphash: string;
  },
  now = Date.now(),
) {
  await db
    .prepare(
      `INSERT INTO jobs (id, created_at, updated_at, status, source_format, options_json, input_key, output_key,
        input_bytes, download_name, country, locale, ip_hash)
       VALUES (?, ?, ?, 'queued', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      j.id,
      now,
      now,
      j.format,
      JSON.stringify(j.options),
      inputKey(j.id),
      outputKey(j.id),
      j.inputBytes,
      j.downloadName,
      j.country,
      j.locale,
      j.iphash,
    )
    .run();
}

export async function markProcessing(db: D1Database, id: string, now = Date.now()) {
  // Never revive a job that was cancelled (or finished) meanwhile. Returns false then.
  const r = await db
    .prepare(
      "UPDATE jobs SET status = 'processing', attempts = attempts + 1, updated_at = ? WHERE id = ? AND status IN ('queued','processing')",
    )
    .bind(now, id)
    .run();
  return (r.meta.changes ?? 0) > 0;
}

export async function markDone(
  db: D1Database,
  id: string,
  f: { outputBytes: number; durationMs: number; instance: number },
  now = Date.now(),
) {
  // Only an active job can finish: a job cancelled meanwhile stays cancelled. Returns false then.
  const r = await db
    .prepare(
      `UPDATE jobs SET status = 'done', output_bytes = ?, duration_ms = ?, instance = ?, input_key = NULL, updated_at = ?
       WHERE id = ? AND status IN ('queued','processing')`,
    )
    .bind(f.outputBytes, f.durationMs, f.instance, now, id)
    .run();
  return (r.meta.changes ?? 0) > 0;
}

/** Cancel a queued or processing job. Returns true when it was active (and is now cancelled). */
export async function cancelJob(db: D1Database, id: string, now = Date.now()) {
  const r = await db
    .prepare(
      `UPDATE jobs SET status = 'failed', error_code = 'CANCELLED', input_key = NULL, output_key = NULL,
        download_name = NULL, updated_at = ? WHERE id = ? AND status IN ('queued','processing')`,
    )
    .bind(now, id)
    .run();
  return (r.meta.changes ?? 0) > 0;
}

export async function markFailed(
  db: D1Database,
  id: string,
  code: ErrorCode,
  f: { durationMs?: number; instance?: number } = {},
  now = Date.now(),
) {
  await db
    .prepare(
      `UPDATE jobs SET status = 'failed', error_code = ?, duration_ms = ?, instance = ?, input_key = NULL,
        output_key = NULL, download_name = NULL, updated_at = ? WHERE id = ? AND status IN ('queued','processing')`,
    )
    .bind(code, f.durationMs ?? null, f.instance ?? null, now, id)
    .run();
}
