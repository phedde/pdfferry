// Converter HTTP server. One job at a time per instance; a second request gets 503 BUSY.
import http from "node:http";
import { randomUUID } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import { execFile } from "node:child_process";
import { detect } from "./detect.js";
import { hasDrm } from "./drm.js";
import { convert } from "./convert.js";
import { ENGINE, FONTS, JOBS_DIR, MAX_INPUT_BYTES, PAPERS, PORT, SERVER_FORMATS } from "./limits.js";
import { startSampler, sampleStats } from "./memstats.js";

const STATUS = { UNSUPPORTED_FORMAT: 415, DRM_PROTECTED: 422, CORRUPT_FILE: 422, ARCHIVE_TOO_LARGE: 422, TIMEOUT: 504, FILE_TOO_LARGE: 413, INVALID_OPTIONS: 400, INTERNAL: 500 };
const DEFAULT_PAPER = { calibre: "a4", comic: "fit", djvu: "a4" };

let busy = false;
// Resolved once at startup; /health waits for it (max 15 s) so the first check reports the real version.
const calibreVersion = new Promise((resolve) => {
  execFile("ebook-convert", ["--version"], (err, out) => {
    resolve(err ? "unknown" : (out.match(/\d+\.\d+(\.\d+)?/) || ["unknown"])[0]);
  });
});
const withTimeout = (p, ms, fallback) => Promise.race([p, new Promise((r) => setTimeout(() => r(fallback), ms))]);

// Structured logs only: never file contents or filenames.
const log = (o) => console.log(JSON.stringify({ t: Date.now(), ...o }));

function json(res, status, body) {
  const s = JSON.stringify(body);
  res.writeHead(status, { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(s) });
  res.end(s);
}

async function handleConvert(req, res, url) {
  const format = url.searchParams.get("from");
  if (!SERVER_FORMATS.includes(format)) return json(res, 400, { code: "INVALID_OPTIONS" });
  const engine = ENGINE[format];
  const paper = url.searchParams.get("paper") || DEFAULT_PAPER[engine];
  const font = url.searchParams.get("font") || "m";
  if (!PAPERS[engine].includes(paper) || !FONTS.includes(font)) return json(res, 400, { code: "INVALID_OPTIONS" });
  const declared = Number(req.headers["content-length"] || 0);
  if (declared > MAX_INPUT_BYTES) {
    req.resume();
    return json(res, 413, { code: "FILE_TOO_LARGE" });
  }

  const jobId = String(req.headers["x-job-id"] || "").slice(0, 64) || randomUUID();
  const jobDir = join(JOBS_DIR, randomUUID());
  const input = join(jobDir, `input.${format}`);
  const t0 = Date.now();
  let result = { ok: false, code: "INTERNAL" };
  let bytes = 0;
  try {
    await mkdir(jobDir, { recursive: true });
    // Stream the upload to disk, enforcing the size cap on actual bytes.
    let tooLarge = false;
    req.on("data", (c) => {
      bytes += c.length;
      if (bytes > MAX_INPUT_BYTES && !tooLarge) {
        tooLarge = true;
        req.destroy();
      }
    });
    try {
      await pipeline(req, createWriteStream(input));
    } catch {
      if (!tooLarge) throw new Error("upload failed");
    }
    if (tooLarge) result = { ok: false, code: "FILE_TOO_LARGE" };
    else {
      const detected = await detect(input, format);
      if (!detected.ok) result = { ok: false, code: "UNSUPPORTED_FORMAT" };
      else if (await hasDrm(input, format, detected.zip)) result = { ok: false, code: "DRM_PROTECTED" };
      else result = await convert({ jobDir, input, format, paper, font, detected });
    }
  } catch (e) {
    result = { ok: false, code: "INTERNAL" };
  }

  const ms = Date.now() - t0;
  if (!result.ok) {
    log({ evt: "convert_failed", jobId, format, bytes, ms, code: result.code, ...(result.oom ? { oom: true } : {}) });
    await rm(jobDir, { recursive: true, force: true });
    if (!res.headersSent && !res.destroyed) json(res, STATUS[result.code] ?? 500, { code: result.code });
    return;
  }
  try {
    const { size } = await stat(result.output);
    log({ evt: "convert_ok", jobId, format, bytes, outBytes: size, ms });
    res.writeHead(200, { "Content-Type": "application/pdf", "Content-Length": size });
    await pipeline(createReadStream(result.output), res);
  } catch {
    if (!res.headersSent) json(res, 500, { code: "INTERNAL" });
    else res.destroy();
  } finally {
    await rm(jobDir, { recursive: true, force: true });
  }
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://converter");
  if (req.method === "GET" && url.pathname === "/health") return json(res, 200, { ok: true, calibre: await withTimeout(calibreVersion, 15000, "unknown") });
  if (req.method === "GET" && url.pathname === "/stats" && process.env.SIZING === "1") return json(res, 200, sampleStats());
  if (req.method !== "POST" || url.pathname !== "/convert") return json(res, 404, { code: "NOT_FOUND" });
  if (busy) {
    req.resume();
    return json(res, 503, { code: "BUSY" });
  }
  busy = true;
  try {
    await handleConvert(req, res, url);
  } finally {
    busy = false;
  }
});

server.requestTimeout = 0; // uploads can be slow; the conversion timeout is enforced per process
server.listen(PORT, () => log({ evt: "listening", port: PORT }));
if (process.env.SIZING === "1") startSampler();
