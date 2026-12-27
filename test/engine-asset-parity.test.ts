import { describe, expect, it } from "vitest";
import fixture from "./fixtures/engine-asset-parity.json";
import { inspectEngine, type Engine } from "../src/engine-asset";

function decodeBase64(encoded: string): Uint8Array {
  const binary = atob(encoded);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

describe("shared Go/TS engine-asset parity corpus", () => {
  for (const tc of fixture.cases) {
    it(tc.name, async () => {
      const data = decodeBase64(tc.dataBase64);
      const chunkSizes = data.length <= 2048 ? [16, 32, 65536, data.length] : [65536, data.length];
      for (const step of chunkSizes) {
        const scan = inspectEngine(tc.ext as Engine, data.length);
        for (let pos = 0; pos < data.length; pos += step) {
          if (!(await scan.consume(data.subarray(pos, pos + step)))) break;
        }
        const issue = scan.finish().issue;
        const got = issue?.reason ?? "";
        expect(got, `${tc.name} (chunk=${step})`).toBe(tc.want);
        if ("wantExtension" in tc && tc.wantExtension) {
          expect(issue?.extension ?? "", `${tc.name} ext (chunk=${step})`).toBe(tc.wantExtension);
        }
      }
    });
  }
});
