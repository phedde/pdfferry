import { isErrorCode, type ConvertOptions, type ErrorCode } from "@pdfferry/shared";
import { getJob, markDone, markFailed, markProcessing } from "./lib/jobs";
import { log } from "./lib/log";

export interface ConverterStub {
  fetch(input: string, init?: RequestInit): Promise<Response>;
}
export type StubFactory = (index: number) => ConverterStub;

export const MAX_ATTEMPTS = 3;
const BUSY_REQUEUE_S = 10;
const RETRY_DELAY_S = 15;

export type Outcome =
  | { kind: "ack"; status: "done" | "failed" | "skipped"; instance?: number; code?: ErrorCode }
  | { kind: "retry"; delaySeconds: number }
  | { kind: "requeue"; delaySeconds: number };

async function cancelBody(res: Response) {
  try {
    await res.body?.cancel();
  } catch {}
}

async function isBusy(res: Response) {
  if (res.status !== 503) return false;
  try {
    const j = (await res.clone().json()) as { code?: string };
    return j.code === "BUSY";
  } catch {
    return false;
  }
}

/**
 * Process one job. Pure enough to unit-test: the container is reached only through `getStub`.
 *
 * Routing is PRIMARY-FIRST: always try conv-0, and only fall through to conv-1, conv-2
 * when the lower instance answers 503 BUSY. Never pick instances at random: random routing
 * keeps every instance awake, and awake instances are billed for memory even when idle.
 */
export async function processJob(env: Env, jobId: string, getStub: StubFactory): Promise<Outcome> {
  const job = await getJob(env.DB, jobId);
  if (!job || (job.status !== "queued" && job.status !== "processing")) return { kind: "ack", status: "skipped" };
  if (!job.input_key) {
    await markFailed(env.DB, jobId, "INTERNAL");
    return { kind: "ack", status: "failed", code: "INTERNAL" };
  }

  if (!(await markProcessing(env.DB, jobId))) return { kind: "ack", status: "skipped" };
  const attempt = job.attempts + 1;
  const opts = JSON.parse(job.options_json) as ConvertOptions;
  const qs = new URLSearchParams({ from: job.source_format, paper: opts.paper, font: opts.font });
  const t0 = Date.now();
  const instances = Number(env.CONTAINER_INSTANCES) || 1;

  let res: Response | null = null;
  let instance = -1;
  let allBusy = true;
  for (let i = 0; i < instances; i++) {
    // Re-read the object for every attempt: a request body stream can only be consumed once.
    const obj = await env.FILES.get(job.input_key);
    if (!obj) {
      await markFailed(env.DB, jobId, "INTERNAL");
      log({ evt: "job_failed", jobId, format: job.source_format, code: "INTERNAL", reason: "input_missing" });
      return { kind: "ack", status: "failed", code: "INTERNAL" };
    }
    try {
      res = await getStub(i).fetch(`http://converter/convert?${qs}`, {
        method: "POST",
        body: obj.body,
        headers: { "X-Job-Id": jobId, "Content-Type": "application/octet-stream" },
      });
    } catch (e) {
      res = null;
      allBusy = false;
      instance = i;
      log({ evt: "container_error", jobId, instance: i, msg: String(e).slice(0, 200) });
      break;
    }
    instance = i;
    if (await isBusy(res)) {
      await cancelBody(res);
      res = null;
      continue;
    }
    allBusy = false;
    break;
  }
  const durationMs = Date.now() - t0;

  // Every instance busy. Requeue as a NEW delayed message so it doesn't use up queue retries,
  // and undo the attempt counter: being busy is not the job's fault.
  if (allBusy) {
    await env.DB.prepare(
      "UPDATE jobs SET status = 'queued', attempts = attempts - 1, updated_at = ? WHERE id = ? AND status = 'processing'",
    )
      .bind(Date.now(), jobId)
      .run();
    log({ evt: "all_busy", jobId, format: job.source_format });
    return { kind: "requeue", delaySeconds: BUSY_REQUEUE_S };
  }

  if (res && res.status === 200) {
    const len = Number(res.headers.get("Content-Length"));
    if (!res.body || !Number.isInteger(len) || len <= 0) {
      await cancelBody(res);
      return failOrRetry(env, jobId, job.input_key, attempt, instance, durationMs, job.source_format);
    }
    // Cancelled while converting? Throw the result away instead of storing it.
    if ((await getJob(env.DB, jobId))?.status !== "processing") {
      await cancelBody(res);
      await env.FILES.delete(job.input_key);
      log({ evt: "job_discarded", jobId, format: job.source_format, ms: durationMs, instance });
      return { kind: "ack", status: "skipped", instance };
    }
    const { readable, writable } = new FixedLengthStream(len);
    await Promise.all([
      env.FILES.put(job.output_key!, readable, { httpMetadata: { contentType: "application/pdf" } }),
      res.body.pipeTo(writable),
    ]);
    await env.FILES.delete(job.input_key);
    if (!(await markDone(env.DB, jobId, { outputBytes: len, durationMs, instance }))) {
      // Cancelled during the upload to R2: remove the orphaned output.
      await env.FILES.delete(job.output_key!);
      log({ evt: "job_discarded", jobId, format: job.source_format, ms: durationMs, instance });
      return { kind: "ack", status: "skipped", instance };
    }
    log({ evt: "job_done", jobId, format: job.source_format, bytes: len, ms: durationMs, instance });
    return { kind: "ack", status: "done", instance };
  }

  // Known conversion failure (bad file, DRM, timeout...): final, don't retry.
  if (res && res.status >= 400 && res.status !== 500 && res.status !== 503) {
    let code: ErrorCode = "INTERNAL";
    try {
      const j = (await res.json()) as { code?: string };
      if (isErrorCode(j.code)) code = j.code;
    } catch {}
    if (code !== "INTERNAL") {
      await env.FILES.delete(job.input_key);
      await markFailed(env.DB, jobId, code, { durationMs, instance });
      log({ evt: "job_failed", jobId, format: job.source_format, code, ms: durationMs, instance });
      return { kind: "ack", status: "failed", code, instance };
    }
  } else if (res) {
    await cancelBody(res);
  }
  return failOrRetry(env, jobId, job.input_key, attempt, instance, durationMs, job.source_format);
}

async function failOrRetry(
  env: Env,
  jobId: string,
  inputKey: string,
  attempt: number,
  instance: number,
  durationMs: number,
  format: string,
): Promise<Outcome> {
  if (attempt < MAX_ATTEMPTS) {
    log({ evt: "job_retry", jobId, format, attempt, instance });
    return { kind: "retry", delaySeconds: RETRY_DELAY_S };
  }
  await env.FILES.delete(inputKey);
  await markFailed(env.DB, jobId, "INTERNAL", { durationMs, instance });
  log({ evt: "job_failed", jobId, format, code: "INTERNAL", attempt, instance });
  return { kind: "ack", status: "failed", code: "INTERNAL", instance };
}

/** Queue handler: one message per batch (max_batch_size = 1), but loop defensively. */
export async function handleBatch(batch: MessageBatch<{ jobId: string }>, env: Env, getStub: StubFactory) {
  for (const msg of batch.messages) {
    try {
      const out = await processJob(env, msg.body.jobId, getStub);
      if (out.kind === "retry") msg.retry({ delaySeconds: out.delaySeconds });
      else {
        if (out.kind === "requeue") await env.JOBS.send({ jobId: msg.body.jobId }, { delaySeconds: out.delaySeconds });
        msg.ack();
      }
    } catch (e) {
      log({ evt: "consumer_error", jobId: msg.body.jobId, msg: String(e).slice(0, 200) });
      msg.retry({ delaySeconds: RETRY_DELAY_S });
    }
  }
}
