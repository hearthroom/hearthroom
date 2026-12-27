import { expect, it } from "vitest";
import { unityResponse } from "../src/unity-data";

it("cancels the source stream immediately once a 206 range reaches end", async () => {
  let reads = 0;
  let cancelled = false;
  const totalChunks = 64;
  const chunkSize = 1024;
  const size = totalChunks * chunkSize;
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (reads >= totalChunks) return controller.close();
      const chunk = new Uint8Array(chunkSize).fill(65 + (reads % 26));
      reads++;
      controller.enqueue(chunk);
    },
    cancel() {
      cancelled = true;
    },
  });
  const req = new Request("https://example.test/asset.hdr", { headers: { Range: "bytes=0-15" } });
  const res = unityResponse(req, new Response(body, { headers: { ETag: '"abc"' } }), size);
  expect(res.status).toBe(206);
  expect(res.headers.get("Content-Range")).toBe(`bytes 0-15/${size}`);
  expect(res.headers.get("Content-Length")).toBe("16");
  const text = await res.text();
  expect(text).toBe("A".repeat(16));
  expect(cancelled).toBe(true);
  expect(reads).toBe(1);
});

it("cancels immediately when a 206 range ends exactly on a chunk boundary", async () => {
  let reads = 0;
  let cancelled = false;
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (reads >= 10) return controller.close();
      const chunk = new Uint8Array(8).fill(65 + reads);
      reads++;
      controller.enqueue(chunk);
    },
    cancel() {
      cancelled = true;
    },
  }, { highWaterMark: 0 });
  const req = new Request("https://example.test/asset.hdr", { headers: { Range: "bytes=4-15" } });
  const res = unityResponse(req, new Response(body, { headers: { ETag: '"abc"' } }), 80);
  expect(res.status).toBe(206);
  expect(await res.text()).toBe("AAAA" + "B".repeat(8));
  expect(cancelled).toBe(true);
  expect(reads).toBe(2);
});
