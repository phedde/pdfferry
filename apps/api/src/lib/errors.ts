import type { Context } from "hono";
import { ERROR_CODES, type ErrorCode } from "@pdfferry/shared";

export function apiError(c: Context, code: ErrorCode) {
  return c.json({ code }, ERROR_CODES[code]);
}
