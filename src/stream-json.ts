const CHUNK_CHARS = 32 * 1024;
const encoder = new TextEncoder();

function* jsonPieces(value: unknown): Generator<string, void> {
  if (typeof value === "string" && value.length > CHUNK_CHARS) {
    yield '"';
    for (let start = 0; start < value.length;) {
      let end = Math.min(start + CHUNK_CHARS, value.length);
      const last = value.charCodeAt(end - 1);
      if (end < value.length && last >= 0xd800 && last <= 0xdbff) end--;
      yield JSON.stringify(value.slice(start, end)).slice(1, -1);
      start = end;
    }
    yield '"';
  } else if (Array.isArray(value)) {
    yield "[";
    for (let i = 0; i < value.length; i++) {
      if (i) yield ",";
      yield* jsonPieces(value[i]);
    }
    yield "]";
  } else if (value && typeof value === "object") {
    yield "{";
    let first = true;
    for (const [key, item] of Object.entries(value)) {
      if (item === undefined || typeof item === "function" || typeof item === "symbol") continue;
      if (!first) yield ",";
      first = false;
      yield JSON.stringify(key);
      yield ":";
      yield* jsonPieces(item);
    }
    yield "}";
  } else {
    yield JSON.stringify(value) ?? "null";
  }
}

/** Serialize JSON data without creating a string for the entire document. */
export function streamJson(value: unknown): ReadableStream<Uint8Array> {
  const pieces = jsonPieces(value);
  return new ReadableStream({
    pull(controller) {
      let chunk = "";
      while (chunk.length < CHUNK_CHARS) {
        const next = pieces.next();
        if (next.done) {
          if (chunk) controller.enqueue(encoder.encode(chunk));
          controller.close();
          return;
        }
        chunk += next.value;
      }
      controller.enqueue(encoder.encode(chunk));
    },
    cancel() { pieces.return(); },
  });
}
