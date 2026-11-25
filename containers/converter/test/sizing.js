// Memory sizing test (plan 7.7). Gates the 1 vCPU / 3 GiB instance choice.
// Run from containers/converter:  node test/sizing.js
// Prereqs: fixtures generated with `make-fixtures.sh --large`.
//
// Each file runs in a FRESH container limited to --cpus=1 --memory=3g --memory-swap=3g, so cgroup
// counters start from zero. The server samples cgroup v2 memory every 250 ms (SIZING=1).
// Pass: no OOM and peak working set <= 2.4 GiB (80% of 3 GiB).
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const FIX = join(HERE, "fixtures");
const ART = join(HERE, "artifacts");
const IMAGE = process.env.IMAGE || "pdfferry-converter:dev";
const NAME = "pdfferry-conv-sizing";
const PORT = 18081;
const BASE = `http://127.0.0.1:${PORT}`;
const LIMIT = 3 * 1024 ** 3;
const PASS_BYTES = 0.8 * LIMIT;
const MEMORY = process.env.MEMORY || "3g";

const docker = (...a) => execFileSync("docker", a, { encoding: "utf8" });
const gib = (b) => Math.round((b / 1024 ** 3) * 1000) / 1000;

async function runOne(fixture, query) {
  try { docker("rm", "-f", NAME); } catch {}
  docker("run", "-d", "--name", NAME, "--platform", "linux/amd64", "--cpus=1", `--memory=${MEMORY}`, `--memory-swap=${MEMORY}`,
    "-e", "SIZING=1", "-e", "CONVERT_TIMEOUT_S=7200", "-e", "MAX_INPUT_MB=200", "-p", `127.0.0.1:${PORT}:8080`, IMAGE);
  for (let i = 0; i < 60; i++) {
    try { if ((await fetch(`${BASE}/health`)).ok) break; } catch {}
    await new Promise((r) => setTimeout(r, 1000));
  }
  const body = readFileSync(join(FIX, fixture));
  const t0 = Date.now();
  let status, outBytes = 0, code;
  try {
    const res = await fetch(`${BASE}/convert?${query}`, { method: "POST", body, signal: AbortSignal.timeout(7_500_000) });
    status = res.status;
    const buf = Buffer.from(await res.arrayBuffer());
    if (status === 200) outBytes = buf.length;
    else code = buf.toString().slice(0, 100);
  } catch (e) {
    status = "error";
    code = String(e.message || e);
  }
  const wallMs = Date.now() - t0;
  let stats = {};
  try { stats = await (await fetch(`${BASE}/stats`)).json(); } catch {}
  const oomKilled = docker("inspect", "-f", "{{.State.OOMKilled}}", NAME).trim() === "true";
  const logs = docker("logs", NAME);
  try { docker("rm", "-f", NAME); } catch {}
  const oomInLogs = /"oom":true/.test(logs);
  const peak = stats.maxWorkingSetBytes ?? null;
  return {
    fixture,
    query,
    inputBytes: statSync(join(FIX, fixture)).size,
    status,
    code,
    outBytes,
    wallMs,
    peakWorkingSetGiB: peak != null ? gib(peak) : null,
    peakAnonGiB: stats.maxAnonBytes != null ? gib(stats.maxAnonBytes) : null,
    cgroupPeakGiB: stats.cgroupPeakBytes != null ? gib(stats.cgroupPeakBytes) : null,
    oom: oomKilled || oomInLogs,
    pass: status === 200 && !(oomKilled || oomInLogs) && peak != null && peak <= PASS_BYTES,
  };
}

mkdirSync(ART, { recursive: true });
const results = [];
for (const [fixture, query] of [
  ["large.epub", "from=epub&paper=a4&font=m"],
  ["large.cbz", "from=cbz&paper=fit"],
]) {
  console.log(`running ${fixture} ...`);
  const r = await runOne(fixture, query);
  console.log(JSON.stringify(r));
  results.push(r);
}
const report = {
  date: new Date().toISOString(),
  limit: `--cpus=1 --memory=${MEMORY} --memory-swap=${MEMORY}`,
  passThresholdGiB: gib(PASS_BYTES),
  note: "Run under linux/amd64 emulation on Apple Silicon: memory figures are valid, wall times are upper bounds.",
  results,
  pass: results.every((r) => r.pass),
};
writeFileSync(join(ART, "sizing.json"), JSON.stringify(report, null, 2));
console.log(report.pass ? "SIZING PASS" : "SIZING FAIL");
process.exit(report.pass ? 0 : 1);
