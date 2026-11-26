import { useEffect, useRef, useState } from "preact/hooks";
import { FORMAT_META, formatFromFilename, SERVER_FORMATS, type ServerFormat } from "@pdfferry/shared/formats";
import { DEFAULT_OPTIONS, ENGINE_PAPERS, type FontSize, type PaperPreset } from "@pdfferry/shared/options";
import { ApiError, cancelJob, pollJob, SessionManager, uploadFile } from "../lib/api";
import type { Strings } from "../i18n";

const MAX_FILES = 5;
const COLD_START_MS = 8000;

type ItemStatus = "waiting" | "uploading" | "queued" | "processing" | "done" | "error" | "cancelled";
interface Item {
  id: number;
  file: File;
  format: ServerFormat;
  status: ItemStatus;
  pct: number;
  coldStart: boolean;
  error?: string;
  downloadUrl?: string;
  outputBytes?: number;
}

export interface ConverterToolProps {
  /** Format this page converts, or "auto" (home page: detect by extension). */
  format: ServerFormat | "auto";
  locale: "en" | "ar";
  t: Pick<Strings, "tool" | "errors">;
  siteKey: string;
  maxMb: number;
}

const fmt = (s: string, v: Record<string, string | number> = {}) => s.replace(/\{(\w+)\}/g, (_, k) => String(v[k] ?? `{${k}}`));
const fmtSize = (b: number) => (b >= 1048576 ? `${(b / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1024))} KB`);

let nextId = 1;

export default function ConverterTool({ format, locale, t, siteKey, maxMb }: ConverterToolProps) {
  const engine = format === "auto" ? null : FORMAT_META[format].engine;
  const paperChoices: (PaperPreset | "auto")[] =
    engine === null ? ["auto", "a4", "letter", "a5", "ereader6", "ereader7", "fit"] : [...ENGINE_PAPERS[engine]];
  const showPaper = engine !== "djvu";
  const showFont = engine === null || engine === "calibre";

  const [items, setItems] = useState<Item[]>([]);
  const [paper, setPaper] = useState<PaperPreset | "auto">(engine === null ? "auto" : DEFAULT_OPTIONS[engine].paper);
  const [font, setFont] = useState<FontSize>("m");
  const [running, setRunning] = useState(false);
  const [notice, setNotice] = useState("");
  const [live, setLive] = useState("");
  const [dragging, setDragging] = useState(false);

  const inputRef = useRef<HTMLInputElement>(null);
  const turnstileRef = useRef<HTMLDivElement>(null);
  const sessionRef = useRef<SessionManager | null>(null);
  const itemsRef = useRef(items);
  itemsRef.current = items;
  /** The file being converted right now: lets Cancel abort its upload or polling and cancel the job. */
  const activeRef = useRef<{ id: number; ctl: AbortController; jobId?: string } | null>(null);

  const formats = format === "auto" ? [...SERVER_FORMATS] : [format];
  // Browsers match only the last extension, so ".fb2.zip" also needs ".zip".
  const accept = [...formats.flatMap((f) => FORMAT_META[f].extensions), ...(formats.includes("fb2") ? [".zip"] : [])].join(",");

  const session = () => (sessionRef.current ??= new SessionManager(siteKey, () => turnstileRef.current, locale));
  const warmUp = () => void session().warmUp().catch(() => {});

  const update = (id: number, patch: Partial<Item>) => setItems((list) => list.map((i) => (i.id === id ? { ...i, ...patch } : i)));

  function addFiles(files: FileList | File[]) {
    warmUp();
    const incoming = Array.from(files);
    const finished = (i: Item) => i.status === "done" || i.status === "error" || i.status === "cancelled";
    const room = MAX_FILES - itemsRef.current.filter((i) => !finished(i)).length;
    const messages: string[] = [];
    const added: Item[] = [];
    for (const file of incoming) {
      const f = formatFromFilename(file.name);
      if (!f || !formats.includes(f)) {
        messages.push(fmt(t.tool.wrongType, { name: file.name }));
        continue;
      }
      if (added.length >= room) {
        messages.push(t.tool.tooMany);
        break;
      }
      const tooBig = file.size > maxMb * 1024 * 1024;
      added.push({
        id: nextId++,
        file,
        format: f,
        status: tooBig ? "error" : "waiting",
        pct: 0,
        coldStart: false,
        error: tooBig ? fmt(t.errors.FILE_TOO_LARGE, { maxMb }) : undefined,
      });
    }
    setNotice(messages.join(" "));
    // Finished items are cleared when files are added (unfinished ones stay, even mid-batch).
    setItems((list) => [...list.filter((i) => !finished(i)), ...added]);
  }

  function optionsFor(f: ServerFormat) {
    const e = FORMAT_META[f].engine;
    const p = paper !== "auto" && ENGINE_PAPERS[e].includes(paper) ? paper : DEFAULT_OPTIONS[e].paper;
    return { paper: p, font };
  }

  function errorText(code: string) {
    const msgs = t.errors as Record<string, string>;
    return fmt(msgs[code] ?? msgs.INTERNAL, { maxMb });
  }

  async function convertOne(item: Item) {
    const name = item.file.name;
    const ctl = new AbortController();
    const active = { id: item.id, ctl, jobId: undefined as string | undefined };
    activeRef.current = active;
    const upload = async () => {
      const token = await session().get();
      if (ctl.signal.aborted) throw new ApiError("CANCELLED");
      return uploadFile(item.file, { format: item.format, ...optionsFor(item.format), locale }, token, (pct) => update(item.id, { pct }), ctl.signal);
    };
    try {
      update(item.id, { status: "uploading", pct: 0 });
      setLive(`${name}: ${fmt(t.tool.status.uploading, { pct: 0 })}`);
      let jobId: string;
      try {
        jobId = await upload();
      } catch (e) {
        if (e instanceof ApiError && e.code === "SESSION_REQUIRED") {
          // Session expired between files: get a fresh one and retry once.
          session().invalidate();
          jobId = await upload();
        } else throw e;
      }
      active.jobId = jobId;
      // Cancelled in the instant between upload and here: cancel the job just created.
      if (ctl.signal.aborted) {
        void cancelJob(jobId);
        throw new ApiError("CANCELLED");
      }
      update(item.id, { status: "queued", pct: 100 });
      setLive(`${name}: ${t.tool.status.queued}`);
      let lastStatus = "queued";
      const done = await pollJob(jobId, (s, elapsed) => {
        const coldStart = s.status === "queued" && elapsed >= COLD_START_MS;
        update(item.id, { status: s.status === "processing" ? "processing" : "queued", coldStart });
        if (s.status !== lastStatus) {
          lastStatus = s.status;
          if (s.status === "processing") setLive(`${name}: ${t.tool.status.processing}`);
        }
      }, ctl.signal);
      update(item.id, { status: "done", downloadUrl: done.downloadUrl, outputBytes: done.outputBytes });
      setLive(`${name}: ${t.tool.status.done}`);
    } catch (e) {
      const code = e instanceof ApiError ? e.code : "INTERNAL";
      if (code === "CANCELLED") {
        update(item.id, { status: "cancelled" });
        setLive(`${name}: ${t.tool.status.cancelled}`);
      } else {
        update(item.id, { status: "error", error: errorText(code) });
        setLive(`${name}: ${errorText(code)}`);
      }
    } finally {
      if (activeRef.current === active) activeRef.current = null;
    }
  }

  /** Stop the file being converted: abort its upload or polling and cancel the job on the server. */
  function cancel(id: number) {
    const a = activeRef.current;
    if (!a || a.id !== id) return;
    a.ctl.abort();
    if (a.jobId) void cancelJob(a.jobId);
    update(id, { status: "cancelled" });
  }

  async function start() {
    if (running) return;
    setRunning(true);
    setNotice("");
    // Sequential: one job per file, one at a time. Re-read the list each time, so files
    // removed or added while the batch runs are respected.
    for (let next = itemsRef.current.find((i) => i.status === "waiting"); next; next = itemsRef.current.find((i) => i.status === "waiting")) {
      await convertOne(next);
      await new Promise((r) => setTimeout(r, 0)); // let state settle before picking the next file
    }
    setRunning(false);
  }

  const waiting = items.filter((i) => i.status === "waiting").length;
  const anyDone = items.some((i) => i.status === "done");

  useEffect(() => {
    // Pre-load Turnstile when the tool scrolls into view on a slow interaction path.
    const el = inputRef.current?.closest("[data-tool]");
    if (!el) return;
    const onFirst = () => warmUp();
    el.addEventListener("pointerenter", onFirst, { once: true });
    el.addEventListener("focusin", onFirst, { once: true });
    return () => {
      el.removeEventListener("pointerenter", onFirst);
      el.removeEventListener("focusin", onFirst);
    };
  }, []);

  const statusLabel = (i: Item) =>
    i.status === "uploading"
      ? fmt(t.tool.status.uploading, { pct: i.pct })
      : i.status === "queued" && i.coldStart
        ? t.tool.status.coldStart
        : t.tool.status[i.status];

  const formatName = format === "auto" ? "" : format.toUpperCase();

  return (
    <div data-tool class="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-6">
      <div
        class={`flex flex-col items-center justify-center rounded-xl border-2 border-dashed px-4 py-10 text-center transition-colors ${
          dragging ? "border-brand-600 bg-brand-50" : "border-slate-300 bg-slate-50"
        }`}
        onDragOver={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragging(false);
          if (e.dataTransfer?.files.length) addFiles(e.dataTransfer.files);
        }}
      >
        <svg class="h-10 w-10 text-brand-600" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true">
          <path d="M12 16V4m0 0-4 4m4-4 4 4M4 16v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2" stroke-linecap="round" stroke-linejoin="round" />
        </svg>
        <p class="mt-3 text-lg font-semibold text-slate-900">
          {formatName ? fmt(t.tool.dropTitleOne, { format: formatName }) : t.tool.dropTitle}
        </p>
        <p class="mt-1 text-sm text-slate-600">{t.tool.orChoose}</p>
        <button
          type="button"
          class="mt-3 rounded-lg bg-brand-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-brand-700 disabled:opacity-60"
          onClick={() => inputRef.current?.click()}
          disabled={running}
        >
          {t.tool.chooseFiles}
        </button>
        <input
          ref={inputRef}
          type="file"
          multiple
          accept={accept}
          class="sr-only"
          tabIndex={-1}
          aria-hidden="true"
          onChange={(e) => {
            const input = e.currentTarget;
            if (input.files?.length) addFiles(input.files);
            input.value = "";
          }}
        />
        <p class="mt-3 text-xs text-slate-500">{fmt(t.tool.limits, { maxMb })}</p>
      </div>

      {(showPaper || showFont) && (
        <div class="mt-4 flex flex-wrap gap-4">
          {showPaper && (
            <label class="flex flex-col gap-1 text-sm font-medium text-slate-700">
              {t.tool.paper}
              <select
                class="self-start rounded-lg border border-slate-300 bg-white py-2 ps-3 pe-9 text-sm text-slate-900 hover:border-slate-400 focus:border-brand-600"
                value={paper}
                disabled={running}
                onChange={(e) => setPaper(e.currentTarget.value as PaperPreset | "auto")}
              >
                {paperChoices.map((p) => (
                  <option value={p}>{p === "auto" ? t.tool.paperAuto : t.tool.paperOptions[p]}</option>
                ))}
              </select>
            </label>
          )}
          {showFont && (
            <label class="flex flex-col gap-1 text-sm font-medium text-slate-700">
              {t.tool.font}
              <select
                class="self-start rounded-lg border border-slate-300 bg-white py-2 ps-3 pe-9 text-sm text-slate-900 hover:border-slate-400 focus:border-brand-600"
                value={font}
                disabled={running}
                onChange={(e) => setFont(e.currentTarget.value as FontSize)}
                aria-describedby={engine === null ? "font-hint" : undefined}
              >
                {(["s", "m", "l"] as const).map((f) => (
                  <option value={f}>{t.tool.fontOptions[f]}</option>
                ))}
              </select>
              {engine === null && (
                <span id="font-hint" class="text-xs font-normal text-slate-500">
                  {t.tool.fontHint}
                </span>
              )}
            </label>
          )}
        </div>
      )}

      {notice && (
        <p class="mt-4 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900" role="alert">
          {notice}
        </p>
      )}

      {items.length > 0 && (
        <ul class="mt-4 divide-y divide-slate-200 rounded-xl border border-slate-200">
          {items.map((i) => (
            <li key={i.id} class="flex flex-wrap items-center gap-3 px-4 py-3">
              <div class="min-w-0 flex-1">
                <p class="truncate text-sm font-medium text-slate-900" dir="auto">
                  {i.file.name}
                </p>
                <p class={`text-xs ${i.status === "error" ? "text-red-700" : "text-slate-500"}`}>
                  {fmtSize(i.file.size)} · {i.status === "error" ? i.error : statusLabel(i)}
                </p>
                {(i.status === "uploading" || i.status === "queued" || i.status === "processing") && (
                  <div class="mt-2 h-1.5 overflow-hidden rounded bg-slate-200" aria-hidden="true">
                    <div
                      class={`h-full bg-brand-600 ${i.status === "uploading" ? "" : "animate-pulse"}`}
                      style={{ width: `${i.status === "uploading" ? i.pct : 100}%` }}
                    />
                  </div>
                )}
              </div>
              {i.status === "done" && i.downloadUrl && (
                <a
                  href={i.downloadUrl}
                  download
                  class="rounded-lg bg-emerald-600 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-700"
                  aria-label={fmt(t.tool.downloadName, { name: i.file.name })}
                >
                  {t.tool.download}
                  {i.outputBytes ? <span class="font-normal opacity-90"> ({fmtSize(i.outputBytes)})</span> : null}
                </a>
              )}
              {(i.status === "uploading" || i.status === "queued" || i.status === "processing") && (
                <button
                  type="button"
                  class="rounded-lg border border-slate-300 px-4 py-2 text-sm font-semibold text-slate-700 hover:border-red-600 hover:text-red-700"
                  aria-label={fmt(t.tool.cancelName, { name: i.file.name })}
                  onClick={() => cancel(i.id)}
                >
                  {t.tool.cancel}
                </button>
              )}
              {i.status === "waiting" && (
                <button
                  type="button"
                  class="rounded p-1 text-slate-500 hover:bg-slate-100 hover:text-slate-900"
                  aria-label={fmt(t.tool.remove, { name: i.file.name })}
                  onClick={() => setItems((l) => l.filter((x) => x.id !== i.id))}
                >
                  <svg class="h-4 w-4" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
                    <path d="M6.3 5 5 6.3 8.7 10 5 13.7 6.3 15 10 11.3 13.7 15 15 13.7 11.3 10 15 6.3 13.7 5 10 8.7z" />
                  </svg>
                </button>
              )}
            </li>
          ))}
        </ul>
      )}

      <div class="mt-4 flex flex-wrap items-center gap-3">
        <button
          type="button"
          class="rounded-lg bg-slate-900 px-5 py-2.5 text-sm font-semibold text-white hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-50"
          disabled={running || waiting === 0}
          onClick={start}
        >
          {t.tool.convert}
        </button>
        {anyDone && <p class="text-sm text-slate-600">{t.tool.retention}</p>}
      </div>

      {/* Turnstile owns this element's children. dangerouslySetInnerHTML makes Preact skip diffing
          them, so a re-render never wipes the widget. */}
      <div ref={turnstileRef} class="mt-3" dangerouslySetInnerHTML={{ __html: "" }} />
      <p class="sr-only" aria-live="polite">
        {live}
      </p>
    </div>
  );
}
