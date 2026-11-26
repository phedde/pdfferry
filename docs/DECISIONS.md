# Decision log

Choices the plan left open, deviations from it, and measurements. Newest at the bottom of each section.

## P0: Scaffold (2026-11-25)

### Tool versions
- wrangler 4.168.0, hono 4.13, zod 4.6, @cloudflare/containers 0.3.7, astro 7.4, @astrojs/preact 6.1, preact 11.2, tailwindcss 4.3, vitest 5.1, @cloudflare/vitest-pool-workers 0.23, TypeScript 7.0.
- Node 26 locally; the container image uses `node:22-bookworm-slim` as planned.

### Config verified against current docs (rule 0.1)
Checked against the JSON schema shipped in wrangler 4.168.0 (`node_modules/wrangler/config-schema.json`) and the `@cloudflare/containers` 0.3.7 type definitions:
- `containers[]` with `class_name`, `image` (Dockerfile path), `instance_type` as `{ vcpu, memory_mib, disk_mb }`, `max_instances`: all still valid.
- `ratelimits[]` with `name`, `namespace_id`, `simple: { limit, period }`: valid. `period` must be 10 or 60.
- `assets.run_worker_first` accepts an array of patterns: valid.
- Queue consumer keys `max_batch_size`, `max_retries`, `max_concurrency`, `dead_letter_queue`: valid.
- `Container` class: `defaultPort`, `sleepAfter`, `enableInternet` and `getContainer(binding, name)` all exist under the same names.
No deviations needed.

### Small choices
- **calibre pinned to 9.19.0** (latest GitHub release on 2026-11-25), set as the Dockerfile `ARG CALIBRE_VERSION` default.
- **D1 `database_id`** is an all-zero placeholder so local dev works without a Cloudflare account. Replace before any remote deploy.
- **`PUBLIC_SITE_URL`** is read by Astro at build time (`process.env`) and also set as a Worker var. Default `http://localhost:8787`.
- **`NOINDEX` var** added (default `"false"`). Staging sets it to `"true"` so the Worker adds `X-Robots-Tag: noindex` everywhere (implemented in P6/P8).
- **Trailing slashes:** Astro `trailingSlash: "never"` + `build.format: "file"`, and assets `html_handling: "drop-trailing-slash"`, so `/epub-to-pdf/` redirects to `/epub-to-pdf`.
- **Paper presets per engine** (`ENGINE_PAPERS` in `packages/shared/src/options.ts`): calibre accepts a4/letter/a5/ereader6/ereader7; comic accepts fit/a4/letter/a5 (7.5 only defines those for img2pdf); djvu accepts only the a4 default since options are ignored. Anything else returns `400 INVALID_OPTIONS`.
- **`.dev.vars`** holds local secrets, using Cloudflare's always-pass Turnstile test secret. `.dev.vars.example` is committed, `.dev.vars` is not.

### Plan issues noticed (to handle in later phases)
- 7.7 says `sample.cbz` has "5 PNGs named `1.png`..`10.png`". Will use 10 PNGs so natural sort is actually tested.
- Local machine is Apple Silicon (arm64). The image must be built `--platform linux/amd64`, which runs under emulation locally. The P1 memory test measures memory correctly under emulation, but **wall times will be slower than production**; record them as upper bounds.

### P0 verification
- `wrangler dev --enable-containers=false` serves `/` (placeholder page), `/api/health` (200, `Cache-Control: no-store`), the 404 page, and JSON 404s for unknown `/api/*`. Containers are disabled for this check only; P1 builds the real image.
- Local disk was nearly full (552 MB free). Pruned the Docker build cache with the human's OK. The calibre image build in P1 needs several GB free.

## P1: Converter container (2026-11-25)

### Versions and image
- calibre **9.19.0** runs under `QT_QPA_PLATFORM=offscreen` with no xvfb. Image `pdfferry-converter:dev` is 1.14 GB compressed (Docker reports 3.36 GB unpacked), which fits the 8 GB `disk_mb`.
- img2pdf 0.4.4 (Debian bookworm). unar/lsar from Debian.
- All calibre flags in plan 7.5 exist in 9.19.0 (`--paper-size`, `--custom-size`, `--unit`, `--pdf-default-font-size`, `--pdf-mono-font-size`, `--pdf-page-margin-*`, `--pdf-page-numbers`, `--preserve-cover-aspect-ratio`). No changes.

### Deviations from the plan's Dockerfile
- **Added `libasound2`.** QtWebEngine (calibre's PDF output) fails with `ImportError: QWebEnginePage` without it, even offscreen. It's in its own layer after the calibre install so the cached calibre download stays valid.
- **Added `LANG=C.UTF-8`** to stop Qt's locale warning.

### Implementation choices
- **ZIP parsing in plain JS** (`server/zip.js`), so the server needs no npm dependencies.
- **EPUB detection is lenient:** it accepts a ZIP whose first entry is `mimetype` = `application/epub+zip` (the plan's check) OR one that has `META-INF/container.xml`. Some real EPUBs compress or misplace `mimetype`, and calibre still reads them.
- **DRM:** besides ADEPT, LCP and `encryption.xml`, `META-INF/sinf.xml` (Apple FairPlay) is also treated as DRM. If calibre itself raises `DRMError`, that also maps to `DRM_PROTECTED`.
- **`.fb2.zip`:** the server pulls the inner `.fb2` out and hands that to calibre.
- **Comics:** the zip-bomb limits are checked on the declared sizes AND on the bytes actually extracted, since archive headers can lie. Path traversal returns `CORRUPT_FILE`. CBR is listed with `lsar -j` before `unar` extracts it, and the real sizes are checked again after extraction. Encrypted RARs return `CORRUPT_FILE`. JPEG and PNG pass through untouched. WEBP, GIF, transparent or interlaced PNG, and other modes are converted to PNG (transparency flattened on white). Unreadable pages are skipped; a comic with no readable pages returns `CORRUPT_FILE`.
- **OOM:** a SIGKILL the server didn't send is treated as OOM, so the job returns `CORRUPT_FILE` and logs `oom: true`.
- **Size cap in the container:** `MAX_INPUT_MB` defaults to 100 and returns `413 FILE_TOO_LARGE`.
- **`/health`** waits up to 15 s for `ebook-convert --version` at startup so it reports the real version. (Changed in source; the image needs a rebuild to pick it up.)

### Test results (amd64 under emulation on Apple Silicon)
- `integration.test.js`: **22 passed, 1 failed, 1 skipped.**
  - The failure was `/health` reporting `unknown` before the calibre version check finished. Fixed in source but not re-run; the rerun was stopped at the human's request.
  - Skipped: `sample.cbr`, because `rar` isn't available. The human will provide a CBR fixture.
- Every format converts: EPUB (A4 and ereader6), MOBI, AZW3, FB2, `.fb2.zip`, CBZ (fit and A4, 10 pages in natural order), mixed-format CBZ and DjVu.
- DRM fixtures return 422, `bomb.cbz` returns `ARCHIVE_TOO_LARGE`, wrong magic returns 415, a concurrent request returns 503 `BUSY`, and logs contain no file names.
- calibre takes 6 to 16 s per small book under emulation.
- `arabic-p1.png` is calibre's generated cover. The Arabic title is joined correctly and reads right to left. The test now also renders `arabic-p2.png` (body text); that hasn't been run yet.

### Memory sizing test: NOT RUN YET (P1 gate still open)
- `test/sizing.js` and `make-fixtures.sh --large` are written but not run. Under amd64 emulation the 1,500-page EPUB would likely take well over 30 minutes, and the human asked not to run long tests after each task.
- Options: run it once on a native amd64 machine or in CI, or measure on real Cloudflare during the P8 staging check. Until then the 1 vCPU / 3 GiB instance choice is **unverified**.

### Testing approach
- At the human's request, slow suites (container integration, sizing) are no longer run after each task. Changes are verified in the browser preview, and the slow suites run only on request or at a phase gate.

## P2: Worker API, queue consumer, cron (2026-11-26)

### Choices
- **Magic-byte check in the Worker (not deferred to the container).** `lib/upload.ts` reads the first 4 KB, checks them with `magicMatches` (shared), then replays them plus the rest of the body into a `FixedLengthStream` so R2 still gets a known length. EPUB/CBZ only check for a ZIP signature here; the container does the full check.
- **Missing or invalid `Content-Length` returns `400 INVALID_OPTIONS`.** Browsers always send it with XHR.
- **Daily cap** counts rows for the current IP hash in the last 24 h. The hash rotates at UTC midnight, so in practice the cap is per UTC day.
- **All instances busy:** the consumer sends a NEW delayed message (10 s) and acks the old one, instead of `message.retry()`. Busy retries would otherwise use up `max_retries` (3) and push healthy jobs into the DLQ. The attempt counter is also undone.
- **Unknown failures** (500, container unreachable, missing `Content-Length`) retry after 15 s, up to 3 attempts, then fail with `INTERNAL`. Known codes (DRM, corrupt, timeout, too large) fail right away.
- **Container env:** the `Converter` constructor passes `CONVERT_TIMEOUT_S` and `MAX_INPUT_MB = MAX_UPLOAD_MB + 1` to the container.
- **Cron stale rule:** queued, processing and failed jobs older than 2 h are all set to `expired` (keeping or setting `error_code`), and their R2 objects are deleted.
- **Shared package subpath exports** (`@pdfferry/shared/formats`, `/options`, `/errors`) so browser code doesn't pull in zod.

### Test tooling
- Worker tests use `@cloudflare/vitest-pool-workers` 0.23, which requires **vitest 4** (shared still uses vitest 5).
- The pool's bundled workerd only supports compatibility dates up to **2026-08-22**, so `vitest.config.ts` overrides the date to that for tests only. `wrangler.jsonc` keeps 2026-11-01, which wrangler 4.168's own workerd supports.
- 25 Worker tests pass: session HMAC, Turnstile, 401/400/413/415/429 (rate limit and daily cap), upload to R2 and queue, status and download headers, consumer success, the **routing gate (10 sequential jobs all on conv-0; 3 concurrent on conv-0, conv-1, conv-2)**, requeue when busy, final vs retryable failures, and cron expiry with a fast-forwarded clock.

### Local end-to-end (browser, `pnpm dev` with containers)
- A sample EPUB went through the temporary home-page form (Turnstile test key) → session → upload → queue → container `conv-0` → R2 → download. 124 KB PDF, about 21 s under amd64 emulation. Download headers: `application/pdf`, `attachment; filename="My Test Book.pdf"; filename*=UTF-8''...`, `X-Robots-Tag: noindex`.
- The DRM sample showed `DRM_PROTECTED` in the form.

## P3: EN site, ConverterTool, converter and legal pages (2026-11-26)

### Choices
- **Content** lives in `src/content/converters/<locale>/<slug>.json` and is loaded with `import.meta.glob` (no Astro content collection config needed). In section bodies, blank lines split paragraphs, and lines starting with `- ` become lists.
- **Turnstile** loads lazily, on the first pointer, focus or file interaction with the tool, in `interaction-only` appearance so most visitors never see a widget. Tokens are single use, so the widget is reset after each session request. The session lives in memory and is renewed 1 minute before it expires, or once on a `SESSION_REQUIRED` upload error.
- **Home page tool** auto-detects the format by extension. Its page size select has "Best for each file" (the engine default) plus every preset; a preset the file's engine doesn't support falls back to that engine's default. Text size is shown with a hint that it only applies to calibre formats.
- **Format pages:** comic pages show Fit/A4/Letter/A5 (default Fit); calibre pages show A4/Letter/A5/e-reader sizes (default A4); DjVu shows no paper options.
- **File picker for FB2** also accepts `.zip`, because browsers only match the last extension.
- **Fonts:** Inter variable, Latin subset only (48 KB woff2, OFL), copied from `@fontsource-variable/inter` into `public/fonts/` and preloaded on EN pages.
- **Contact email** comes from `PUBLIC_CONTACT_EMAIL`. When unset, the privacy, terms and about pages show "our contact address (coming soon)" rather than an address that doesn't work. **Launch checklist: set it.**
- **OG image** `/og/default.png` is referenced but not created yet (P6).
- **Legal copy** (privacy, terms) is a plain-language draft. **Not legal advice: the human should have counsel confirm it** (plan section 15).

### Quality gates
- `apps/web/scripts/seo-lint.mjs` (run with `pnpm lint:seo`) checks the built HTML: one h1, lang, canonical, title <= 60 (EN), description <= 160, no duplicates, no em dashes, and the 3 JSON-LD types on tool pages. It also checks the content JSON: 3 steps, 2 to 3 sections, 5 FAQs including a DRM one, 3 related tools, 500 to 800 words, the keyword in title, H1, intro and an H2, and `needsNativeReview` on Arabic. It passes on all 12 pages.
- Playwright EN flows (`pnpm test:e2e`): EPUB upload to PDF download, DRM error message, wrong file type, keyboard-only flow, and unique titles with canonicals.

## P4: Image to PDF, browser only (2026-11-26)

### Choices
- **pdf-lib 1.17.1** (MIT) builds the PDF. It sits in its own chunk (`imagepdf`, 422 KB unminified) that loads on the first "Create PDF".
- **HEIC decoder: `heic-to` 1.6.7** (LGPL-3.0, wraps libheif), imported from **`heic-to/csp`**, the build that doesn't use `eval`, so it will work under a strict CSP in P7. It's a separate 3.2 MB chunk loaded only when a HEIC/HEIF file is added, which satisfies the plan's "separate lazily loaded module" condition for LGPL. HEIC is decoded to JPEG at 0.92 when added, so the thumbnail shows right away.
- **Embedding:** JPEG is embedded as-is (lossless) and PNG via `embedPng` (keeps alpha). WEBP goes through a canvas to JPEG 0.92 on white; HEIC goes through heic-to to JPEG 0.92.
- **EXIF orientation:** phone JPEGs store portrait photos as landscape pixels plus a tag. Orientations 3, 6 and 8 are handled **losslessly**: the original JPEG is embedded and the image rotated on the page. Mirrored orientations (2, 4, 5, 7, rare) are re-encoded through a canvas with `imageOrientation: "from-image"`.
- **Sizes:** "Same as the image" makes each page image px × 0.75 pt (96 dpi) plus margins. A4/Letter fit the image inside the margins, centered. Automatic orientation picks landscape for wide images. Margins: none 0, small 18 pt, normal 36 pt.
- **Limits:** 100 images, 300 MB total (plan 8.4), checked as files are added.
- **Reorder:** native drag and drop between thumbnails, plus "Move earlier/later" and "Rotate" buttons with numbered aria-labels, and an aria-live message after each move. The arrow icons flip in RTL (`rtl:rotate-180`) for P5.
- **No upload path exists** in this component. The page doesn't load Turnstile or call the API.

### Tests
- `e2e/image-to-pdf.en.spec.ts` (about 3 s, no container needed):
  - **3 JPG + 1 PNG + 1 HEIC give 5 pages in order.** Each fixture has a different width, so the page sizes prove the order.
  - **The EXIF-rotated JPEG comes out upright.**
  - **No request is anything but a same-origin GET with no body.**
  - Keyboard reorder plus rotate, and A4 with margins.
- Fixtures in `e2e/fixtures/images/` were generated with Pillow and pillow-heif in a throwaway venv (not a project dependency).

## P5: Arabic locale and RTL (2026-11-26)

### Choices
- **AR pages** (plan 9.1): `/ar` (image tool + links), `/ar/image-to-pdf`, `/ar/epub-to-pdf`, `/ar/privacy`, `/ar/terms`, and `/ar/404` (Workers assets serves the nearest `404.html`). `/about` is EN only.
- **hreflang** is computed in `Base.astro` from one list (`BILINGUAL` in `data/tools.ts`: home, image-to-pdf, epub-to-pdf, privacy, terms). Those pages get `en`, `ar` and `x-default` (pointing to en); all other pages get none. The language switch goes to the same page in the other language when it exists, otherwise to that language's home.
- **Search phrasing:** AR title and H1 use the researched phrasing without the hamza (`تحويل الصور الى PDF مجانا`, `تحويل EPUB الى PDF`). Body copy uses standard spelling (`إلى`).
- **Related links on AR pages:** there are only 2 AR tool pages, so each links to the other (plus "all tools"), instead of the 3 related tools EN pages have. The SEO lint allows this for AR only.
- **Font:** IBM Plex Sans Arabic (OFL) self-hosted, Arabic subset only, 400 and 700 (about 43 KB each, it isn't a variable font). The 400 weight is preloaded on AR pages. Inter stays as the fallback for Latin text in Arabic pages.
- **Layout** uses logical properties throughout (`ms-`, `start-`, `end-`). The image tool's arrow icons flip with `rtl:rotate-180`, so "earlier" points toward position 1 on the right. The logo is `dir="ltr"` so "PDF Ferry" reads correctly.
- **Image download name in Arabic:** `صور.pdf`.
- **All Arabic copy is a draft** (`ar.json`, both AR content files, and AR privacy and terms): `needsNativeReview: true`. Reviewer notes: Arabic plurals in "{pages} صفحات" are not number-aware yet, and lines mixing English brand names follow default bidi ordering.

### Verified
- A real Arabic EPUB converted through the local API: page 2 body text has correctly joined letters and right-to-left alignment (`containers/converter/test/artifacts/arabic-p2.png`). This backs up the claim on `/ar/epub-to-pdf`.
- SEO lint now also checks hreflang reciprocity (every alternate exists, links back with the same set, has the right `lang`, and x-default points to en) and that related links resolve. It passes on 19 pages.
- `e2e/rtl.ar.spec.ts` (about 5 s):
  - On all 3 AR pages: `dir=rtl`, the logo on the right and the language switch on the left, the h1 text starting at the right edge, Plex Arabic in use, no horizontal overflow, and full-page screenshot baselines.
  - The 3-image AR flow: image 1 is right of image 2, and the PDF keeps the order, named `صور.pdf`.
  - The hreflang pairs and the language switch.

## P6: SEO and quality pass (2026-11-26)

### Choices
- **Sitemap:** `@astrojs/sitemap` 3.7 with i18n. It outputs 17 URLs with `xhtml:link` alternates only on the 5 bilingual pages, and excludes both 404 pages. URLs have no trailing slash.
- **robots.txt** is generated at build (`src/pages/robots.txt.ts`): allow all, `Disallow: /api/`, plus the sitemap URL. With `PUBLIC_NOINDEX=true` (staging) it's `Disallow: /` instead.
- **Staging noindex** comes from one build var, `PUBLIC_NOINDEX=true`. It sets `<meta name="robots" content="noindex">` on every page, makes `robots.txt` `Disallow: /`, and adds `X-Robots-Tag: noindex` to every static response through `dist/_headers` (written by `scripts/postbuild.mjs`). The Worker's `NOINDEX` var adds the same header to `/api/*`.
- **`_headers`** also sets `X-Content-Type-Options: nosniff` and `Referrer-Policy` site-wide, and a 1-year immutable cache for `/_astro/*` and `/fonts/*`. CSP and Permissions-Policy come in P7.
- **OG images** (1200x630) are rendered with Playwright's Chromium from an HTML card (`scripts/og-image.mjs`, run by hand when the design changes): `og/default.png` (EN) and `og/default-ar.png` (AR), using the self-hosted fonts.
- **Trailing slash redirects:** Workers Static Assets (`html_handling: drop-trailing-slash`) answers `/epub-to-pdf/` and `/epub-to-pdf.html` with a **307**, not a 301/308. Every page has a self-referencing canonical and the sitemap lists only clean URLs, so search engines settle on the right URL. Routing all HTML through the Worker just to send a 308 would cost a Worker invocation per page view, so we accept the 307.
- **404s:** `/nope` serves the EN 404 and `/ar/nope` the AR 404 (`not_found_handling: 404-page` picks the nearest `404.html`), both with status 404 and noindex.
- **SEO lint** now also checks that every indexable page (has a canonical, no noindex) is in the sitemap and nothing else is, that there are no trailing slashes in it, and that robots.txt disallows `/api/` and points to the sitemap.
- **Lighthouse budgets** (`pnpm lighthouse`, mobile, against `pnpm dev`):

  | Page | Performance | SEO | Accessibility | Initial JS |
  |---|---|---|---|---|
  | `/epub-to-pdf` | 100 | 100 | 100 | 14 KB |
  | `/image-to-pdf` | 99 | 100 | 100 | 13 KB |
  | `/ar/image-to-pdf` | 100 | 100 | 100 | 13 KB |

  All within the budgets (performance >= 90, SEO 100, accessibility >= 95, JS <= 80 KB). pdf-lib and the HEIC decoder aren't requested on page load. Local numbers come from `wrangler dev`, so re-check on staging in P8.
- **Tooling fix:** the first Lighthouse runs had no performance score (`tslib_1.__spreadArray is not a function`). An interrupted install had left `intl-messageformat` without its `tslib` 2.x link, so it fell back to a hoisted `tslib` 1.14. Relinking fixed it. `pnpm-workspace.yaml` also declares `tslib` for `@paulirish/trace_engine` (`packageExtensions`), which imports it without listing it.
- **Bug fix (found by the human in the browser):** the first file of a second batch could fail with `INTERNAL` ("Something went wrong on our side") before uploading. Preact re-rendered the empty Turnstile container and wiped the widget. When the session later needed renewing, `turnstile.reset()` threw "Cannot find Widget", which surfaced as INTERNAL. Later files reused the session that had just been created, so only the first file failed. Fix: the container uses `dangerouslySetInnerHTML={{ __html: "" }}` so Preact never diffs its children; `SessionManager` renders the widget again if it's missing; and the background reset after a session can no longer throw. Verified in the browser by running a second batch with a clock pushed forward 31 minutes, forcing session renewal: all files converted.

## Feature: cancel a conversion (requested by the human, 2026-11-26)

- **UI:** files that are uploading, in line or converting show a **Cancel** button (`aria-label` "Cancel converting {name}"). Cancelling aborts the upload (`XMLHttpRequest.abort`) or the polling, marks the file "Cancelled", and the batch moves on to the next file. Waiting files can now be removed while a batch runs; the batch re-reads the list before each file.
- **API:** `DELETE /api/jobs/:id`. The job UUID is the capability, as for GET. A queued or processing job becomes `failed` with `error_code = CANCELLED`, and its R2 input and output are deleted. Finished jobs are left unchanged. `CANCELLED` was added to the shared error codes (409, but only ever stored, never returned as an HTTP error).
- **Consumer is cancel-safe:** `markProcessing`, `markDone`, `markFailed` and the busy requeue now only update jobs in `queued`/`processing`, so a cancelled job is never revived or overwritten. A job cancelled before it starts is skipped without contacting a container. One cancelled mid-conversion has its result thrown away (`job_discarded`), with the job status checked again before and after the R2 write.
- **Limit:** a running container isn't interrupted. It finishes the current file (bounded by `CONVERT_TIMEOUT_S`) and the result is discarded. A container-side abort endpoint could be added later if wasted conversions show up in the stats.
- **Tests:** 5 new Worker tests (cancel queued, skip in the consumer, cancel mid-conversion discards output, finished job unchanged, 404). In the browser: an EPUB cancelled mid-conversion, followed by 2 more files in the same batch that converted; the server logs show `job_cancelled` then `job_discarded`.
- Also fixed: `isErrorCode` used `in`, which also matched inherited keys such as `toString`; it now uses `Object.hasOwn`.

## Arabic font: Noto Naskh Arabic (human's choice, 2026-11-26)
- Replaced IBM Plex Sans Arabic with **Noto Naskh Arabic** (OFL-1.1), the variable build from `@fontsource-variable/noto-naskh-arabic`: one Arabic-subset woff2 (`public/fonts/naskh-arabic.woff2`, 94 KB, weights 400 to 700), preloaded on AR pages. Weights above 700 (the extrabold h1) render at 700.
- Updated `global.css`, the preload in `Base.astro`, the OG image script (the AR OG image was re-rendered), and the RTL test's font assertion. The AR screenshot baselines were refreshed.
- Lighthouse after the change: `/ar/image-to-pdf` perf 100, SEO 100, a11y 100 (unchanged).

## Arabic headings and buttons: Noto Kufi Arabic (human's choice, 2026-11-26)
- **Noto Kufi Arabic** (OFL-1.1, variable 100 to 900, Arabic subset, `public/fonts/kufi-arabic.woff2`, 124 KB) is used for `h1` to `h4`, `button` and `a[download]` on AR pages (line height 1.5 on headings). Body text stays Noto Naskh Arabic. Both Arabic fonts are preloaded on AR pages.
- The AR OG image title is rendered in Kufi. The RTL test also asserts the h1 uses Kufi, and the AR screenshot baselines were refreshed (before the button change).
- Lighthouse after adding Kufi for headings: all 3 budget pages at perf 100, SEO 100, a11y 100. Buttons in Kufi: the human will validate it.
