import { Container, getContainer } from "@cloudflare/containers";

export class Converter extends Container<Env> {
  defaultPort = 8080;
  sleepAfter = "5m"; // cost control: an awake instance is billed for memory even when idle
  enableInternet = false; // conversion needs no network; also blocks remote resource fetches in EPUBs
}

/**
 * Primary-first routing helper. Never pick instances at random:
 * random routing keeps every instance awake and multiplies the memory bill.
 * Callers try index 0 first and only move to 1..n when the lower instance answers 503 BUSY.
 */
export function containerStub(env: Env, index: number) {
  return getContainer(env.CONVERTER, `conv-${index}`);
}
