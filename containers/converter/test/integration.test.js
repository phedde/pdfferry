// Integration tests against a local `docker run` of the converter image.
// Run from containers/converter:  node --test test/integration.test.js
// Prereqs: image `pdfferry-converter:dev` built, fixtures generated (see make-fixtures.sh).
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const FIX = join(HERE, "fixtures");
const ART = join(HERE, "artifacts");
const OUT = join(ART, "out");
const IMAGE = process.env.IMAGE || "pdfferry-converter:dev";
const NAME = "pdfferry-conv-test";
const PORT = 18080;
const BASE = `http://127.0.0.1:${PORT}`;

const docker = (...args) => execFileSync("docker", args, { encoding: "utf8" });

async function convert(fixture, query) {
  const body = readFileSync(join(FIX, fixture));
  const res = await fetch(`${BASE}/convert?${query}`, { method: "POST", body });
  const buf = Buffer.from(await res.arrayBuffer());
  return { status: res.status, type: res.headers.get("content-type"), length: res.headers.get("content-length"), buf };
}

function pdfPages(file) {
  const info = docker("exec", NAME, "pdfinfo", `/work/artifacts/out/${file}`);
  return Number(info.match(/^Pages:\s+(\d+)/m)[1]);
}

before(async () => {
  mkdirSync(OUT, { recursive: true });
  try { docker("rm", "-f", NAME); } catch {}
  docker("run", "-d", "--name", NAME, "--platform", "linux/amd64", "--cpus=1", "--memory=3g", "--memory-swap=3g",
    "-p", `127.0.0.1:${PORT}:8080`, "-v", `${HERE}:/work`, IMAGE);
  for (let i = 0; i < 60; i++) {
    try {
      const r = await fetch(`${BASE}/health`);
      if (r.ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new Error("converter did not become healthy");
});

after(() => {
  try { writeFileSync(join(ART, "container.log"), docker("logs", NAME)); } catch {}
  try { docker("rm", "-f", NAME); } catch {}
});

describe("converter", { concurrency: false }, () => {
  it("health reports the calibre version", async () => {
    const r = await (await fetch(`${BASE}/health`)).json();
    assert.equal(r.ok, true);
    assert.match(r.calibre, /^\d+\.\d+/);
  });

  const valid = [
    ["sample.epub", "from=epub&paper=a4&font=m"],
    ["sample.epub", "from=epub&paper=ereader6&font=l", "sample-ereader6.pdf"],
    ["sample.mobi", "from=mobi&paper=letter&font=s"],
    ["sample.azw3", "from=azw3&paper=a5&font=m"],
    ["sample.fb2", "from=fb2&paper=ereader7&font=m"],
    ["sample.fb2.zip", "from=fb2&paper=a4&font=m", "sample-fb2zip.pdf"],
    ["font-obf.epub", "from=epub&paper=a4&font=m"],
    ["sample.cbz", "from=cbz&paper=fit", "sample-cbz.pdf", 10],
    ["sample.cbz", "from=cbz&paper=a4", "sample-cbz-a4.pdf", 10],
    ["mixed.cbz", "from=cbz&paper=fit", "mixed-cbz.pdf", 4],
    ["sample.djvu", "from=djvu", "sample-djvu.pdf", 1],
    ["sample.cbr", "from=cbr&paper=fit", "sample-cbr.pdf", 3],
  ];
  for (const [fixture, query, outName, pages] of valid) {
    const out = outName || fixture.replace(/\.[^.]+$/, "") + ".pdf";
    const skip = existsSync(join(FIX, fixture)) ? false : "fixture missing (`rar` not available); human will provide one";
    it(`${fixture} (${query}) -> PDF`, { skip }, async () => {
      const r = await convert(fixture, query);
      assert.equal(r.status, 200, r.buf.toString().slice(0, 200));
      assert.equal(r.type, "application/pdf");
      assert.equal(Number(r.length), r.buf.length, "Content-Length must be set and exact");
      assert.equal(r.buf.subarray(0, 5).toString(), "%PDF-");
      writeFileSync(join(OUT, out), r.buf);
      const n = pdfPages(out);
      if (pages) assert.equal(n, pages);
      else assert.ok(n >= 1);
    });
  }

  it("arabic.epub -> PDF and renders page 1 for human review", async () => {
    const r = await convert("arabic.epub", "from=epub&paper=a5&font=m");
    assert.equal(r.status, 200);
    writeFileSync(join(OUT, "arabic.pdf"), r.buf);
    assert.ok(pdfPages("arabic.pdf") >= 1);
    docker("exec", NAME, "pdftoppm", "-png", "-r", "80", "-f", "1", "-l", "1", "-singlefile",
      "/work/artifacts/out/arabic.pdf", "/work/artifacts/arabic-p1");
    assert.ok(existsSync(join(ART, "arabic-p1.png")));
    // Page 1 is calibre's generated cover; page 2 shows body text for the letter-joining check.
    docker("exec", NAME, "pdftoppm", "-png", "-r", "80", "-f", "2", "-l", "2", "-singlefile",
      "/work/artifacts/out/arabic.pdf", "/work/artifacts/arabic-p2");
  });

  for (const [fixture, query] of [
    ["drm-adept.epub", "from=epub"],
    ["drm-enc.epub", "from=epub"],
    ["drm.mobi", "from=mobi"],
  ]) {
    it(`${fixture} -> 422 DRM_PROTECTED`, async () => {
      const r = await convert(fixture, query);
      assert.equal(r.status, 422);
      assert.deepEqual(JSON.parse(r.buf.toString()), { code: "DRM_PROTECTED" });
    });
  }

  it("bomb.cbz -> 422 ARCHIVE_TOO_LARGE", async () => {
    const r = await convert("bomb.cbz", "from=cbz");
    assert.equal(r.status, 422);
    assert.deepEqual(JSON.parse(r.buf.toString()), { code: "ARCHIVE_TOO_LARGE" });
  });

  it("traversal.cbz -> 422 CORRUPT_FILE", async () => {
    const r = await convert("traversal.cbz", "from=cbz");
    assert.equal(r.status, 422);
    assert.deepEqual(JSON.parse(r.buf.toString()), { code: "CORRUPT_FILE" });
  });

  it("wrong magic (PNG as epub) -> 415 UNSUPPORTED_FORMAT", async () => {
    const r = await convert("not-epub.png", "from=epub");
    assert.equal(r.status, 415);
    assert.deepEqual(JSON.parse(r.buf.toString()), { code: "UNSUPPORTED_FORMAT" });
  });

  it("epub sent as mobi -> 415", async () => {
    const r = await convert("sample.epub", "from=mobi");
    assert.equal(r.status, 415);
  });

  it("invalid options -> 400", async () => {
    assert.equal((await convert("sample.epub", "from=epub&paper=fit")).status, 400);
    assert.equal((await convert("sample.epub", "from=pdf")).status, 400);
  });

  it("a second concurrent request -> 503 BUSY", async () => {
    const first = convert("sample.epub", "from=epub&paper=a4&font=m");
    await new Promise((r) => setTimeout(r, 400));
    const second = await convert("sample.djvu", "from=djvu");
    assert.equal(second.status, 503);
    assert.deepEqual(JSON.parse(second.buf.toString()), { code: "BUSY" });
    assert.equal((await first).status, 200);
  });

  it("logs never contain file names", () => {
    const logs = docker("logs", NAME);
    for (const name of ["sample", "arabic", "drm-adept", "Sample Book"]) assert.ok(!logs.includes(name), `log leaked "${name}"`);
  });
});
