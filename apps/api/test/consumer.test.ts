import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { MAX_ATTEMPTS, processJob, type ConverterStub } from "../src/consumer";
import { getJob } from "../src/lib/jobs";
import { insertTestJob } from "./helpers";

const PDF = new TextEncoder().encode("%PDF-1.7 " + "x".repeat(3000));

/** Fake container fleet: each instance handles one job at a time, like the real server. */
function fleet(delayMs = 0, respond: () => Response = pdfResponse) {
  const busy = [false, false, false];
  const calls: number[] = [];
  const getStub = (i: number): ConverterStub => ({
    async fetch(_url, init) {
      calls.push(i);
      if (busy[i]) return Response.json({ code: "BUSY" }, { status: 503 });
      busy[i] = true;
      try {
        await new Response(init?.body).arrayBuffer(); // consume the upload
        if (delayMs) await new Promise((r) => setTimeout(r, delayMs));
        return respond();
      } finally {
        busy[i] = false;
      }
    },
  });
  return { getStub, calls };
}

function pdfResponse() {
  return new Response(PDF, { headers: { "Content-Type": "application/pdf", "Content-Length": String(PDF.byteLength) } });
}

describe("queue consumer", () => {
  it("converts a job: stores output, deletes input, marks done", async () => {
    const id = await insertTestJob({ withInput: true });
    const out = await processJob(env, id, fleet().getStub);
    expect(out).toEqual({ kind: "ack", status: "done", instance: 0 });
    const job = await getJob(env.DB, id);
    expect(job).toMatchObject({ status: "done", output_bytes: PDF.byteLength, instance: 0, attempts: 1 });
    expect(await env.FILES.get(`in/${id}`)).toBeNull();
    expect((await env.FILES.get(`out/${id}.pdf`))?.size).toBe(PDF.byteLength);
  });

  it("routing: 10 sequential jobs all land on conv-0", async () => {
    const f = fleet();
    for (let n = 0; n < 10; n++) {
      const id = await insertTestJob({ withInput: true });
      expect(await processJob(env, id, f.getStub)).toMatchObject({ status: "done", instance: 0 });
    }
    expect(new Set(f.calls)).toEqual(new Set([0]));
  });

  it("routing: 3 concurrent jobs use conv-0, conv-1 and conv-2", async () => {
    const f = fleet(50);
    const ids = await Promise.all([0, 1, 2].map(() => insertTestJob({ withInput: true })));
    const outs = await Promise.all(ids.map((id) => processJob(env, id, f.getStub)));
    const used = outs.map((o) => (o.kind === "ack" ? o.instance : -1)).sort();
    expect(used).toEqual([0, 1, 2]);
  });

  it("requeues without using an attempt when every instance is busy", async () => {
    const id = await insertTestJob({ withInput: true });
    const allBusy = () => ({ fetch: async () => Response.json({ code: "BUSY" }, { status: 503 }) });
    expect(await processJob(env, id, allBusy)).toEqual({ kind: "requeue", delaySeconds: 10 });
    expect(await getJob(env.DB, id)).toMatchObject({ status: "queued", attempts: 0 });
  });

  it("final failure for known error codes (no retry)", async () => {
    const id = await insertTestJob({ withInput: true });
    const f = fleet(0, () => Response.json({ code: "DRM_PROTECTED" }, { status: 422 }));
    expect(await processJob(env, id, f.getStub)).toMatchObject({ kind: "ack", status: "failed", code: "DRM_PROTECTED" });
    expect(await getJob(env.DB, id)).toMatchObject({ status: "failed", error_code: "DRM_PROTECTED", download_name: null });
    expect(await env.FILES.get(`in/${id}`)).toBeNull();
  });

  it("retries unknown failures, then fails INTERNAL after the last attempt", async () => {
    const id = await insertTestJob({ withInput: true });
    const f = fleet(0, () => Response.json({ code: "INTERNAL" }, { status: 500 }));
    for (let a = 1; a < MAX_ATTEMPTS; a++) {
      expect(await processJob(env, id, f.getStub)).toEqual({ kind: "retry", delaySeconds: 15 });
    }
    expect(await processJob(env, id, f.getStub)).toMatchObject({ status: "failed", code: "INTERNAL" });
    expect(await getJob(env.DB, id)).toMatchObject({ status: "failed", attempts: MAX_ATTEMPTS });
  });

  it("retries when the container can't be reached", async () => {
    const id = await insertTestJob({ withInput: true });
    const broken = () => ({ fetch: async () => { throw new Error("container failed to start"); } });
    expect(await processJob(env, id, broken)).toEqual({ kind: "retry", delaySeconds: 15 });
  });

  it("skips jobs that are already finished", async () => {
    const id = await insertTestJob({ status: "done" });
    expect(await processJob(env, id, fleet().getStub)).toEqual({ kind: "ack", status: "skipped" });
  });
});
