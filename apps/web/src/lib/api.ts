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

  private ensureWidget() {
    const el = this.container();
    if (this.widgetId || !el || !window.turnstile) return;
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
      window.turnstile?.reset(this.widgetId ?? undefined);
    });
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
    window.turnstile?.reset(this.widgetId ?? undefined);
    return this.session.token;
  }

  invalidate() {
    this.session = null;
  }
}

export function uploadFile(
  file: File,
  params: Record<string, string>,
  session: string,
  onProgress: (pct: number) => void,
): Promise<string> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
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
export async function pollJob(jobId: string, onUpdate: (s: JobState, elapsedMs: number) => void): Promise<JobState> {
  const started = Date.now();
  let delay = 1500;
  while (Date.now() - started < 5 * 60_000) {
    let s: JobState;
    try {
      const res = await fetch(`/api/jobs/${jobId}`);
      s = (await res.json()) as JobState & { code?: string };
      if (!res.ok) throw new ApiError((s as { code?: string }).code || "INTERNAL");
    } catch (e) {
      if (e instanceof ApiError) throw e;
      // transient network error: keep polling
      await new Promise((r) => setTimeout(r, delay));
      continue;
    }
    onUpdate(s, Date.now() - started);
    if (s.status === "done") return s;
    if (s.status === "failed") throw new ApiError(s.errorCode || "INTERNAL");
    if (s.status === "expired") throw new ApiError("NOT_FOUND");
    await new Promise((r) => setTimeout(r, delay));
    delay = Math.min(4000, delay + 500);
  }
  throw new ApiError("TIMEOUT");
}
