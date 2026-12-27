// UnityWebData1.0 directory. Consume opaque names without decoding or allocating
// them, even if a name or a little-endian field straddles two input blocks.
export class Directory {
  private readonly scratch = new Uint8Array(20);
  private readonly fields = new DataView(this.scratch.buffer);
  private used = 0;
  private skip = 0;
  private end = 0;
  private pos = 0;

  constructor(private readonly size: number) {}

  get complete() { return this.end > 20 && this.pos === this.end; }

  consume(bytes: Uint8Array): boolean {
    let i = 0;
    while (i < bytes.length && !this.complete) {
      if (this.skip) {
        const n = Math.min(this.skip, bytes.length - i);
        this.skip -= n;
        this.pos += n;
        i += n;
        continue;
      }
      const width = this.end ? 12 : 20;
      if (this.end && this.end - this.pos < width - this.used) return false;
      const n = Math.min(width - this.used, bytes.length - i);
      this.scratch.set(bytes.subarray(i, i + n), this.used);
      this.used += n;
      this.pos += n;
      i += n;
      if (this.used < width) continue;
      this.used = 0;
      if (!this.end) {
        if (String.fromCharCode(...this.scratch.subarray(0, 16)) !== "UnityWebData1.0\0") return false;
        this.end = this.fields.getUint32(16, true);
        if (this.end <= 20 || this.end > this.size) return false;
      } else {
        const offset = this.fields.getUint32(0, true);
        const length = this.fields.getUint32(4, true);
        this.skip = this.fields.getUint32(8, true);
        if (!this.skip || this.skip > this.end - this.pos || offset < this.end ||
            offset > this.size || length > this.size - offset) return false;
      }
    }
    return true;
  }
}

export function validUnityData(bytes: Uint8Array): boolean {
  const directory = new Directory(bytes.length);
  return directory.consume(bytes) && directory.complete;
}

const BLOCK = 256 * 1024;

async function* blocks(stream: ReadableStream<Uint8Array>) {
  const reader = stream.getReader();
  try {
    let block = new Uint8Array(BLOCK);
    let used = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      for (let i = 0; i < value.length;) {
        const n = Math.min(BLOCK - used, value.length - i);
        block.set(value.subarray(i, i + n), used);
        used += n;
        i += n;
        if (used === BLOCK) {
          yield block;
          block = new Uint8Array(BLOCK);
          used = 0;
        }
      }
    }
    if (used) yield block.subarray(0, used);
  } finally {
    await reader.cancel().catch(() => {});
  }
}

// A cold large response cannot be trusted until its last byte. Retain at most
// 400 block digests, then check each replayed block before releasing it. No
// unverified bytes go to the client or a committed cache entry.
export async function checkAssetStream(
  body: ReadableStream<Uint8Array>, size: number, expected: string,
  validator: { consume(bytes: Uint8Array): boolean | Promise<boolean>; readonly complete: boolean },
  stage: (block: Uint8Array) => Promise<void>,
): Promise<ArrayBuffer[] | "hash_mismatch" | "type_not_allowed"> {
  const digest = new crypto.DigestStream("SHA-256");
  const hash = digest.digest.catch(() => null);
  const writer = digest.getWriter();
  const hashes: ArrayBuffer[] = [];
  let total = 0;
  try {
    for await (const block of blocks(body)) {
      total += block.length;
      if (total > size) return "hash_mismatch";
      if (!(await validator.consume(block))) return "type_not_allowed";
      await writer.write(block);
      hashes.push(await crypto.subtle.digest("SHA-256", block));
      await stage(block);
    }
    await writer.close();
    if (!validator.complete) return "type_not_allowed";
    const result = await hash;
    if (!result || total !== size ||
        [...new Uint8Array(result)].map(n => n.toString(16).padStart(2, "0")).join("") !== expected) return "hash_mismatch";
    return hashes;
  } finally {
    await writer.abort().catch(() => {});
  }
}

export function verifiedReplay(body: ReadableStream<Uint8Array>, hashes: ArrayBuffer[]) {
  const iterator = blocks(body);
  let index = 0;
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      const item = await iterator.next();
      if (item.done && index === hashes.length) return controller.close();
      const expected = hashes[index++];
      if (item.done || !expected || !crypto.subtle.timingSafeEqual(await crypto.subtle.digest("SHA-256", item.value), expected)) {
        await iterator.return();
        throw new Error("Source changed during replay");
      }
      controller.enqueue(item.value);
    },
    async cancel() { await iterator.return(); },
  });
}

// Only slice a fully verified representation. The upstream request never
// carries Range. Ignore unsupported multi-range or stale If-Range per HTTP.
export function unityResponse(request: Request, full: Response, size: number): Response {
  const headers = new Headers(full.headers);
  headers.set("Accept-Ranges", "bytes");
  const validator = request.headers.get("If-Range");
  const range = /^bytes=(\d*)-(\d*)$/i.exec(request.headers.get("Range") ?? "");
  if (!range || (!range[1] && !range[2]) || (validator !== null && validator !== headers.get("ETag"))) {
    return new Response(full.body, { headers });
  }
  const start = range[1] ? Number(range[1]) : Math.max(0, size - Number(range[2]));
  const end = range[1] && range[2] ? Math.min(size - 1, Number(range[2])) : size - 1;
  if (start > end) {
    void full.body?.cancel().catch(() => {});
    headers.set("Content-Range", `bytes */${size}`);
    headers.delete("Content-Length");
    headers.set("Cache-Control", "no-store");
    return new Response(null, { headers, status: 416 });
  }
  headers.set("Content-Range", `bytes ${start}-${end}/${size}`);
  headers.set("Content-Length", String(end - start + 1));
  const reader = full.body!.getReader();
  let pos = 0;
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (pos > end) {
        await reader.cancel().catch(() => {});
        controller.close();
        return;
      }
      while (true) {
        const item = await reader.read();
        if (item.done) return controller.close();
        const from = Math.max(0, start - pos);
        const to = Math.min(item.value.length, end + 1 - pos);
        pos += item.value.length;
        if (from < to) {
          controller.enqueue(item.value.subarray(from, to));
          if (pos > end) {
            await reader.cancel().catch(() => {});
            controller.close();
          }
          return;
        }
        if (pos > end) {
          await reader.cancel().catch(() => {});
          controller.close();
          return;
        }
      }
    },
    cancel: reason => reader.cancel(reason),
  });
  return new Response(body, { status: 206, headers });
}
