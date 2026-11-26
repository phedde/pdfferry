import { useEffect, useRef, useState } from "preact/hooks";
import type { Strings } from "../i18n";
import type { Margin, Orientation, PageSize, Rotation } from "../lib/imagepdf";

// Everything here runs in the browser. Images are NEVER uploaded: no fetch/XHR with image data.
const MAX_IMAGES = 100;
const MAX_TOTAL_BYTES = 300 * 1024 * 1024;

type Kind = "jpeg" | "png" | "webp" | "heic";
interface Img {
  id: number;
  name: string;
  size: number;
  kind: Kind;
  /** What we embed: the original file, or the decoded JPEG for HEIC. */
  blob: Blob | null;
  thumb: string | null;
  rotation: Rotation;
  status: "ready" | "decoding" | "error";
}

export interface ImageToPdfToolProps {
  locale: "en" | "ar";
  t: Strings["imageTool"];
}

const fmt = (s: string, v: Record<string, string | number> = {}) => s.replace(/\{(\w+)\}/g, (_, k) => String(v[k] ?? `{${k}}`));
const fmtSize = (b: number) => (b >= 1048576 ? `${(b / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1024))} KB`);

function kindOf(file: File): Kind | null {
  const n = file.name.toLowerCase();
  const type = file.type.toLowerCase();
  if (/\.(jpe?g|jfif)$/.test(n) || type === "image/jpeg") return "jpeg";
  if (/\.png$/.test(n) || type === "image/png") return "png";
  if (/\.webp$/.test(n) || type === "image/webp") return "webp";
  if (/\.(heic|heif)$/.test(n) || type === "image/heic" || type === "image/heif") return "heic";
  return null;
}

let nextId = 1;

export default function ImageToPdfTool({ t }: ImageToPdfToolProps) {
  const [imgs, setImgs] = useState<Img[]>([]);
  const [pageSize, setPageSize] = useState<PageSize>("fit");
  const [orientation, setOrientation] = useState<Orientation>("auto");
  const [margin, setMargin] = useState<Margin>("none");
  const [building, setBuilding] = useState<{ done: number; total: number } | null>(null);
  const [result, setResult] = useState<{ url: string; pages: number; size: number } | null>(null);
  const [notice, setNotice] = useState("");
  const [live, setLive] = useState("");
  const [dragId, setDragId] = useState<number | null>(null);
  const [dropping, setDropping] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const imgsRef = useRef(imgs);
  imgsRef.current = imgs;

  // Release object URLs when images go away.
  useEffect(() => () => imgsRef.current.forEach((i) => i.thumb && URL.revokeObjectURL(i.thumb)), []);

  const invalidateResult = () =>
    setResult((r) => {
      if (r) URL.revokeObjectURL(r.url);
      return null;
    });

  const patch = (id: number, p: Partial<Img>) => setImgs((l) => l.map((i) => (i.id === id ? { ...i, ...p } : i)));

  async function decodeHeic(img: Img, file: File) {
    try {
      // LGPL decoder, loaded only when a HEIC file is added. The CSP-safe build avoids eval.
      const { heicTo } = await import("heic-to/csp");
      const jpeg = await heicTo({ blob: file, type: "image/jpeg", quality: 0.92 });
      patch(img.id, { blob: jpeg, thumb: URL.createObjectURL(jpeg), status: "ready" });
    } catch {
      patch(img.id, { status: "error" });
      setNotice(fmt(t.errors.decode, { name: file.name }));
    }
  }

  function addFiles(list: FileList | File[]) {
    invalidateResult();
    const messages = new Set<string>();
    let total = imgsRef.current.reduce((s, i) => s + i.size, 0);
    let count = imgsRef.current.length;
    const added: Img[] = [];
    const heics: [Img, File][] = [];
    for (const file of Array.from(list)) {
      const kind = kindOf(file);
      if (!kind) {
        messages.add(fmt(t.errors.type, { name: file.name }));
        continue;
      }
      if (count >= MAX_IMAGES) {
        messages.add(t.errors.tooMany);
        break;
      }
      if (total + file.size > MAX_TOTAL_BYTES) {
        messages.add(t.errors.tooBig);
        continue;
      }
      count++;
      total += file.size;
      const img: Img = {
        id: nextId++,
        name: file.name,
        size: file.size,
        kind,
        blob: kind === "heic" ? null : file,
        thumb: kind === "heic" ? null : URL.createObjectURL(file),
        rotation: 0,
        status: kind === "heic" ? "decoding" : "ready",
      };
      added.push(img);
      if (kind === "heic") heics.push([img, file]);
    }
    setNotice([...messages].join(" "));
    setImgs((l) => [...l, ...added]);
    for (const [img, file] of heics) void decodeHeic(img, file);
  }

  function move(from: number, to: number) {
    if (to < 0 || to >= imgs.length || from === to) return;
    invalidateResult();
    setImgs((l) => {
      const next = [...l];
      const [x] = next.splice(from, 1);
      next.splice(to, 0, x);
      return next;
    });
    setLive(fmt(t.moved, { n: to + 1 }));
  }

  function rotate(id: number) {
    invalidateResult();
    setImgs((l) => l.map((i) => (i.id === id ? { ...i, rotation: (((i.rotation + 90) % 360) as Rotation) } : i)));
  }

  function remove(id: number) {
    invalidateResult();
    setImgs((l) => {
      const gone = l.find((i) => i.id === id);
      if (gone?.thumb) URL.revokeObjectURL(gone.thumb);
      return l.filter((i) => i.id !== id);
    });
  }

  function clearAll() {
    invalidateResult();
    imgs.forEach((i) => i.thumb && URL.revokeObjectURL(i.thumb));
    setImgs([]);
    setNotice("");
  }

  async function create() {
    const ready = imgs.filter((i) => i.status === "ready" && i.blob);
    if (!ready.length) return;
    invalidateResult();
    setNotice("");
    setBuilding({ done: 0, total: ready.length });
    try {
      const { buildPdf } = await import("../lib/imagepdf");
      const bytes = await buildPdf(
        ready.map((i) => ({ blob: i.blob!, kind: i.kind, rotation: i.rotation })),
        { pageSize, orientation, margin },
        (done) => setBuilding({ done, total: ready.length }),
      );
      const url = URL.createObjectURL(new Blob([bytes], { type: "application/pdf" }));
      setResult({ url, pages: ready.length, size: bytes.byteLength });
      setLive(fmt(t.done, { pages: ready.length, size: fmtSize(bytes.byteLength) }));
    } catch {
      setNotice(t.errors.build);
    } finally {
      setBuilding(null);
    }
  }

  const decoding = imgs.some((i) => i.status === "decoding");
  const readyCount = imgs.filter((i) => i.status === "ready").length;
  const busy = building !== null;

  const select = (label: string, value: string, onChange: (v: string) => void, options: Record<string, string>, disabled = false) => (
    <label class="flex flex-col gap-1 text-sm font-medium text-slate-700">
      {label}
      <select
        class="self-start rounded-lg border border-slate-300 bg-white py-2 ps-3 pe-9 text-sm text-slate-900 hover:border-slate-400 focus:border-brand-600 disabled:opacity-50"
        value={value}
        disabled={busy || disabled}
        onChange={(e) => {
          invalidateResult();
          onChange(e.currentTarget.value);
        }}
      >
        {Object.entries(options).map(([v, l]) => (
          <option value={v}>{l}</option>
        ))}
      </select>
    </label>
  );

  return (
    <div data-image-tool class="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-6">
      <div
        class={`flex flex-col items-center justify-center rounded-xl border-2 border-dashed px-4 py-10 text-center transition-colors ${
          dropping ? "border-brand-600 bg-brand-50" : "border-slate-300 bg-slate-50"
        }`}
        onDragOver={(e) => {
          if (dragId !== null) return; // reordering, not adding
          e.preventDefault();
          setDropping(true);
        }}
        onDragLeave={() => setDropping(false)}
        onDrop={(e) => {
          if (dragId !== null) return;
          e.preventDefault();
          setDropping(false);
          if (e.dataTransfer?.files.length) addFiles(e.dataTransfer.files);
        }}
      >
        <svg class="h-10 w-10 text-brand-600" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true">
          <rect x="3" y="4" width="18" height="16" rx="2" />
          <circle cx="8.5" cy="9.5" r="1.5" />
          <path d="m21 16-5-5-9 9" stroke-linecap="round" stroke-linejoin="round" />
        </svg>
        <p class="mt-3 text-lg font-semibold text-slate-900">{t.dropTitle}</p>
        <p class="mt-1 text-sm text-slate-600">{t.orChoose}</p>
        <button
          type="button"
          class="mt-3 rounded-lg bg-brand-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-brand-700 disabled:opacity-60"
          onClick={() => inputRef.current?.click()}
          disabled={busy}
        >
          {t.chooseImages}
        </button>
        <input
          ref={inputRef}
          type="file"
          multiple
          accept="image/jpeg,image/png,image/webp,image/heic,image/heif,.jpg,.jpeg,.png,.webp,.heic,.heif"
          class="sr-only"
          tabIndex={-1}
          aria-hidden="true"
          onChange={(e) => {
            const input = e.currentTarget;
            if (input.files?.length) addFiles(input.files);
            input.value = "";
          }}
        />
        <p class="mt-3 text-xs text-slate-500">{t.limits}</p>
      </div>

      <div class="mt-4 flex flex-wrap gap-4">
        {select(t.pageSize, pageSize, (v) => setPageSize(v as PageSize), t.pageSizeOptions)}
        {select(t.orientation, orientation, (v) => setOrientation(v as Orientation), t.orientationOptions, pageSize === "fit")}
        {select(t.margin, margin, (v) => setMargin(v as Margin), t.marginOptions)}
      </div>

      {notice && (
        <p class="mt-4 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900" role="alert">
          {notice}
        </p>
      )}

      {imgs.length > 0 && (
        <>
          <p class="mt-4 text-xs text-slate-500">{t.dragHint}</p>
          <ol class="mt-2 grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4">
            {imgs.map((img, idx) => (
              <li
                key={img.id}
                draggable={!busy}
                onDragStart={(e) => {
                  setDragId(img.id);
                  e.dataTransfer?.setData("text/plain", String(img.id));
                  if (e.dataTransfer) e.dataTransfer.effectAllowed = "move";
                }}
                onDragEnd={() => setDragId(null)}
                onDragOver={(e) => {
                  if (dragId === null) return;
                  e.preventDefault();
                }}
                onDrop={(e) => {
                  if (dragId === null) return;
                  e.preventDefault();
                  e.stopPropagation();
                  const from = imgs.findIndex((i) => i.id === dragId);
                  move(from, idx);
                  setDragId(null);
                }}
                class={`group relative overflow-hidden rounded-xl border bg-slate-50 ${dragId === img.id ? "border-brand-600 opacity-50" : "border-slate-200"}`}
                aria-label={fmt(t.imageLabel, { n: idx + 1, name: img.name })}
              >
                <div class="flex aspect-[3/4] items-center justify-center overflow-hidden bg-white">
                  {img.status === "ready" && img.thumb ? (
                    <img
                      src={img.thumb}
                      alt=""
                      class="max-h-full max-w-full object-contain transition-transform"
                      style={{ transform: `rotate(${img.rotation}deg)` }}
                      loading="lazy"
                      decoding="async"
                    />
                  ) : img.status === "decoding" ? (
                    <span class="px-2 text-center text-xs text-slate-500">{t.decoding}</span>
                  ) : (
                    <span class="px-2 text-center text-xs text-red-700">{fmt(t.errors.decode, { name: img.name })}</span>
                  )}
                </div>
                <span class="absolute start-2 top-2 rounded-full bg-slate-900/80 px-2 py-0.5 text-xs font-semibold text-white">{idx + 1}</span>
                <div class="flex items-center justify-between gap-1 border-t border-slate-200 bg-white px-1.5 py-1">
                  <button type="button" class="rounded p-1.5 text-slate-600 hover:bg-slate-100 disabled:opacity-30" aria-label={fmt(t.moveUp, { n: idx + 1 })} disabled={busy || idx === 0} onClick={() => move(idx, idx - 1)}>
                    <svg class="h-4 w-4 rtl:rotate-180" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true"><path d="M12.7 4.3 7 10l5.7 5.7 1.4-1.4L9.8 10l4.3-4.3z" /></svg>
                  </button>
                  <button type="button" class="rounded p-1.5 text-slate-600 hover:bg-slate-100 disabled:opacity-30" aria-label={fmt(t.rotate, { n: idx + 1 })} disabled={busy || img.status !== "ready"} onClick={() => rotate(img.id)}>
                    <svg class="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M20 11a8 8 0 1 0-2.3 5.7M20 4v7h-7" stroke-linecap="round" stroke-linejoin="round" /></svg>
                  </button>
                  <button type="button" class="rounded p-1.5 text-slate-600 hover:bg-slate-100 disabled:opacity-30" aria-label={fmt(t.remove, { n: idx + 1 })} disabled={busy} onClick={() => remove(img.id)}>
                    <svg class="h-4 w-4" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true"><path d="M6.3 5 5 6.3 8.7 10 5 13.7 6.3 15 10 11.3 13.7 15 15 13.7 11.3 10 15 6.3 13.7 5 10 8.7z" /></svg>
                  </button>
                  <button type="button" class="rounded p-1.5 text-slate-600 hover:bg-slate-100 disabled:opacity-30" aria-label={fmt(t.moveDown, { n: idx + 1 })} disabled={busy || idx === imgs.length - 1} onClick={() => move(idx, idx + 1)}>
                    <svg class="h-4 w-4 rtl:rotate-180" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true"><path d="M7.3 4.3 13 10l-5.7 5.7-1.4-1.4 4.3-4.3-4.3-4.3z" /></svg>
                  </button>
                </div>
              </li>
            ))}
          </ol>
        </>
      )}

      <div class="mt-4 flex flex-wrap items-center gap-3">
        <button
          type="button"
          class="rounded-lg bg-slate-900 px-5 py-2.5 text-sm font-semibold text-white hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-50"
          disabled={busy || decoding || readyCount === 0}
          onClick={create}
        >
          {busy ? fmt(t.creating, { done: building!.done, total: building!.total }) : t.create}
        </button>
        {result && (
          <a href={result.url} download={t.fileName} class="rounded-lg bg-emerald-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-emerald-700">
            {t.download} <span class="font-normal opacity-90">({fmtSize(result.size)})</span>
          </a>
        )}
        {imgs.length > 0 && !busy && (
          <button type="button" class="text-sm font-medium text-slate-600 underline hover:text-slate-900" onClick={clearAll}>
            {t.clear}
          </button>
        )}
      </div>
      {result && <p class="mt-3 text-sm text-slate-600">{fmt(t.done, { pages: result.pages, size: fmtSize(result.size) })}</p>}
      <p class="mt-3 text-sm text-slate-500">{t.localNote}</p>
      <p class="sr-only" aria-live="polite">
        {live}
      </p>
    </div>
  );
}
