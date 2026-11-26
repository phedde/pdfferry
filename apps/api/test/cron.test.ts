import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { runCleanup } from "../src/cron";
import { getJob } from "../src/lib/jobs";
import { insertTestJob } from "./helpers";

const MIN = 60 * 1000;

describe("cleanup cron", () => {
  it("expires outputs only after OUTPUT_TTL_MIN (fast-forwarded clock)", async () => {
    const now = Date.now();
    const id = await insertTestJob({ status: "done", withOutput: true, createdAt: now, updatedAt: now });
    const ttl = Number(env.OUTPUT_TTL_MIN) * MIN;

    await runCleanup(env, now + ttl - MIN); // just before the TTL
    expect((await getJob(env.DB, id))?.status).toBe("done");
    expect(await env.FILES.get(`out/${id}.pdf`)).not.toBeNull();

    await runCleanup(env, now + ttl + MIN); // just after
    expect(await getJob(env.DB, id)).toMatchObject({ status: "expired", output_key: null, download_name: null });
    expect(await env.FILES.get(`out/${id}.pdf`)).toBeNull();
  });

  it("cleans up jobs stuck for over 2 hours", async () => {
    const now = Date.now();
    const id = await insertTestJob({ status: "processing", withInput: true, createdAt: now - 3 * 60 * MIN });
    await runCleanup(env, now);
    expect(await getJob(env.DB, id)).toMatchObject({ status: "expired", error_code: "INTERNAL", input_key: null });
    expect(await env.FILES.get(`in/${id}`)).toBeNull();
  });

  it("deletes rows older than 90 days", async () => {
    const now = Date.now();
    const id = await insertTestJob({ status: "expired", createdAt: now - 91 * 24 * 60 * MIN });
    await runCleanup(env, now);
    expect(await getJob(env.DB, id)).toBeNull();
  });
});
