// Sizing-test helper (enabled with SIZING=1). Samples cgroup v2 memory every 250 ms.
// "workingSet" = memory.current - inactive_file, the same figure `docker stats` shows.
import { readFileSync } from "node:fs";

const CG = "/sys/fs/cgroup";
let maxWorkingSet = 0;
let maxAnon = 0;

function read() {
  try {
    const current = Number(readFileSync(`${CG}/memory.current`, "utf8"));
    const stat = Object.fromEntries(
      readFileSync(`${CG}/memory.stat`, "utf8").trim().split("\n").map((l) => { const [k, v] = l.split(" "); return [k, Number(v)]; }),
    );
    maxWorkingSet = Math.max(maxWorkingSet, current - (stat.inactive_file || 0));
    maxAnon = Math.max(maxAnon, (stat.anon || 0) + (stat.shmem || 0));
  } catch {}
}

export function startSampler() {
  setInterval(read, 250).unref();
}

export function sampleStats() {
  let peak = null;
  try { peak = Number(readFileSync(`${CG}/memory.peak`, "utf8")); } catch {}
  return { maxWorkingSetBytes: maxWorkingSet, maxAnonBytes: maxAnon, cgroupPeakBytes: peak };
}
