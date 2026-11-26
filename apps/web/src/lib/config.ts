// Build-time public config.
// The Turnstile test key "1x00000000000000000000AA" always passes; it's the local-dev fallback only.
// Production builds must set PUBLIC_TURNSTILE_SITE_KEY (enforced in P7).
export const TURNSTILE_SITE_KEY: string = import.meta.env.PUBLIC_TURNSTILE_SITE_KEY || "1x00000000000000000000AA";
/** Must match MAX_UPLOAD_MB in wrangler.jsonc. */
export const MAX_UPLOAD_MB = Number(import.meta.env.PUBLIC_MAX_UPLOAD_MB || 95);
