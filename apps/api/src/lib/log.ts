/** Structured logs. Never pass file contents or file names. */
export interface LogFields {
  evt: string;
  jobId?: string;
  format?: string;
  bytes?: number;
  ms?: number;
  code?: string;
  instance?: number;
  [k: string]: string | number | boolean | undefined;
}

export function log(fields: LogFields) {
  console.log(JSON.stringify(fields));
}
