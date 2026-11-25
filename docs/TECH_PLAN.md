# PDF Ferry: MVP Technical Plan

> **Audience:** an AI coding agent building and deploying this product end to end.
> **Hosting:** Cloudflare only (Workers, Static Assets, Containers, R2, D1, Queues, Turnstile, Cron Triggers).
> **Brand:** display name **PDF Ferry** (always written with a space in UI copy, titles and the logo). Project slug `pdfferry`. Production domain `pdfferry.com`.
>
> **Domain status: NOT REGISTERED YET.** The human will register `pdfferry.com` after validating the product locally. Until then:
> - Build and test everything locally (`wrangler dev`, Docker for the container). P0 to P7 need no domain.
> - Read the site origin from a `PUBLIC_SITE_URL` build var (default `http://localhost:8787`) for canonicals, hreflang, sitemap and OG URLs. Never hardcode `pdfferry.com` in code.
> - Any remote staging deploy uses the `*.workers.dev` subdomain with `noindex` (header `X-Robots-Tag: noindex` on every response, plus `Disallow: /` in robots.txt) so nothing gets indexed before launch.
> - Production deploy (end of P8) waits until the human confirms the domain is registered and added to Cloudflare.

---

## 0. Rules for the agent

1. **Check the Cloudflare docs before writing config.** Containers, rate-limit bindings and `run_worker_first` change often. Read the current docs first:
   - https://developers.cloudflare.com/containers/llms.txt
   - https://developers.cloudflare.com/workers/static-assets/
   - https://developers.cloudflare.com/queues/
   If a config key in this plan no longer exists, use the current equivalent and record it in `docs/DECISIONS.md`.
2. **Never implement DRM removal.** Detect DRM-protected files and reject them with a clear message. Never add code, dependencies or plugins (e.g. DeDRM) that remove protection.
3. **Never log file contents or full filenames.** Log job IDs, formats, sizes, durations and error codes only.
4. **Copy rules for all user-facing text:** plain language, no em dashes, no claims that aren't true (e.g. don't write "no file size limit"). State the real retention policy (deleted within 1 hour).
5. **Arabic copy you write is a draft.** Mark every Arabic content file with `"needsNativeReview": true`. A human will review it before launch.
6. Work phase by phase (section 12). A phase is done only when its acceptance criteria pass. Commit after each phase.
7. When the plan leaves something open, choose the simplest option that meets the acceptance criteria, and log the choice in `docs/DECISIONS.md`.

---

## 1. Product summary

A fast, private, free web tool that converts ebook and comic formats to PDF, plus a browser-only image-to-PDF tool. The site is bilingual: English for the US market, Arabic (RTL) for KSA, Egypt and the UAE.

### 1.1 MVP features

| Feature | Where it runs | Formats |
|---|---|---|
| Ebook to PDF | Server (Cloudflare Container) | EPUB, MOBI, AZW3, FB2 (+ `.fb2.zip`) |
| Comic to PDF | Server (Container) | CBZ, CBR |
| DjVu to PDF | Server (Container) | DJVU |
| Image to PDF | **Browser only** (files never uploaded) | JPG, PNG, WEBP, HEIC |
| DRM detection | Server (Container) | EPUB (Adobe ADEPT, Readium LCP), MOBI/AZW3 |

### 1.2 Out of scope for MVP (don't build)

- PDF to EPUB, PDF to Word, compression, merging, OCR, translation, audio, Send to Kindle
- User accounts, payments, API keys
- Ads (reserve layout slots only, see 8.4)
- Files over the upload cap (section 6.3)

### 1.3 Target keywords (from research, US monthly volume)

| Page | Primary keyword | Volume | KD |
|---|---|---|---|
| `/epub-to-pdf` | epub to pdf, epub to pdf converter | 48k, 6.4k | 16-17 |
| `/djvu-to-pdf` | djvu to pdf | 2.9k | 10 |
| `/mobi-to-pdf` | mobi to pdf | 2.7k | 3 |
| `/cbz-to-pdf` | cbz to pdf | 1.8k | 0 |
| `/azw3-to-pdf` | azw3 to pdf | 1.8k | 4 |
| `/cbr-to-pdf` | cbr to pdf | 1.7k | 20 |
| `/fb2-to-pdf` | fb2 to pdf | 385 | 0 |
| `/image-to-pdf` | image to pdf, heic to pdf | 74k (grouped), 40k | 14-58 |
| `/blog/epub-vs-pdf` | epub vs pdf | 1.6k | 3 |
| `/ar/image-to-pdf` | تحويل الصور الى pdf | ~110k KSA, ~74k EG (grouped, upper bound) | 2-7 |
| `/ar/epub-to-pdf` | epub to pdf / تحويل epub الى pdf | ~5k across KSA, EG, UAE | 13-18 |

---

## 2. Architecture

```
                         ┌────────────────────────────────────────────┐
 Browser ── HTTPS ──────►│  Worker "pdfferry"                           │
  │                      │  ├─ Static Assets (Astro build, en + ar)    │
  │                      │  ├─ /api/* (Hono router)                    │
  │                      │  ├─ queue() consumer                        │
  │                      │  ├─ scheduled() cleanup cron                │
  │                      │  └─ class Converter extends Container       │
  │                      └──────┬──────────┬──────────┬────────────────┘
  │                             │          │          │
  │                        ┌────▼───┐ ┌────▼───┐ ┌────▼──────────────┐
  │                        │   R2   │ │   D1   │ │  Queue pdfferry-jobs│
  │                        │ files  │ │  jobs  │ │  (+ DLQ)           │
  │                        └────────┘ └────────┘ └────────────────────┘
  │                                                   │
  │                             ┌─────────────────────▼──────────────┐
  │                             │ Cloudflare Container (Converter)    │
  │                             │ Node HTTP server + calibre,         │
  │                             │ img2pdf, djvulibre, unar            │
  │                             │ enableInternet = false              │
  │                             └─────────────────────────────────────┘
  │
  └── Image to PDF: runs fully in the browser (pdf-lib + HEIC wasm)
```

### 2.1 Key decisions

| Decision | Choice | Reason |
|---|---|---|
| Deploy unit | **One Worker** serving static assets + API + queue consumer + cron + Container class | One deploy, one config, Pages is superseded by Workers Static Assets |
| Frontend | **Astro (static output)** + Preact islands + Tailwind CSS v4 | SEO pages are static HTML; only the tool needs JS |
| API | **Hono** on Workers, TypeScript | Small, typed, Workers-native |
| Conversion engine | **calibre `ebook-convert`** (EPUB, MOBI, AZW3, FB2), **img2pdf** (CBZ, CBR), **ddjvu** (DJVU) | Mature, lossless where possible |
| Compute for conversion | **Cloudflare Containers** | calibre needs a full Linux userland; can't run in a Worker |
| Job state | **D1** | Simple SQL, enough for MVP volumes |
| Async processing | **Queues** | Decouples upload from conversion; retries + DLQ |
| Upload path | **Through the Worker** to R2 (no presigned URLs) | No S3 keys or CORS to manage; cap at 95 MB to stay under the Workers request body limit on Free/Pro plans |
| Bot protection | **Turnstile** once per session + Workers rate-limit binding + daily cap per IP hash | Stops the converter being used as free compute |
| Analytics | **Cloudflare Web Analytics** (cookieless) + job metrics in D1 | No cookie banner needed |
| Container sizing | **Custom instance: 1 vCPU, 3 GiB memory, 8 GB disk**, gated by a memory test in P1 (fallbacks in 11.1) | Memory is billed for every second an instance is awake, idle or not. 3 GiB halves the memory bill vs `standard-2` |
| Container routing | **Primary-first with overflow**: jobs go to instance `conv-0`; `conv-1` and `conv-2` start only when `conv-0` is busy | Spreading jobs randomly keeps every instance awake. Primary-first keeps 1 instance warm at normal load |
| Container idle timeout | **`sleepAfter = "5m"`** | Each job keeps an instance billed until it sleeps; 5 min instead of 15 min cuts launch-stage container cost by about two thirds, at the price of more cold starts |

---

## 3. Repository layout

pnpm workspaces monorepo.

```
/
├─ wrangler.jsonc
├─ package.json                  # workspaces, root scripts
├─ pnpm-workspace.yaml
├─ docs/
│  ├─ TECH_PLAN.md               # this file
│  └─ DECISIONS.md               # agent's decision log
├─ packages/shared/              # shared TS: formats, options, error codes, zod schemas
│  └─ src/{formats.ts,options.ts,errors.ts,schemas.ts}
├─ apps/web/                     # Astro site (static)
│  ├─ astro.config.mjs
│  ├─ public/                    # robots.txt, favicons, og images
│  ├─ src/
│  │  ├─ content/converters/     # one JSON per format per locale
│  │  ├─ i18n/{en.json,ar.json}  # UI strings
│  │  ├─ layouts/Base.astro      # lang/dir, hreflang, JSON-LD slots
│  │  ├─ components/
│  │  │  ├─ ConverterTool.tsx    # Preact island: server conversions
│  │  │  ├─ ImageToPdfTool.tsx   # Preact island: client-side
│  │  │  ├─ Faq.astro, HowTo.astro, RelatedTools.astro, AdSlot.astro
│  │  └─ pages/
│  │     ├─ index.astro, [slug].astro, blog/epub-vs-pdf.astro
│  │     ├─ privacy.astro, terms.astro, about.astro, 404.astro
│  │     └─ ar/ index.astro, [slug].astro, privacy.astro, terms.astro
├─ apps/api/
│  ├─ src/
│  │  ├─ index.ts                # exports default { fetch, queue, scheduled }, Converter
│  │  ├─ container.ts            # class Converter extends Container
│  │  ├─ routes/{session.ts,jobs.ts,health.ts}
│  │  ├─ consumer.ts             # queue handler
│  │  ├─ cron.ts                 # cleanup
│  │  └─ lib/{turnstile.ts,session.ts,iphash.ts,jobs.ts,r2.ts,errors.ts,log.ts}
│  ├─ migrations/0001_init.sql
│  └─ test/                      # vitest + @cloudflare/vitest-pool-workers
└─ containers/converter/
   ├─ Dockerfile
   ├─ server/                    # Node 22 HTTP server (plain ESM JS or compiled TS)
   │  ├─ index.js, convert.js, detect.js, drm.js, limits.js
   ├─ scripts/comic2pdf.py       # extract + normalize images + img2pdf
   └─ test/
      ├─ make-fixtures.sh        # generates fixtures with calibre/c44/python
      └─ integration.test.js
```

---

## 4. Shared definitions (`packages/shared`)

### 4.1 Formats

```ts
export const SERVER_FORMATS = ["epub", "mobi", "azw3", "fb2", "cbz", "cbr", "djvu"] as const;
export type ServerFormat = typeof SERVER_FORMATS[number];

export const FORMAT_META: Record<ServerFormat, {
  extensions: string[];          // accepted file extensions
  engine: "calibre" | "comic" | "djvu";
  supportsPaperOptions: boolean;
}> = {
  epub: { extensions: [".epub"], engine: "calibre", supportsPaperOptions: true },
  mobi: { extensions: [".mobi", ".prc"], engine: "calibre", supportsPaperOptions: true },
  azw3: { extensions: [".azw3"], engine: "calibre", supportsPaperOptions: true },
  fb2:  { extensions: [".fb2", ".fb2.zip"], engine: "calibre", supportsPaperOptions: true },
  cbz:  { extensions: [".cbz"], engine: "comic", supportsPaperOptions: true },
  cbr:  { extensions: [".cbr"], engine: "comic", supportsPaperOptions: true },
  djvu: { extensions: [".djvu", ".djv"], engine: "djvu", supportsPaperOptions: false },
};
```

### 4.2 Conversion options

```ts
export type PaperPreset = "a4" | "letter" | "a5" | "ereader6" | "ereader7" | "fit"; // "fit" = comics only, page = image size
export type FontSize = "s" | "m" | "l";                                              // calibre engine only

export interface ConvertOptions { paper: PaperPreset; font: FontSize; }
export const DEFAULT_OPTIONS = {
  calibre: { paper: "a4", font: "m" },
  comic:   { paper: "fit", font: "m" },
  djvu:    { paper: "a4", font: "m" },   // ignored by engine
} as const;
```

Validate all query params with zod. Reject unknown values with `400 INVALID_OPTIONS`.

### 4.3 Error codes

| Code | HTTP | Meaning (EN message key) |
|---|---|---|
| `INVALID_OPTIONS` | 400 | Bad query params |
| `UNSUPPORTED_FORMAT` | 415 | Magic bytes don't match a supported format |
| `FILE_TOO_LARGE` | 413 | Over `MAX_UPLOAD_MB` |
| `SESSION_REQUIRED` | 401 | Missing or expired session token |
| `RATE_LIMITED` | 429 | Per-minute or daily cap hit |
| `DRM_PROTECTED` | 422 | File is copy-protected; we can't convert it |
| `CORRUPT_FILE` | 422 | Engine failed to parse the file |
| `ARCHIVE_TOO_LARGE` | 422 | Comic archive expands past limits (zip-bomb guard) |
| `TIMEOUT` | 504 | Conversion took too long |
| `NOT_FOUND` | 404 | Unknown or expired job |
| `INTERNAL` | 500 | Anything else |

Every code has an EN and an AR user message in `apps/web/src/i18n/*.json`.

---

## 5. Data model (D1)

`apps/api/migrations/0001_init.sql`:

```sql
CREATE TABLE jobs (
  id             TEXT PRIMARY KEY,                -- crypto.randomUUID(); acts as an unguessable capability
  created_at     INTEGER NOT NULL,                -- unix ms
  updated_at     INTEGER NOT NULL,
  status         TEXT NOT NULL CHECK (status IN ('queued','processing','done','failed','expired')),
  source_format  TEXT NOT NULL,
  options_json   TEXT NOT NULL,
  input_key      TEXT,
  output_key     TEXT,
  input_bytes    INTEGER,
  output_bytes   INTEGER,
  download_name  TEXT,                            -- sanitized base name + ".pdf"; nulled after expiry
  error_code     TEXT,
  attempts       INTEGER NOT NULL DEFAULT 0,
  duration_ms    INTEGER,
  country        TEXT,                            -- request.cf.country
  locale         TEXT NOT NULL DEFAULT 'en',
  ip_hash        TEXT NOT NULL                    -- sha256(ip + IP_SALT + yyyy-mm-dd)
);
CREATE INDEX idx_jobs_status_updated ON jobs(status, updated_at);
CREATE INDEX idx_jobs_iphash_created ON jobs(ip_hash, created_at);
```

---

## 6. API (Worker, `/api/*`)

Base rules:
- All responses are JSON except the download.
- `Cache-Control: no-store` on every `/api/*` response.
- CORS: same-origin only (no CORS headers needed).

### 6.1 `POST /api/session`

Body: `{ "turnstileToken": string }`
1. Verify with Turnstile siteverify (`TURNSTILE_SECRET`, include `remoteip`).
2. Return `{ "session": "<token>", "expiresAt": <ms> }`, where the token is `base64url(payload).base64url(HMAC-SHA256(payload, SESSION_HMAC_KEY))` and the payload is `{ iphash, exp: now + 30min }`.

The client stores the session in memory, not localStorage, and renews it when it expires.

### 6.2 `POST /api/jobs`

Query: `format`, `paper`, `font`, `locale`
Headers: `X-Session`, `X-Filename` (URI-encoded original name), `Content-Length`, `Content-Type: application/octet-stream`
Body: raw file bytes

Steps:
1. Validate the session (signature, expiry, iphash matches the current request).
2. `env.RL_JOBS.limit({ key: iphash })`. On failure, return `429 RATE_LIMITED`.
3. Daily cap: `SELECT COUNT(*) FROM jobs WHERE ip_hash=? AND created_at > now-24h`. If the count is >= `DAILY_JOB_CAP`, return 429.
4. Check `Content-Length` <= `MAX_UPLOAD_MB` MiB. Otherwise return 413 (before reading the body).
5. Peek the first 64 KB (tee the stream) and run a magic-byte check (section 7.3). On mismatch, return 415.
6. `env.FILES.put("in/<jobId>", body, { httpMetadata: { contentType: "application/octet-stream" } })`.
7. Insert the job row (`queued`) and `env.JOBS.send({ jobId })`.
8. Return `202 { "jobId": "..." }`.

> If tee-ing for the magic check complicates streaming, store first and validate in the container instead (the container re-validates anyway). Log the choice.

### 6.3 Limits (vars)

| Var | Default | Notes |
|---|---|---|
| `MAX_UPLOAD_MB` | `95` | Under the 100 MB Workers request body limit (Free/Pro) |
| `OUTPUT_TTL_MIN` | `60` | Output deleted after this |
| `DAILY_JOB_CAP` | `50` | Per IP hash per 24 h |
| `CONVERT_TIMEOUT_S` | `150` | Enforced in the container |
| `CONTAINER_INSTANCES` | `3` | Instance names `conv-0` .. `conv-2`; `conv-0` is primary, the rest are overflow only |

### 6.4 `GET /api/jobs/:id`

Returns `{ status, errorCode?, outputBytes?, downloadUrl? }`, where `downloadUrl` = `/api/jobs/:id/download` when `status=done`. The client polls every 1.5 s at first, backing off to 4 s, and stops after 5 min.

### 6.5 `GET /api/jobs/:id/download`

Streams `out/<jobId>.pdf` from R2 with:
- `Content-Type: application/pdf`
- `Content-Disposition: attachment; filename="file.pdf"; filename*=UTF-8''<encoded download_name>`
- `X-Robots-Tag: noindex`

Returns 404 if the job has expired.

### 6.6 `GET /api/health`

Returns `{ ok: true, version }`. It doesn't touch the container.

---

## 7. Conversion container (`containers/converter`)

### 7.1 Dockerfile (starting point; verify package names at build)

```dockerfile
FROM node:22-bookworm-slim

ENV DEBIAN_FRONTEND=noninteractive \
    QT_QPA_PLATFORM=offscreen \
    QTWEBENGINE_CHROMIUM_FLAGS="--no-sandbox --disable-gpu" \
    CALIBRE_CONFIG_DIRECTORY=/tmp/calibre-config \
    HOME=/tmp

RUN apt-get update && apt-get install -y --no-install-recommends \
      ca-certificates curl xz-utils xdg-utils \
      python3 python3-pil img2pdf \
      djvulibre-bin unar poppler-utils \
      fonts-noto-core fonts-noto-cjk fonts-dejavu-core fontconfig \
      libegl1 libopengl0 libgl1 libglx0 libxcb-cursor0 libxkbcommon0 \
      libnss3 libxcomposite1 libxdamage1 libxrandr2 libxtst6 libxkbfile1 libfontconfig1 \
  && rm -rf /var/lib/apt/lists/*

# Pin calibre: set CALIBRE_VERSION to the latest stable at build time and record it in DECISIONS.md
ARG CALIBRE_VERSION
RUN curl -fsSL https://download.calibre-ebook.com/linux-installer.sh \
    | sh /dev/stdin install_dir=/opt version=${CALIBRE_VERSION} \
 && ln -s /opt/calibre/ebook-convert /usr/local/bin/ebook-convert \
 && ebook-convert --version

RUN useradd -m -u 10001 app && mkdir -p /tmp/jobs && chown -R app /tmp
WORKDIR /srv
COPY server/ ./server/
COPY scripts/ ./scripts/
USER app
EXPOSE 8080
CMD ["node", "server/index.js"]
```

Notes:
- Build for `linux/amd64`.
- If `ebook-convert` fails to start, run `ldd /opt/calibre/lib/*.so*` and the Qt plugins to find missing libs. Fall back to `xvfb-run` only if offscreen rendering fails.
- `fonts-noto-core` provides Noto Naskh/Sans Arabic for fontconfig fallback. Arabic EPUBs must render with correctly joined letter forms (tested in 7.7).

### 7.2 HTTP contract

`POST /convert?from=<format>&paper=<preset>&font=<size>`
Body: raw file. Responses:

| Case | Status | Body |
|---|---|---|
| Success | 200 | PDF bytes, `Content-Type: application/pdf`, **`Content-Length` set** (R2 needs a known length) |
| Busy (a job is already running) | 503 | `{ "code": "BUSY" }` |
| Known failure | 415 / 422 / 504 | `{ "code": "<ERROR_CODE>" }` |
| Unknown failure | 500 | `{ "code": "INTERNAL" }` |

`GET /health` returns 200 `{ ok: true, calibre: "<version>" }`.

**One job at a time per instance.** Keep a module-level `busy` flag.

### 7.3 Validation and format detection (`detect.js`)

Check the magic bytes match the claimed `from`. Otherwise return `UNSUPPORTED_FORMAT`.

| Format | Check |
|---|---|
| epub | ZIP (`PK\x03\x04`) whose first entry `mimetype` == `application/epub+zip` |
| cbz | ZIP, at least one image entry (`jpg/jpeg/png/webp/gif`) |
| fb2 | starts with `<?xml` and contains `<FictionBook` in the first 4 KB, or a ZIP containing a `.fb2` |
| mobi / azw3 | bytes 60..67 == `BOOKMOBI` |
| cbr | `Rar!\x1a\x07` (RAR4 or RAR5) |
| djvu | starts with `AT&TFORM` |

### 7.4 DRM detection (`drm.js`): reject, never bypass

| Format | Treat as DRM if |
|---|---|
| epub | `META-INF/rights.xml` exists (Adobe ADEPT), or `META-INF/license.lcpl` exists (Readium LCP), or `META-INF/encryption.xml` lists any `EncryptionMethod` other than the font-obfuscation algorithms `http://www.idpf.org/2008/embedding` and `http://ns.adobe.com/pdf/enc#RC` |
| mobi / azw3 | PalmDOC header encryption field (record 0, offset 12, uint16 BE) != 0 |
| others | Not applicable |

Return `422 DRM_PROTECTED`.

### 7.5 Engines (`convert.js`)

Work in `/tmp/jobs/<uuid>/`. Always `rm -rf` in `finally`. Kill the whole process group on timeout (`CONVERT_TIMEOUT_S`) and return `TIMEOUT`.

**calibre (epub, mobi, azw3, fb2)**

```
ebook-convert input.<ext> output.pdf \
  <paper args> \
  --pdf-default-font-size <12|14|18> \
  --pdf-mono-font-size <10|12|15> \
  --pdf-page-margin-left <pt> --pdf-page-margin-right <pt> \
  --pdf-page-margin-top <pt> --pdf-page-margin-bottom <pt> \
  [--pdf-page-numbers] \
  --preserve-cover-aspect-ratio
```

| Preset | Paper args | Margins (pt) | Page numbers |
|---|---|---|---|
| a4 | `--paper-size a4` | 54 | yes |
| letter | `--paper-size letter` | 54 | yes |
| a5 | `--paper-size a5` | 40 | yes |
| ereader6 | `--custom-size 3.6x4.8 --unit inch` | 12 | no |
| ereader7 | `--custom-size 4.2x5.6 --unit inch` | 14 | no |

Confirm every flag against `ebook-convert input.epub output.pdf --help` for the pinned version. Adjust and log any change.

**comic (cbz, cbr)**: `scripts/comic2pdf.py <archive> <out.pdf> <paper>`
1. Extract: CBZ with Python `zipfile`; CBR with `unar -o <dir> -no-directory`.
2. **Zip-bomb guard.** Abort with `ARCHIVE_TOO_LARGE` if there are more than 2,000 entries, any single entry is over 100 MB uncompressed, or the total is over 1.5 GB. Ignore `__MACOSX/` and dotfiles. Reject path traversal (`..`, absolute paths).
3. Collect images, using natural sort by path (`page2` before `page10`).
4. Convert WEBP and GIF to PNG with Pillow. Keep JPEG and PNG as-is (lossless).
5. Run `img2pdf`. For `fit`, use the default (page = image size). For a4/letter/a5, use `--pagesize <A4|Letter|A5> --fit into`.

**djvu**: `ddjvu -format=pdf -quality=85 input.djvu output.pdf`. Ignore paper options; the UI hides them.

After any engine, verify the output exists, is over 1 KB and starts with `%PDF-`. Otherwise return `CORRUPT_FILE`.

### 7.6 Container class (Worker side, `apps/api/src/container.ts`)

```ts
import { Container, getContainer } from "@cloudflare/containers";

export class Converter extends Container {
  defaultPort = 8080;
  sleepAfter = "5m";         // cost control: an awake instance is billed for memory even when idle
  enableInternet = false;    // conversion needs no network; also blocks remote resource fetches in EPUBs
}

// Primary-first routing helper. Never pick instances at random:
// random routing keeps every instance awake and multiplies the memory bill.
export function containerStub(env: Env, index: number) {
  return getContainer(env.CONVERTER, `conv-${index}`);
}
```

Verify property and helper names (`getContainer`, `sleepAfter`, `enableInternet`) against the current `@cloudflare/containers` package.

**Cold-start trade-off.** With `sleepAfter = "5m"`, low-traffic periods will see more cold starts. Measure cold-start time in P8 and record it in `docs/DECISIONS.md`. If the p50 cold start is over 15 s, raise `sleepAfter` to `"10m"` before raising instance size or count.

### 7.7 Container tests (`containers/converter/test`)

`make-fixtures.sh` builds fixtures inside the container image (no network needed):
- `sample.epub` / `sample.mobi` / `sample.azw3` / `sample.fb2`: generated from an HTML file with `ebook-convert sample.html sample.<ext>`
- `arabic.epub`: HTML with `<html lang="ar" dir="rtl">` and a paragraph of Arabic text, converted with calibre
- `drm-adept.epub`: valid EPUB plus a `META-INF/rights.xml`
- `drm.mobi`: copy of `sample.mobi` with the encryption field patched to `2`
- `sample.cbz`: ZIP of 5 PNGs generated with Pillow (named `1.png`..`10.png` to test natural sort)
- `bomb.cbz`: 2,500 tiny entries
- `sample.djvu`: generated from a PNM image with `c44`
- `sample.cbr`: skip if `rar` isn't available. Mark the test `skip` with a reason; the human will provide a fixture.

`integration.test.js` (run against `docker run` of the image):
- Each valid fixture returns 200, the body starts with `%PDF-`, and `pdfinfo` reports Pages >= 1.
- The DRM fixtures return 422 `DRM_PROTECTED`.
- `bomb.cbz` returns 422 `ARCHIVE_TOO_LARGE`.
- Wrong magic (e.g. a PNG sent as `from=epub`) returns 415.
- A second concurrent request returns 503 `BUSY`.
- `arabic.epub` returns 200. Render page 1 with `pdftoppm -png -r 80` and save it to `test/artifacts/arabic-p1.png` for **human visual check** of letter joining and RTL order.

**Memory sizing test (gates the 3 GiB instance choice):**
- Generate `large.epub`: about 1,500 pages of mixed text (include Arabic and Latin) plus 200 embedded JPEGs at 1600 px, converted from HTML with calibre. Target 40 to 60 MB.
- Generate `large.cbz`: 600 PNG pages at 2000x3000 px.
- Run each through `/convert` with the container limited to the target size: `docker run --cpus=1 --memory=3g --memory-swap=3g`.
- Record peak memory (`docker stats` sampling every 250 ms, or cgroup `memory.peak`) and wall time for each, written to `test/artifacts/sizing.json`.
- **Pass:** both finish without OOM, and peak memory stays at or below 2.4 GiB (80% of 3 GiB).
- **Fail:** follow the fallback ladder in 11.1 and log the measured numbers in `docs/DECISIONS.md`.

---

## 8. Worker internals

### 8.1 Queue consumer (`consumer.ts`)

```
for each message { jobId }:
  job = SELECT ... ; if not 'queued' (or retried 'processing'), ack and skip
  UPDATE status='processing', attempts=attempts+1
  obj = env.FILES.get(job.input_key)  -> if missing: fail INTERNAL
  // Primary-first: always try conv-0, overflow to conv-1, conv-2 only when busy
  for i in 0..CONTAINER_INSTANCES-1:
    stub = containerStub(env, i)
    res  = await stub.fetch("http://converter/convert?from=..&paper=..&font=..",
                            { method: "POST", body: fresh R2 body (re-get object for each attempt) })
    if res.status == 503 BUSY: continue
    break
  if 200:
    env.FILES.put(job.output_key, res.body)   // Content-Length from container; wrap in FixedLengthStream if needed
    env.FILES.delete(job.input_key)
    UPDATE status='done', output_bytes, duration_ms
  elif 4xx with code: UPDATE status='failed', error_code=code; delete input
  elif still BUSY after 3 tries: message.retry({ delaySeconds: 10 })
  else: if attempts < 3 -> message.retry({ delaySeconds: 15 }) else fail INTERNAL
  ack
```

Queue consumer config: `max_batch_size: 1`, `max_retries: 3`, `max_concurrency` = `CONTAINER_INSTANCES` (3), DLQ `pdfferry-jobs-dlq`.

Log which instance handled each job (`instance: 0|1|2`) so overflow frequency is visible in `docs/stats.sql`.

### 8.2 Cleanup cron (`cron.ts`, every 10 min)

1. Find jobs with `status='done'` and `updated_at < now - OUTPUT_TTL_MIN`. Delete the R2 output, set `status='expired'`, `output_key=NULL`, `download_name=NULL`.
2. Find jobs with `status IN ('failed','queued','processing')` older than 2 h. Delete any leftover R2 objects and mark them `expired` or `failed`.
3. Delete rows older than 90 days (keep aggregate metrics only).
4. **Backstop:** configure an R2 lifecycle rule deleting `in/` and `out/` objects after 1 day.

### 8.3 Observability

- `observability.enabled = true` in wrangler.
- Structured logs: `{ evt, jobId, format, bytes, ms, code }`. No filenames.
- `docs/stats.sql`: queries for jobs per day by format, success rate, p50/p95 duration, top error codes, country split, and **share of jobs handled by overflow instances** (`conv-1`, `conv-2`). The human runs it with `wrangler d1 execute`.
- Add an `instance INTEGER` column to `jobs` (migration `0002_instance.sql`) to support the overflow query.

### 8.4 Frontend (Astro, `apps/web`)

**Global**
- Astro `output: "static"`, i18n: `defaultLocale: "en"`, `locales: ["en","ar"]`, `prefixDefaultLocale: false`. URLs: `/epub-to-pdf`, `/ar/epub-to-pdf`. Use English slugs for both locales.
- `Base.astro` sets `<html lang dir>` (`dir="rtl"` for ar), canonical, `hreflang` alternates (`en`, `ar`, `x-default` -> en) **only for pages that exist in both locales**, OG tags and JSON-LD.
- Tailwind v4 using **logical properties only** (`ms-*`, `me-*`, `ps-*`, `start-*`, `text-start`). No `left/right` utilities.
- Fonts: self-hosted woff2 subsets: Inter (Latin), IBM Plex Sans Arabic (Arabic). `font-display: swap`. Preload only the locale's font.
- `AdSlot.astro`: renders an empty reserved-height container behind a feature flag (`PUBLIC_ADS=false`), so adding ads later causes no layout shift.
- Cloudflare Web Analytics beacon.

**ConverterTool.tsx (server formats)**
States: `idle -> session -> uploading (progress) -> queued -> processing -> done | error`.
- Dropzone + file input; accept the page's format extensions only. Max 5 files, processed sequentially, one job each.
- Options: paper preset select (hidden for djvu; comics show `fit` as default) and font size (calibre formats only).
- Turnstile widget (managed mode) renders on first interaction, calls `/api/session` and caches the session in memory.
- Upload via `XMLHttpRequest` for progress events (`fetch` can't report upload progress reliably).
- Cold-start message after 8 s in `queued`: "Starting the converter, this can take a few seconds."
- Done: a download button per file and the text "Files are deleted automatically within 1 hour."
- Errors: localized message from the error code. `DRM_PROTECTED` explains plainly that copy-protected files can't be converted.
- Fully keyboard accessible, `aria-live="polite"` for status, visible focus.

**ImageToPdfTool.tsx (browser only)**
- Accept JPG, PNG, WEBP, HEIC/HEIF. Max 100 images and 300 MB total in memory.
- HEIC: lazy-load a libheif wasm decoder (e.g. `libheif-js` or `heic-to`; check the license, LGPL is fine as a separate lazily loaded module) only when an HEIC file is added.
- Thumbnails with drag-to-reorder (keyboard reorder buttons too) and rotate per image.
- Options: page size (Fit image, A4, Letter), orientation (auto, portrait, landscape), margin (none, small, normal).
- Build the PDF with `pdf-lib`: embed JPEG directly, PNG via `embedPng`, WEBP/HEIC via canvas to JPEG at quality 0.92.
- Download as `images.pdf` (AR: `صور.pdf`).
- Never send image data to the server. The page copy states this; it's true by design.

**Performance budgets (CI-enforced, section 10)**
- Lighthouse mobile: Performance >= 90, SEO = 100, Accessibility >= 95 on `/epub-to-pdf`, `/image-to-pdf`, `/ar/image-to-pdf`.
- Initial JS on tool pages <= 80 KB gzipped (HEIC wasm and pdf-lib lazy-loaded on first file add).

---

## 9. Pages and SEO

### 9.1 Page inventory

| Route | Locale | Tool | Priority |
|---|---|---|---|
| `/` | en | links to all tools + ConverterTool (auto-detect format by extension) | P0 |
| `/epub-to-pdf` | en | ConverterTool | P0 |
| `/mobi-to-pdf`, `/azw3-to-pdf`, `/fb2-to-pdf` | en | ConverterTool | P0 |
| `/djvu-to-pdf`, `/cbz-to-pdf`, `/cbr-to-pdf` | en | ConverterTool | P0 |
| `/image-to-pdf` | en | ImageToPdfTool | P0 |
| `/heic-to-pdf` | en | ImageToPdfTool (HEIC-focused copy) | P1 stretch |
| `/blog/epub-vs-pdf` | en | none, links to tools | P1 |
| `/privacy`, `/terms`, `/about` | en | none | P0 |
| `/ar/` | ar | links + ImageToPdfTool | P0 |
| `/ar/image-to-pdf` | ar | ImageToPdfTool | P0 |
| `/ar/epub-to-pdf` | ar | ConverterTool | P0 |
| `/ar/privacy`, `/ar/terms` | ar | none | P0 |

### 9.2 Content model (`src/content/converters/<locale>/<slug>.json`)

```json
{
  "slug": "epub-to-pdf",
  "locale": "en",
  "format": "epub",
  "title": "EPUB to PDF Converter: Free, Fast, Private | PDF Ferry",
  "metaDescription": "Convert EPUB ebooks to PDF online for free. Choose A4, Letter or e-reader page size. Files are deleted within 1 hour.",
  "h1": "EPUB to PDF Converter",
  "intro": "...",
  "steps": ["Upload your EPUB file", "Pick a page size and font size", "Download your PDF"],
  "sections": [{ "h2": "What is an EPUB file?", "body": "..." }],
  "faqs": [{ "q": "Is it free?", "a": "..." }],
  "related": ["mobi-to-pdf", "azw3-to-pdf", "image-to-pdf"],
  "needsNativeReview": false
}
```

Content rules:
- The tool sits above the fold. Explanatory content goes below the tool: 500 to 800 words per converter page.
- Each page has 3 steps, 2 to 3 H2 sections (what the format is, why convert, tips such as best page size for reading), and 5 FAQs. Include "Can you convert DRM-protected books?" with an honest "No".
- Use the primary keyword in the title, H1, first paragraph and one H2. Weave in secondary keywords naturally; never stuff them.
- Every page links to 3 related tools and the home page.
- Arabic pages: write natural MSA, not literal translation. Use the researched phrasing in the H1/title, e.g. `تحويل الصور الى PDF مجانا` and `تحويل EPUB الى PDF`. Set `needsNativeReview: true`.

### 9.3 Structured data (JSON-LD)

- Tool pages: `SoftwareApplication` (`applicationCategory: "UtilitiesApplication"`, `operatingSystem: "Web"`, `offers: { price: "0", priceCurrency: "USD" }`) + `FAQPage` + `BreadcrumbList`.
- Blog: `Article` + `BreadcrumbList`.

### 9.4 Technical SEO

- `@astrojs/sitemap` with i18n alternates; `robots.txt` allows all and points to the sitemap; disallow `/api/`.
- A unique title and meta description per page. Validate in a build-time test: no duplicates, title <= 60 chars (EN), description <= 160 chars.
- Self-referencing canonical on every page.
- `404.astro` per locale; `not_found_handling: "404-page"`.
- Trailing slash policy: none. Enforce with redirects.
- Security headers via `_headers` or the Worker: `Content-Security-Policy` (allow Turnstile and the CF analytics origins), `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, `Permissions-Policy` minimal.

---

## 10. Testing and CI

| Layer | Tool | Must cover |
|---|---|---|
| Shared | vitest | option schemas, extension/format mapping |
| Worker | vitest + `@cloudflare/vitest-pool-workers` | session HMAC, rate limit/daily cap, 413/415, job lifecycle with a mocked container, cron expiry, download headers |
| Container | `integration.test.js` vs local image | section 7.7 |
| Frontend | Playwright against `wrangler dev` (containers run locally via Docker) | EPUB upload -> download PDF (EN); image-to-PDF with 3 images (AR, RTL layout); DRM error message shown; keyboard-only flow |
| Quality | Lighthouse CI | budgets in 8.4 |
| SEO lint | build-time script | unique titles/descriptions, hreflang pairs valid, every page in sitemap, no em dash characters in content files |

GitHub Actions: `lint -> unit -> container build + integration -> e2e -> lighthouse`. Deploy with `wrangler deploy` on `main` after all checks pass. Use a separate `staging` environment in wrangler for PR previews.

---

## 11. Configuration

### 11.1 `wrangler.jsonc` (verify keys against current docs)

```jsonc
{
  "name": "pdfferry",
  "main": "apps/api/src/index.ts",
  "compatibility_date": "2026-11-01",
  "compatibility_flags": ["nodejs_compat"],

  "assets": {
    "directory": "apps/web/dist",
    "binding": "ASSETS",
    "not_found_handling": "404-page",
    "run_worker_first": ["/api/*"]
  },

  "r2_buckets": [{ "binding": "FILES", "bucket_name": "pdfferry-files" }],

  "d1_databases": [{
    "binding": "DB", "database_name": "pdfferry", "database_id": "<filled by wrangler d1 create>",
    "migrations_dir": "apps/api/migrations"
  }],

  "queues": {
    "producers": [{ "binding": "JOBS", "queue": "pdfferry-jobs" }],
    "consumers": [{
      "queue": "pdfferry-jobs", "max_batch_size": 1, "max_retries": 3,
      "max_concurrency": 3, "dead_letter_queue": "pdfferry-jobs-dlq"
    }]
  },

  "containers": [{
    "class_name": "Converter",
    "image": "./containers/converter/Dockerfile",
    "instance_type": { "vcpu": 1, "memory_mib": 3072, "disk_mb": 8000 },
    "max_instances": 3
  }],
  "durable_objects": { "bindings": [{ "name": "CONVERTER", "class_name": "Converter" }] },
  "migrations": [{ "tag": "v1", "new_sqlite_classes": ["Converter"] }],

  "triggers": { "crons": ["*/10 * * * *"] },

  "ratelimits": [{ "name": "RL_JOBS", "namespace_id": "1001", "simple": { "limit": 10, "period": 60 } }],

  "vars": {
    "MAX_UPLOAD_MB": "95", "OUTPUT_TTL_MIN": "60", "DAILY_JOB_CAP": "50",
    "CONVERT_TIMEOUT_S": "150", "CONTAINER_INSTANCES": "3"
  },

  "observability": { "enabled": true }
}
```

**Instance type: custom 1 vCPU / 3 GiB / 8 GB disk.** 3 GiB is the minimum memory allowed per vCPU for custom types. 8 GB disk must exceed the container image size (the image size limit equals instance disk); check `docker image ls` and raise `disk_mb` if the image plus 2 GB of working space doesn't fit. Disk is the cheapest resource, so don't trim it to save money.

**Fallback ladder** (move down one step only when the step above fails the 7.7 memory test or p95 wall time for a 5 MB EPUB exceeds 30 s):

| Step | `instance_type` | Relative memory cost |
|---|---|---|
| 1 (default) | `{ "vcpu": 1, "memory_mib": 3072, "disk_mb": 8000 }` | 1x |
| 2 | `{ "vcpu": 1, "memory_mib": 4096, "disk_mb": 8000 }` | 1.33x |
| 3 | `"standard-2"` (1 vCPU, 6 GiB, 12 GB) | 2x |

Don't scale up vCPU to fix slowness without measuring: calibre's PDF stage is largely single-threaded.

### 11.2 Secrets (`wrangler secret put`)

| Secret | Purpose |
|---|---|
| `TURNSTILE_SECRET` | Turnstile server-side verification |
| `SESSION_HMAC_KEY` | Signs session tokens (32+ random bytes) |
| `IP_SALT` | Salt for IP hashing |

Public build var: `PUBLIC_TURNSTILE_SITE_KEY` (Astro).

### 11.3 One-time setup commands (agent runs, human authorizes)

```bash
wrangler r2 bucket create pdfferry-files
wrangler d1 create pdfferry
wrangler queues create pdfferry-jobs
wrangler queues create pdfferry-jobs-dlq
wrangler d1 migrations apply pdfferry --remote
# R2 lifecycle: delete in/ and out/ after 1 day (dashboard or `wrangler r2 bucket lifecycle add`)
# Turnstile: create widget in dashboard for pdfferry.com (+ localhost for dev)
```

### 11.4 Cost model and guardrails

Rates as of November 2026 (Workers Paid plan, $5/month minimum, required for Containers). Re-check https://developers.cloudflare.com/containers/platform/pricing/ before launch.

| Container resource | Rate | Included monthly | How it's billed |
|---|---|---|---|
| Memory | $0.0000025 / GiB-second | 25 GiB-hours | Provisioned size, **for every second the instance is awake**, busy or idle |
| CPU | $0.000020 / vCPU-second | 375 vCPU-minutes | Active use only |
| Disk | $0.00000007 / GB-second | 200 GB-hours | Provisioned size while awake |

At the default size (1 vCPU / 3 GiB / 8 GB), one instance costs about **$0.029 per awake hour idle** and about **$0.10 per hour fully busy**.

**Expected monthly cost** (assumes about 10 CPU-seconds and 12 s wall time per conversion, and 3 MB average output):

| Stage | Server conversions / month | Expected total |
|---|---|---|
| Launch | 1,000 | **~$10** |
| Traction | 30,000 | **~$35 to $40** |
| Scale | 150,000 | **~$85** |

Static assets (all pages, and the browser-only image tool) are free and unlimited. R2, D1, Queues, Turnstile and Web Analytics stay within included or free amounts at these volumes.

**Guardrails the agent must implement:**
1. **No random routing.** Primary-first only (8.1). A code comment at the routing helper must say why.
2. **No keep-alive pings.** Don't add a cron or client ping that keeps containers awake. Each awake hour costs money even with no jobs.
3. **No size increases without data.** Instance size changes follow the 11.1 fallback ladder, with measurements logged in `docs/DECISIONS.md`.
4. **Overflow visibility.** `docs/stats.sql` reports the share of jobs handled by `conv-1`/`conv-2` per day. If overflow is over 20% for 7 days, that is the signal to review capacity (raise `max_instances`, not instance size).
5. **Billing alert.** Launch checklist item: set a Cloudflare billing notification at $25/month during the first 3 months.

---

## 12. Build phases and acceptance criteria

| # | Phase | Acceptance criteria |
|---|---|---|
| P0 | Scaffold monorepo, wrangler config, shared package, D1 migration | `pnpm build` passes; `wrangler dev` serves a placeholder page and `/api/health` |
| P1 | Converter container | All section 7.7 tests pass locally, **including the memory sizing test at 1 vCPU / 3 GiB**; `arabic-p1.png` and `sizing.json` artifacts produced; image size, calibre version and chosen instance step logged |
| P2 | Worker API, queue consumer, container binding, cron | Worker tests pass; a local end-to-end EPUB upload produces a downloadable PDF via `wrangler dev`; expiry verified by fast-forwarding `OUTPUT_TTL_MIN` in a test; **routing test: 10 sequential jobs all land on `conv-0`, and 3 concurrent jobs use `conv-0`, `conv-1`, `conv-2`** |
| P3 | Astro site EN, ConverterTool, all EN converter pages + legal pages | Playwright EN flows pass; every page has unique title/description/JSON-LD |
| P4 | ImageToPdfTool (EN `/image-to-pdf`) | 3 JPG + 1 PNG + 1 HEIC produce a correct 5-page PDF, in order; no network request contains image data (assert in Playwright) |
| P5 | Arabic locale + RTL | `/ar/`, `/ar/image-to-pdf`, `/ar/epub-to-pdf` render RTL with no layout mirroring bugs (screenshot test); hreflang pairs valid; Arabic content flagged for review |
| P6 | SEO and quality pass | Sitemap, robots, canonicals, 404s; Lighthouse budgets met; SEO lint passes |
| P7 | Security and abuse controls | Turnstile, rate limit, daily cap, size cap, zip-bomb guard all covered by tests; CSP doesn't break Turnstile or the tools |
| P8 | Staging deploy (`workers.dev`, noindex), then production once the human confirms `pdfferry.com` is registered | Staging smoke test passes on real Cloudflare; **cold-start time (p50 of 5 cold runs) and instance sleep after 5 min idle both verified and recorded**; production deployed to `pdfferry.com`; launch checklist (section 13) done or handed to the human |

---

## 13. Launch checklist (human or agent with access)

- [ ] Arabic content reviewed by a native speaker; set `needsNativeReview: false`
- [ ] Visual check of `arabic-p1.png` and a real Arabic EPUB conversion
- [ ] Register `pdfferry.com` (Cloudflare Registrar), add the zone, HTTPS, `www` -> apex redirect
- [ ] Set `PUBLIC_SITE_URL=https://pdfferry.com`, rebuild, and remove the staging `noindex` rules for production only
- [ ] Turnstile widget hostname updated to `pdfferry.com`
- [ ] Google Search Console + Bing Webmaster verified; sitemap submitted
- [ ] IndexNow ping for all URLs
- [ ] Rank tracking set up for the section 1.3 keywords (US for EN pages; KSA and Egypt for AR pages)
- [ ] Terms include a copyright/DMCA contact and a "no DRM removal" statement; privacy page states the 1-hour deletion and the browser-only image processing
- [ ] Alerts: DLQ depth > 0, failed-job rate > 10% per hour (Workers observability or a cron check)
- [ ] Cloudflare billing notification set at $25/month for the first 3 months
- [ ] After week 1: check the container usage graph in the dashboard and confirm instances sleep between bursts (awake hours well below 24/day at low traffic)

---

## 14. Success metrics (8 to 12 weeks after launch)

- All P0 pages indexed; Search Console impressions for the KD 0 to 20 terms
- Top-10 rankings on 3+ of the small format pages (MOBI, AZW3, CBZ, DJVU, FB2)
- Conversion success rate >= 95% (excluding `DRM_PROTECTED` and `UNSUPPORTED_FORMAT`)
- p95 conversion time <= 30 s for files under 10 MB
- Repeat usage: share of IP hashes with jobs on 2+ separate days
- Hosting cost per server conversion at or below $0.0015 once volume passes 10,000 conversions/month

---

## 15. Known risks

| Risk | Mitigation |
|---|---|
| Container cold starts (large calibre image, more frequent with `sleepAfter: 5m`) | Warm-up message in UI; measure in P8; if p50 cold start is over 15 s, raise `sleepAfter` to `10m` (about +$4/month at launch volume). Shrink the image first (multi-stage build, drop unused calibre plugins and fonts) since a smaller image also starts faster |
| 3 GiB too small for some real-world files | Memory test in P1; container returns `CORRUPT_FILE` on OOM-killed conversions and logs `oom: true`; if OOM rate is over 1% of jobs, move one step down the 11.1 ladder |
| Container costs creep up unnoticed | Guardrails in 11.4, billing alert, weekly overflow query |
| calibre renders some EPUBs badly | Collect failing samples (with user consent only; MVP keeps nothing), tune flags per format |
| Abuse as free compute | Turnstile session, rate limit, daily cap, size cap, timeout |
| Users uploading pirated files | Terms + DMCA contact; files auto-deleted; no DRM removal. Not legal advice: have the human confirm the terms with counsel |
| Cloudflare API drift (Containers is evolving) | Rule 0.1: verify against current docs, log deviations |
| GPL (calibre is GPLv3) | Run calibre unmodified as a separate process in the container; don't link or bundle it into distributed client code. Human to confirm with counsel if calibre is ever modified or distributed |

---

## 16. Decisions left to the human

1. ~~Name and domain~~ **Decided:** PDF Ferry / `pdfferry.com` (registration pending, after local validation)
2. Final upload cap (95 MB default; larger comics would need multipart/presigned uploads in v2)
3. Whether to ship `/heic-to-pdf` (EN) in MVP (40k US searches, KD 14; near-zero extra work)
4. Native Arabic reviewer
5. Ads at launch or later (default: later, slots reserved)
