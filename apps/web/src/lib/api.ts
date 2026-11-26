// Browser client for the conversion API. Sessions live in memory only (never localStorage).

const TURNSTILE_SRC = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";

declare global {
  interface Window {
    turnstile?: {
      render(el: HTMLElement, opts: Record<string, unknown>): string;
      reset(id?: string): void;
      remove(id?: string): void;
    };
  }
}

export class ApiError extends Error {
  constructor(public code: string) {
    super(code);
  }
}

let scriptPromise: Promise<void> | null = null;
function loadTurnstile(): Promise<void> {
  scriptPromise ??= new Promise((resolve, reject) => {
    const s = document.createElement("script");
    s.src = TURNSTILE_SRC;
    s.async = true;
    s.onload = () => {
      // api.js defines window.turnstile slightly after load in some browsers.
      const wait = () => (typeof window.turnstile?.render === "function" ? resolve() : setTimeout(wait, 50));
      wait();
    };
    s.onerror = () => {
      scriptPromise = null;
      reject(new ApiError("NETWORK"));
    };
    document.head.appendChild(s);
  });
  return scriptPromise;
}

/** Turnstile + session manager. One instance per tool. */
export class SessionManager {
  private session: { token: string; expiresAt: number } | null = null;
  private widgetId: string | null = null;
  private pending: { resolve: (t: string) => void; reject: (e: Error) => void } | null = null;

  constructor(
    private siteKey: string,
    private container: () => HTMLElement | null,
    private lang: string,
  ) {}

  /** Load Turnstile early (on first interaction) so the check is usually done before upload. */
  async warmUp() {
    await loadTurnstile();
    this.ensureWidget();
  }

  private widgetEl: HTMLElement | null = null;

  /**
   * Render the widget, or render it again if it was lost (container replaced or emptied
   * by a re-render). Turnstile throws "Cannot find Widget" on reset() of a lost widget.
   */
  private ensureWidget() {
    const el = this.container();
    if (!el || !window.turnstile) return;
    const alive = this.widgetId && this.widgetEl === el && el.isConnected && el.childElementCount > 0;
    if (alive) return;
    if (this.widgetId) {
      try {
        window.turnstile.remove(this.widgetId);
      } catch {}
      this.widgetId = null;
    }
    this.widgetEl = el;
    this.widgetId = window.turnstile.render(el, {
      sitekey: this.siteKey,
      language: this.lang,
      appearance: "interaction-only",
      callback: (token: string) => {
        this.token = token;
        this.pending?.resolve(token);
        this.pending = null;
      },
      "error-callback": () => {
        this.pending?.reject(new ApiError("SESSION_REQUIRED"));
        this.pending = null;
      },
      "expired-callback": () => {
        this.token = null;
      },
    });
  }

  private token: string | null = null;

  private nextToken(): Promise<string> {
    if (this.token) {
      const t = this.token;
      this.token = null;
      return Promise.resolve(t);
    }
    return new Promise((resolve, reject) => {
      this.pending = { resolve, reject };
      this.reset();
    });
  }

  /** Ask for a fresh token. Never throws: a lost widget is rendered again instead. */
  private reset() {
    this.token = null;
    try {
      this.ensureWidget();
      if (this.widgetId) window.turnstile?.reset(this.widgetId);
    } catch {
      this.widgetId = null;
      try {
        this.ensureWidget(); // a newly rendered widget runs its check and calls back with a token
      } catch {}
    }
  }

  async get(): Promise<string> {
    if (this.session && this.session.expiresAt > Date.now() + 60_000) return this.session.token;
    await this.warmUp();
    const turnstileToken = await this.nextToken();
    const res = await fetch("/api/session", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ turnstileToken }),
    }).catch(() => {
      throw new ApiError("NETWORK");
    });
    const j = (await res.json().catch(() => ({}))) as { session?: string; expiresAt?: number; code?: string };
    if (!res.ok || !j.session) throw new ApiError(j.code || "INTERNAL");
    this.session = { token: j.session, expiresAt: j.expiresAt! };
    // Turnstile tokens are single use: get the next one ready in the background.
    // This must never fail the upload that's waiting for this session.
    this.reset();
    return this.session.token;
  }

  invalidate() {
    this.session = null;
  }
}

/** Wait, but stop early (with CANCELLED) when the signal aborts. */
function sleep(ms: number, signal?: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    if (signal?.aborted) return reject(new ApiError("CANCELLED"));
    const t = setTimeout(resolve, ms);
    signal?.addEventListener("abort", () => (clearTimeout(t), reject(new ApiError("CANCELLED"))), { once: true });
  });
}

/** Cancel a job on the server. Best effort: the UI has already moved on. */
export function cancelJob(jobId: string) {
  return fetch(`/api/jobs/${jobId}`, { method: "DELETE", keepalive: true }).catch(() => {});
}

export function uploadFile(
  file: File,
  params: Record<string, string>,
  session: string,
  onProgress: (pct: number) => void,
  signal?: AbortSignal,
): Promise<string> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new ApiError("CANCELLED"));
    const xhr = new XMLHttpRequest();
    signal?.addEventListener("abort", () => xhr.abort(), { once: true });
    xhr.onabort = () => reject(new ApiError("CANCELLED"));
    xhr.open("POST", `/api/jobs?${new URLSearchParams(params)}`);
    xhr.setRequestHeader("Content-Type", "application/octet-stream");
    xhr.setRequestHeader("X-Session", session);
    xhr.setRequestHeader("X-Filename", encodeURIComponent(file.name));
    xhr.upload.onprogress = (e) => e.lengthComputable && onProgress(Math.round((e.loaded / e.total) * 100));
    xhr.onload = () => {
      let body: { jobId?: string; code?: string } = {};
      try {
        body = JSON.parse(xhr.responseText || "{}");
      } catch {}
      if (xhr.status === 202 && body.jobId) resolve(body.jobId);
      else reject(new ApiError(body.code || (xhr.status === 413 ? "FILE_TOO_LARGE" : "INTERNAL")));
    };
    xhr.onerror = () => reject(new ApiError("NETWORK"));
    xhr.send(file);
  });
}

export interface JobState {
  status: "queued" | "processing" | "done" | "failed" | "expired";
  errorCode?: string;
  outputBytes?: number;
  downloadUrl?: string;
}

/** Poll every 1.5 s, backing off to 4 s, for up to 5 minutes. */
export async function pollJob(
  jobId: string,
  onUpdate: (s: JobState, elapsedMs: number) => void,
  signal?: AbortSignal,
): Promise<JobState> {
  const started = Date.now();
  let delay = 1500;
  while (Date.now() - started < 5 * 60_000) {
    if (signal?.aborted) throw new ApiError("CANCELLED");
    let s: JobState;
    try {
      const res = await fetch(`/api/jobs/${jobId}`, { signal });
      s = (await res.json()) as JobState & { code?: string };
      if (!res.ok) throw new ApiError((s as { code?: string }).code || "INTERNAL");
    } catch (e) {
      if (e instanceof ApiError) throw e;
      if (signal?.aborted) throw new ApiError("CANCELLED");
      // transient network error: keep polling
      await sleep(delay, signal);
      continue;
    }
    onUpdate(s, Date.now() - started);
    if (s.status === "done") return s;
    if (s.status === "failed") throw new ApiError(s.errorCode || "INTERNAL");
    if (s.status === "expired") throw new ApiError("NOT_FOUND");
    await sleep(delay, signal);
    delay = Math.min(4000, delay + 500);
  }
  throw new ApiError("TIMEOUT");
}
