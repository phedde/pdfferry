export const ERROR_CODES = {
  INVALID_OPTIONS: 400,
  UNSUPPORTED_FORMAT: 415,
  FILE_TOO_LARGE: 413,
  SESSION_REQUIRED: 401,
  RATE_LIMITED: 429,
  DRM_PROTECTED: 422,
  CORRUPT_FILE: 422,
  ARCHIVE_TOO_LARGE: 422,
  TIMEOUT: 504,
  NOT_FOUND: 404,
  /** Job cancelled by the user. Stored as the job's error_code; not returned as an HTTP error. */
  CANCELLED: 409,
  INTERNAL: 500,
} as const;
export type ErrorCode = keyof typeof ERROR_CODES;

export function isErrorCode(v: unknown): v is ErrorCode {
  return typeof v === "string" && Object.hasOwn(ERROR_CODES, v);
}
