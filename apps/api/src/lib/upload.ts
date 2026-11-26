import { MAGIC_PEEK_BYTES } from "@pdfferry/shared";

/**
 * Read the first bytes of a request body for a magic-byte check, and return a
 * fixed-length stream that replays those bytes followed by the rest of the body.
 * R2 needs a known length, so we wrap everything in a FixedLengthStream.
 */
export async function peekBody(body: ReadableStream<Uint8Array>, length: number) {
  const reader = body.getReader();
  const head: Uint8Array[] = [];
  let have = 0;
  let done = false;
  while (have < MAGIC_PEEK_BYTES) {
    const r = await reader.read();
    if (r.done) {
      done = true;
      break;
    }
    head.push(r.value);
    have += r.value.byteLength;
  }
  const headBytes = new Uint8Array(have);
  let o = 0;
  for (const chunk of head) {
    headBytes.set(chunk, o);
    o += chunk.byteLength;
  }

  const { readable, writable } = new FixedLengthStream(length);
  const pump = (async () => {
    const writer = writable.getWriter();
    try {
      await writer.write(headBytes);
      while (!done) {
        const r = await reader.read();
        if (r.done) break;
        await writer.write(r.value);
      }
      await writer.close();
    } catch (e) {
      await writer.abort(e).catch(() => {});
      reader.cancel().catch(() => {});
    }
  })();
  return { head: headBytes, stream: readable, pump, cancel: () => reader.cancel().catch(() => {}) };
}
