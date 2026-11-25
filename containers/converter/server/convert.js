// Conversion engines. Each runs in its own process group so a timeout kills every child.
import { spawn } from "node:child_process";
import { open, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { readZipEntry } from "./zip.js";
import { CONVERT_TIMEOUT_MS, MIN_PDF_BYTES } from "./limits.js";

const SCRIPTS = new URL("../scripts/", import.meta.url).pathname;

/** Run a command; collects only the last 4 KB of stderr (never logged, only pattern-matched). */
export function run(cmd, args, { cwd, timeoutMs = CONVERT_TIMEOUT_MS } = {}) {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { cwd, detached: true, stdio: ["ignore", "ignore", "pipe"] });
    let stderr = "";
    child.stderr.on("data", (d) => {
      stderr = (stderr + d.toString()).slice(-4096);
    });
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch {}
    }, timeoutMs);
    child.on("error", () => {
      clearTimeout(timer);
      resolve({ code: -1, signal: null, timedOut, stderr });
    });
    child.on("close", (code, signal) => {
      clearTimeout(timer);
      // Make sure no grandchildren survive (calibre spawns worker processes).
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch {}
      resolve({ code, signal, timedOut, stderr });
    });
  });
}

// --- calibre -----------------------------------------------------------------
const FONT_PT = { s: [12, 10], m: [14, 12], l: [18, 15] };
const CALIBRE_PAPER = {
  a4: { args: ["--paper-size", "a4"], margin: 54, numbers: true },
  letter: { args: ["--paper-size", "letter"], margin: 54, numbers: true },
  a5: { args: ["--paper-size", "a5"], margin: 40, numbers: true },
  ereader6: { args: ["--custom-size", "3.6x4.8", "--unit", "inch"], margin: 12, numbers: false },
  ereader7: { args: ["--custom-size", "4.2x5.6", "--unit", "inch"], margin: 14, numbers: false },
};

export function calibreArgs(input, output, paper, font) {
  const p = CALIBRE_PAPER[paper];
  const [def, mono] = FONT_PT[font];
  const m = String(p.margin);
  return [
    input,
    output,
    ...p.args,
    "--pdf-default-font-size", String(def),
    "--pdf-mono-font-size", String(mono),
    "--pdf-page-margin-left", m,
    "--pdf-page-margin-right", m,
    "--pdf-page-margin-top", m,
    "--pdf-page-margin-bottom", m,
    ...(p.numbers ? ["--pdf-page-numbers"] : []),
    "--preserve-cover-aspect-ratio",
  ];
}

const COMIC_EXIT = { 3: "ARCHIVE_TOO_LARGE", 4: "CORRUPT_FILE" };

function failure(r) {
  if (r.timedOut) return { ok: false, code: "TIMEOUT" };
  // SIGKILL we did not send = the kernel OOM killer.
  if (r.signal === "SIGKILL") return { ok: false, code: "CORRUPT_FILE", oom: true };
  return { ok: false, code: "CORRUPT_FILE" };
}

/**
 * Convert jobDir/input.<ext> to jobDir/output.pdf.
 * Returns { ok: true, output } or { ok: false, code, oom? }.
 */
export async function convert({ jobDir, input, format, paper, font, detected }) {
  const output = join(jobDir, "output.pdf");
  let r;
  if (format === "djvu") {
    r = await run("ddjvu", ["-format=pdf", "-quality=85", input, output], { cwd: jobDir });
  } else if (format === "cbz" || format === "cbr") {
    r = await run("python3", ["-I", join(SCRIPTS, "comic2pdf.py"), input, output, paper, format], { cwd: jobDir });
    if (r.code in COMIC_EXIT && !r.timedOut) return { ok: false, code: COMIC_EXIT[r.code] };
  } else {
    let src = input;
    if (format === "fb2" && detected?.fb2Entry) {
      // .fb2.zip: hand calibre the inner .fb2 file.
      const data = await readZipEntry(input, detected.fb2Entry, 300 * 1024 * 1024);
      if (!data) return { ok: false, code: "CORRUPT_FILE" };
      src = join(jobDir, "inner.fb2");
      await writeFile(src, data);
    }
    r = await run("ebook-convert", calibreArgs(src, output, paper, font), { cwd: jobDir });
    if (r.code !== 0 && /DRMError/.test(r.stderr)) return { ok: false, code: "DRM_PROTECTED" };
  }
  if (r.code !== 0) return failure(r);
  return (await isPdf(output)) ? { ok: true, output } : { ok: false, code: "CORRUPT_FILE" };
}

export async function isPdf(path) {
  try {
    const s = await stat(path);
    if (s.size <= MIN_PDF_BYTES) return false;
    const fh = await open(path, "r");
    try {
      const b = Buffer.alloc(5);
      await fh.read(b, 0, 5, 0);
      return b.toString("latin1") === "%PDF-";
    } finally {
      await fh.close();
    }
  } catch {
    return false;
  }
}
