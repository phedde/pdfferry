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
