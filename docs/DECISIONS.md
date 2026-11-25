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
