import { log } from "./lib/log";

const STALE_MS = 2 * 60 * 60 * 1000;
const RETENTION_MS = 90 * 24 * 60 * 60 * 1000;
const BATCH = 500;

/** Cleanup cron (every 10 min). `now` is injectable so tests can fast-forward time. */
export async function runCleanup(env: Env, now = Date.now()) {
  const ttlMs = Number(env.OUTPUT_TTL_MIN) * 60 * 1000;

  // 1. Expire finished outputs past the TTL.
  const done = await env.DB.prepare(
    "SELECT id, output_key FROM jobs WHERE status = 'done' AND updated_at < ? LIMIT ?",
  )
    .bind(now - ttlMs, BATCH)
    .all<{ id: string; output_key: string | null }>();
  const doneKeys = done.results.map((r) => r.output_key).filter((k): k is string => !!k);
  if (doneKeys.length) await env.FILES.delete(doneKeys);
  for (const r of done.results) {
    await env.DB.prepare(
      "UPDATE jobs SET status = 'expired', output_key = NULL, download_name = NULL, updated_at = ? WHERE id = ?",
    )
      .bind(now, r.id)
      .run();
  }

  // 2. Stale jobs (stuck or failed for over 2 h): delete leftovers, mark expired.
  const stale = await env.DB.prepare(
    "SELECT id, status, input_key, output_key FROM jobs WHERE status IN ('failed','queued','processing') AND created_at < ? LIMIT ?",
  )
    .bind(now - STALE_MS, BATCH)
    .all<{ id: string; status: string; input_key: string | null; output_key: string | null }>();
  const staleKeys = stale.results.flatMap((r) => [`in/${r.id}`, `out/${r.id}.pdf`]);
  if (staleKeys.length) await env.FILES.delete(staleKeys);
  for (const r of stale.results) {
    await env.DB.prepare(
      `UPDATE jobs SET status = 'expired', error_code = COALESCE(error_code, 'INTERNAL'), input_key = NULL,
        output_key = NULL, download_name = NULL, updated_at = ? WHERE id = ?`,
    )
      .bind(now, r.id)
      .run();
  }

  // 3. Drop rows older than 90 days.
  const old = await env.DB.prepare("DELETE FROM jobs WHERE created_at < ?").bind(now - RETENTION_MS).run();

  log({ evt: "cleanup", expired: done.results.length, stale: stale.results.length, deleted: old.meta.changes ?? 0 });
}
