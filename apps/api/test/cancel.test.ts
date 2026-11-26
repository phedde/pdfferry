import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { processJob, type ConverterStub } from "../src/consumer";
import { getJob } from "../src/lib/jobs";
import { call, insertTestJob } from "./helpers";

const PDF = new TextEncoder().encode("%PDF-1.7 " + "x".repeat(3000));
const del = (id: string) => call(new Request(`http://localhost/api/jobs/${id}`, { method: "DELETE" }));

describe("DELETE /api/jobs/:id (cancel)", () => {
  it("cancels a queued job and deletes its upload", async () => {
    const id = await insertTestJob({ status: "queued", withInput: true });
    const res = await del(id);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: "failed", errorCode: "CANCELLED" });
    expect(await getJob(env.DB, id)).toMatchObject({ status: "failed", error_code: "CANCELLED", input_key: null });
    expect(await env.FILES.get(`in/${id}`)).toBeNull();
    // Status reflects the cancel.
    expect(await (await call(new Request(`http://localhost/api/jobs/${id}`))).json()).toEqual({ status: "failed", errorCode: "CANCELLED" });
  });

  it("a cancelled queued job is skipped by the consumer and never reaches a container", async () => {
    const id = await insertTestJob({ status: "queued", withInput: true });
    await del(id);
    let called = false;
    const out = await processJob(env, id, () => ({ fetch: async () => ((called = true), new Response(PDF)) }));
    expect(out).toEqual({ kind: "ack", status: "skipped" });
    expect(called).toBe(false);
  });

  it("cancelling while the container converts throws the result away", async () => {
    const id = await insertTestJob({ status: "queued", withInput: true });
    const stub: ConverterStub = {
      async fetch(_url, init) {
        await new Response(init?.body).arrayBuffer();
        await del(id); // user cancels mid-conversion
        return new Response(PDF, { headers: { "Content-Length": String(PDF.byteLength) } });
      },
    };
    expect(await processJob(env, id, () => stub)).toMatchObject({ kind: "ack", status: "skipped" });
    expect(await getJob(env.DB, id)).toMatchObject({ status: "failed", error_code: "CANCELLED" });
    expect(await env.FILES.get(`out/${id}.pdf`)).toBeNull();
    expect(await env.FILES.get(`in/${id}`)).toBeNull();
  });

  it("doesn't change a finished job", async () => {
    const id = await insertTestJob({ status: "done", withOutput: true });
    expect(await (await del(id)).json()).toEqual({ status: "done" });
    expect((await getJob(env.DB, id))?.status).toBe("done");
    expect(await env.FILES.get(`out/${id}.pdf`)).not.toBeNull();
  });

  it("404 for unknown jobs", async () => {
    expect((await del(crypto.randomUUID())).status).toBe(404);
    expect((await del("nope")).status).toBe(404);
  });
});
