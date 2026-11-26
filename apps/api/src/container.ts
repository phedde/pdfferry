import { Container, getContainer } from "@cloudflare/containers";

export class Converter extends Container<Env> {
  defaultPort = 8080;
  sleepAfter = "5m"; // cost control: an awake instance is billed for memory even when idle
  enableInternet = false; // conversion needs no network; also blocks remote resource fetches in EPUBs

  constructor(ctx: DurableObjectState<{}>, env: Env) {
    super(ctx, env);
    this.envVars = {
      CONVERT_TIMEOUT_S: env.CONVERT_TIMEOUT_S,
      // The Worker already enforces MAX_UPLOAD_MB; the container cap is a backstop just above it.
      MAX_INPUT_MB: String(Number(env.MAX_UPLOAD_MB) + 1),
    };
  }
}

/**
 * Primary-first routing helper. Never pick instances at random:
 * random routing keeps every instance awake and multiplies the memory bill.
 * Callers try index 0 first and only move to 1..n when the lower instance answers 503 BUSY.
 */
export function containerStub(env: Env, index: number) {
  return getContainer(env.CONVERTER, `conv-${index}`);
}
