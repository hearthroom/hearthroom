import { expect, it } from "vitest";
import { inspectEngine } from "../src/engine-asset";

const encoder = new TextEncoder();
function model(fields: object) {
  const json = encoder.encode(JSON.stringify({ asset: { version: "2.0" }, ...fields }));
  const data = new Uint8Array(20 + Math.ceil(json.length / 4) * 4).fill(32);
  const view = new DataView(data.buffer);
  [0x46546c67, 2, data.length, data.length - 20, 0x4e4f534a].forEach((n, i) => view.setUint32(i * 4, n, true));
  data.set(json, 20);
  return data;
}
async function inspect(fields: object, vrm = false) {
  const bytes = model(fields);
  const check = inspectEngine(vrm ? "vrm" : "glb", bytes.length);
  for (const b of bytes) await check.consume(Uint8Array.of(b));
  return check.finish();
}
it("recognizes both VRM metadata families even on .glb and shows only native terms", async () => {
  const extensions = {
    VRM: { specVersion: "0.0", meta: { author: "A", licenseName: "Other", contactInformation: "private" } },
    VRMC_vrm: { specVersion: "1.0", meta: { authors: ["B"] } },
  };
  const result = await inspect({ extensions }, true);
  expect(result.issue).toBeUndefined();
  expect(result.terms).toHaveLength(2);
  expect(JSON.stringify(result.terms)).not.toContain("private");
  expect(
    (
      await inspect({
        extensions: { ...extensions, VRMC_vrm: { specVersion: "1.0", meta: { allowRedistribution: false } } },
      })
    ).issue?.reason,
  ).toBe("engine_rights_denied");
  expect((await inspect({}, true)).issue?.reason).toBe("engine_format_invalid");
});

it("blocks VRM 0.x Redistribution_Prohibited on both .vrm and .glb while keeping native terms", async () => {
  const extensions = {
    VRM: { specVersion: "0.0", meta: { author: "A", licenseName: "Redistribution_Prohibited" } },
  };
  for (const vrm of [true, false]) {
    const result = await inspect({ extensions }, vrm);
    expect(result.issue?.reason).toBe("engine_rights_denied");
    expect(result.terms).toHaveLength(1);
    expect(result.terms[0]?.fields.licenseName).toBe("Redistribution_Prohibited");
  }
});

it("caps inline buffer probes under malicious JPEG magic floods and fails closed when referenced", async () => {
  const unit = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0xff, 0xff]);
  const raw = new Uint8Array(256 * 1024);
  for (let i = 0; i + unit.length <= raw.length; i += unit.length) raw.set(unit, i);
  // Append a valid PNG after the flood so we can verify fail-closed behavior if referenced.
  const pngOffset = raw.length - 36;
  raw.set([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 1, 0, 0, 0, 1], pngOffset);
  let binStr = "";
  for (let i = 0; i < raw.length; i += 32768) binStr += String.fromCharCode(...raw.subarray(i, i + 32768));
  const uri = "data:application/octet-stream;base64," + btoa(binStr);

  const started = performance.now();
  const unreferenced = await largeIndex(
    JSON.stringify({ asset: { version: "2.0" }, buffers: [{ byteLength: raw.length, uri }] }),
  );
  const elapsedMs = performance.now() - started;
  expect(unreferenced).toBeUndefined();
  expect(elapsedMs).toBeLessThan(80);

  // Referencing an image placed past the probe cap must fail closed rather than bypassing validation.
  const referenced = await largeIndex(
    JSON.stringify({
      asset: { version: "2.0" },
      buffers: [{ byteLength: raw.length, uri }],
      bufferViews: [{ buffer: 0, byteOffset: pngOffset, byteLength: 33 }],
      images: [{ mimeType: "image/png", bufferView: 0 }],
    }),
  );
  expect(referenced).toBe("engine_format_invalid");
});

it("discards oversized unnecessary text fields like materials[].name and nodes[].name while validating later fields", async () => {
  const big = "x".repeat(8 * 1024 * 1024);
  const ok = await largeIndex(
    '{"asset":{"version":"2.0"},"materials":[{"name":"' + big + '"}],"nodes":[{"name":"' + big + '"}]}',
  );
  expect(ok).toBeUndefined();
  const badLate = await largeIndex(
    '{"asset":{"version":"2.0"},"materials":[{"name":"' + big + '"}],"nodes":[{"name":"' + big + '","mesh":1}]}',
  );
  expect(badLate).toBe("engine_format_invalid");
});
it("accepts optional extensions and accounts for declared geometry without allocation", async () => {
  const geometry = async (count: number) =>
    await inspect({ accessors: [{ componentType: 5126, count, type: "SCALAR" }], extensionsUsed: ["VENDOR_extra"] });
  expect((await geometry(67108864)).issue).toBeUndefined();
  expect((await geometry(67108865)).issue).toMatchObject({ reason: "engine_geometry_limit", estimated: 268435460 });
  expect((await inspect({ extensionsRequired: ["VENDOR_extra"] })).issue?.extension).toBe("VENDOR_extra");
});
it.each([
  { images: [{ uri: "https://example.org/image.png" }] },
  { buffers: [{ byteLength: 1, uri: "a.bin" }] },
  { bufferViews: [{ buffer: 0, byteLength: 4 }] },
  { textures: [{ source: 4 }] },
  { nodes: [{ mesh: 2 }] },
  { images: [{ uri: "data:image/png;base64,AAAA" }] },
  { asset: { version: "1.0" } },
  { extensions: { VRMC_vrm: { specVersion: "1.0", meta: { thumbnailImage: 0 } } } },
])("rejects invalid model references %#", async (fields) => {
  expect((await inspect(fields)).issue?.reason).toBe("engine_format_invalid");
});

it("matches the embedded WebP extension, with a data URI and no duplicate declaration", async () => {
  const bytes = new Uint8Array(30);
  bytes.set(encoder.encode("RIFF"));
  bytes[4] = 22;
  bytes.set(encoder.encode("WEBPVP8X"), 8);
  const data = "data:image/webp;base64," + btoa(String.fromCharCode(...bytes));
  expect(
    (await inspect({ images: [{ uri: data }], textures: [{ extensions: { EXT_texture_webp: { source: 0 } } }] }))
      .issue,
  ).toBeUndefined();
});
it("requires a meshopt output or an explicit fallback for a buffer without bytes", async () => {
  expect(
    (
      await inspect({
        buffers: [{ byteLength: 1, uri: "data:application/octet-stream;base64,AA==" }, { byteLength: 4 }],
      })
    ).issue?.reason,
  ).toBe("engine_format_invalid");
});

it("ignores opaque optional material fields and validates required variant mappings", async () => {
  const make = (material: number, variants: number[]) => ({
    extensions: { KHR_materials_variants: { variants: [{ name: "Blue" }] } },
    materials: [{}],
    accessors: [{ type: "VEC3", componentType: 5126, count: 3 }],
    meshes: [
      {
        primitives: [
          {
            attributes: { POSITION: 0 },
            extensions: { KHR_materials_variants: { mappings: [{ material, variants }] } },
          },
        ],
      },
    ],
  });
  expect((await inspect(make(0, [0]))).issue).toBeUndefined();
  expect.soft((await inspect(make(1, [0]))).issue?.reason).toBe("engine_format_invalid");
  expect.soft((await inspect(make(0, [1]))).issue?.reason).toBe("engine_format_invalid");
  expect.soft((await inspect(make(0, []))).issue?.reason).toBe("engine_format_invalid");
  expect(
    (
      await inspect({
        extensionsUsed: ["ACME_demo"],
        materials: [{ extensions: { ACME_demo: { customTexture: "opaque" } } }],
      })
    ).issue,
  ).toBeUndefined();
});

it("accounts for ETC1S with zero uncompressed length and validates all level regions", async () => {
  const bytes = new Uint8Array(177);
  bytes.set([171, 75, 84, 88, 32, 50, 48, 187, 13, 10, 26, 10]);
  for (const [at, n] of [
    [16, 1],
    [20, 16384],
    [24, 8192],
    [36, 1],
    [40, 1],
    [44, 1],
    [48, 104],
    [52, 28],
    [64, 136],
    [72, 40],
    [80, 176],
    [88, 1],
    [104, 28],
  ])
    new DataView(bytes.buffer).setUint32(at, n, true);
  bytes[116] = 163;
  const issue = async (at: number, n: number) => {
    const copy = bytes.slice();
    new DataView(copy.buffer).setUint32(at, n, true);
    const scan = inspectEngine("ktx2", copy.length);
    for (const b of copy) await scan.consume(Uint8Array.of(b));
    return scan.finish().issue;
  };
  expect(await issue(20, 16384)).toBeUndefined();
  expect((await issue(20, 16385))?.limit).toBe(16384);
  expect((await issue(24, 8193))?.limit).toBe(512 * 1024 * 1024);
  for (const [at, n] of [
    [80, 140],
    [84, 0xffffffff],
    [36, 3],
    [96, 1],
  ])
    expect((await issue(at, n))?.reason).toBe("engine_format_invalid");
});

it("rejects ambiguous export keys outside opaque extras", async () => {
  const fields = {
    extensions: { VRMC_vrm: { specVersion: "1.0", meta: { AllowRedistribution: false, allowRedistribution: true } } },
  };
  expect((await inspect({ extras: fields })).issue).toBeUndefined();
  expect((await inspect(fields)).issue?.reason).toBe("engine_format_invalid");
});

it("streams large base64 buffers without treating their text as a GLB index", async () => {
  const text = "A".repeat(8 * 1024 * 1024);
  const data = model({
    buffers: [{ byteLength: 6 * 1024 * 1024, uri: "data:application/octet-stream;base64," + text }],
  });
  async function scan() {
    const c = inspectEngine("glb", data.length);
    for (let i = 0; i < data.length; i += 65533) await c.consume(data.subarray(i, i + 65533));
    return c.finish().issue;
  }
  expect(await scan()).toBeUndefined();
  data[data.length - 100] = 33;
  expect((await scan())?.reason).toBe("engine_format_invalid");
});
it("does not trust a JPEG SOF with zero components", async () => {
  const uri = "data:image/jpeg;base64," + btoa(String.fromCharCode(255, 216, 255, 192, 0, 8, 8, 0, 1, 0, 1, 0));
  expect((await inspect({ images: [{ uri }] })).issue?.reason).toBe("engine_format_invalid");
});
async function largeIndex(text: string) {
  const bytes = encoder.encode(text);
  const data = new Uint8Array(20 + Math.ceil(bytes.length / 4) * 4).fill(32);
  const view = new DataView(data.buffer);
  [0x46546c67, 2, data.length, data.length - 20, 0x4e4f534a].forEach((n, i) => view.setUint32(i * 4, n, true));
  data.set(bytes, 20);
  const scan = inspectEngine("glb", data.length);
  for (let i = 0; i < data.length; i += 65533) if (!(await scan.consume(data.subarray(i, i + 65533)))) break;
  return scan.finish().issue?.reason;
}

it("streams JSON padding and opaque extras, preserving validation beyond the discarded text", async () => {
  const prefix = '{"asset":{"version":"2.0"}';
  const extra = prefix + ',"extras":{"text":"' + "x".repeat(8388608) + '","script":"ignored"';
  expect(await largeIndex(prefix + "}" + " ".repeat(8388608))).toBeUndefined();
  expect(await largeIndex(extra + "}}")).toBeUndefined();
  expect(await largeIndex(extra + ',"te\\u0078t":1}}')).toBe("engine_format_invalid");
  expect(await largeIndex(extra + ',"list":[1,]}}')).toBe("engine_format_invalid");
  expect(await largeIndex(extra + '},"nodes":[{"mesh":1}]}')).toBe("engine_format_invalid");
  expect(
    await largeIndex(
      extra + '},"extensions":{"VRMC_vrm":{"specVersion":"1.0","meta":{"allowRedistribution":false}}}}',
    ),
  ).toBe("engine_rights_denied");
});

it("checks late image headers in inline buffers even when the views follow the buffer", async () => {
  const offset = 558504;
  const png = new Uint8Array(33);
  png.set([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82]);
  const view = new DataView(png.buffer);
  const run = (width: number) => {
    view.setUint32(16, width);
    view.setUint32(20, 1);
    const uri =
      "data:application/octet-stream;base64," +
      "A".repeat((offset / 3) * 4) +
      btoa(String.fromCharCode(...png)) +
      "A".repeat(8388608);
    return largeIndex(
      JSON.stringify({
        asset: { version: "2.0" },
        buffers: [{ uri, byteLength: offset + 33 + 6 * 1024 * 1024 }],
        bufferViews: [{ buffer: 0, byteOffset: offset, byteLength: 33 }],
        images: [{ mimeType: "image/png", bufferView: 0 }],
      }),
    );
  };
  expect(await run(1)).toBeUndefined();
  expect(await run(0)).toBe("engine_format_invalid");
  expect(await run(16385)).toBe("engine_texture_limit");
});
it("counts identical image URIs once across large index chunks, including their tails", async () => {
  const bytes = new Uint8Array(33);
  bytes.set([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82]);
  const view = new DataView(bytes.buffer);
  view.setUint32(16, 16384);
  view.setUint32(20, 8192);
  const png = "data:image/png;base64," + btoa(String.fromCharCode(...bytes));
  const large = png + "A".repeat(400000);
  const buffers = [
    { byteLength: 6 * 1024 * 1024, uri: "data:application/octet-stream;base64," + "A".repeat(8 * 1024 * 1024) },
  ];
  async function check(uris: string[], big = true) {
    const data = model({ images: uris.map((uri) => ({ uri })), buffers: big ? buffers : [] });
    const scan = inspectEngine("glb", data.length);
    for (let i = 0; i < data.length; i += 262144) if (!(await scan.consume(data.subarray(i, i + 262144)))) break;
    return scan.finish().issue?.reason;
  }
  expect(await check([png, png], false)).toBeUndefined();
  expect(await check([png])).toBeUndefined();
  expect.soft(await check([png, png])).toBeUndefined();
  expect.soft(await check([large, large])).toBeUndefined();
  expect(await check([large, large.slice(0, -1) + "B"])).toBe("engine_texture_limit");
});

it("preserves UTF-8 and escapes at JSON chunk boundaries and still checks late fields", async () => {
  const prefix = '{"asset":{"version":"2.0"},"extras":{"padding":"';
  const padded = (s: string) => prefix + "x".repeat(65535 - prefix.length) + s;
  for (const value of ["景色", "\\u666f", "\\\\", '\\"']) {
    expect(await largeIndex(padded(value + '"}}'))).toBeUndefined();
  }
  expect(await largeIndex(padded('\\uX001"}}'))).toBe("engine_format_invalid");
  expect(await largeIndex(padded('"},"extensionsRequired":["MISSING"]}'))).toBe("engine_extension_required");
  expect(await largeIndex(padded('"},"script":{}}'))).toBe("engine_format_invalid");
  expect(await largeIndex(padded('"},"Asset":{}}'))).toBe("engine_format_invalid");
});

it("matches header signatures split across base64 blocks and enforces view length", async () => {
  const offset = 49150;
  const bin = new Uint8Array(offset + 33);
  bin.set([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 1, 0, 0, 0, 1], offset);
  const uri = "data:application/octet-stream;base64," + btoa(String.fromCharCode(...bin));
  const read = (size: number) =>
    largeIndex(
      JSON.stringify({
        asset: { version: "2.0" },
        images: [{ mimeType: "image/png", bufferView: 0 }],
        bufferViews: [{ buffer: 0, byteOffset: offset, byteLength: size }],
        buffers: [{ uri, byteLength: bin.length }],
      }),
    );
  expect(await read(33)).toBeUndefined();
  expect(await read(32)).toBe("engine_format_invalid");
});

it("streams past long JPEG metadata without keeping the intervening payload", async () => {
  const app = String.fromCharCode(255, 225, 255, 255) + "x".repeat(65533);
  const jpeg =
    String.fromCharCode(255, 216) + app.repeat(6) + String.fromCharCode(255, 192, 0, 11, 8, 0, 1, 0, 1, 1, 1, 17, 0);
  const check = (s: string) =>
    largeIndex(JSON.stringify({ asset: { version: "2.0" }, images: [{ uri: "data:image/jpeg;base64," + btoa(s) }] }));
  expect(await check(jpeg)).toBeUndefined();
  expect(await check(jpeg.slice(0, -1))).toBe("engine_format_invalid");
});

it.each(["VP8X", "VP8 "])("confines %s dimensions to the declared BIN view", async (codec) => {
  for (const length of [25, 29, 30]) {
    const json = model({
      buffers: [{ byteLength: 32 }],
      bufferViews: [{ buffer: 0, byteLength: length }],
      images: [{ bufferView: 0, mimeType: "image/webp" }],
    });
    const bytes = new Uint8Array(json.length + 40);
    bytes.set(json);
    const header = new DataView(bytes.buffer);
    header.setUint32(8, bytes.length, true);
    header.setUint32(json.length, 32, true);
    header.setUint32(json.length + 4, 0x004e4942, true);
    const bin = bytes.subarray(json.length + 8);
    bin.set(encoder.encode("RIFF"));
    bin[4] = length - 8;
    bin.set(encoder.encode("WEBP" + codec), 8);
    if (codec === "VP8 ") bin.set([157, 1, 42, 1, 0, 1, 0], 23);
    const scan = inspectEngine("glb", bytes.length);
    await scan.consume(bytes);
    expect.soft(scan.finish().issue?.reason).toBe(length === 30 ? undefined : "engine_format_invalid");
  }
});

it("keeps thumbnail indices out of terms while still validating them", async () => {
  const info = (index: number) =>
    inspect({
      extensions: {
        VRM: { specVersion: "0.0", meta: { texture: -1, licenseName: "CC_BY" } },
        VRMC_vrm: { specVersion: "1.0", meta: { thumbnailImage: index } },
      },
      images: [{ uri: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwC" }],
    });
  const result = await info(0);
  expect(result.issue).toBeUndefined();
  expect(result.terms.map((t) => t.fields)).toEqual([{ licenseName: "CC_BY" }, {}]);
  expect((await info(1)).issue?.reason).toBe("engine_format_invalid");
});

it("identifies the original image when dimensions exceed the limit, but not for a total", async () => {
  function png(width: number, height: number) {
    const bytes = new Uint8Array(33);
    bytes.set([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82]);
    const view = new DataView(bytes.buffer);
    view.setUint32(16, width);
    view.setUint32(20, height);
    return "data:image/png;base64," + btoa(String.fromCharCode(...bytes));
  }
  const good = { uri: png(1, 1) };
  const large = { name: "Fur", uri: png(20000, 1) };
  const side = await inspect({ images: [good, large] });
  expect(side.issue).toMatchObject({
    reason: "engine_texture_limit",
    textureIndex: 1,
    textureName: "Fur",
    estimated: 20000,
    limit: 16384,
  });
  const named = await inspect({ images: [good, { uri: large.uri }], textures: [{ source: 1, name: "Coat" }] });
  expect(named.issue?.textureName).toBe("Coat");
  const total = await inspect({ images: [good, { name: "Coat", uri: png(16384, 8192) }] });
  expect(total.issue).toMatchObject({ reason: "engine_texture_limit", limit: 536870912 });
  expect(total.issue).not.toHaveProperty("textureIndex");
});

it("uses original image order when the BIN views are reversed", async () => {
  const doc = model({
    buffers: [{ byteLength: 72 }],
    bufferViews: [36, 0].map((byteOffset) => ({ buffer: 0, byteOffset, byteLength: 33 })),
    images: [
      { bufferView: 0, mimeType: "image/png", name: "Body" },
      { bufferView: 1, mimeType: "image/png" },
    ],
  });
  const bytes = new Uint8Array(doc.length + 8 + 72);
  const view = new DataView(bytes.buffer);
  bytes.set(doc);
  view.setUint32(8, bytes.length, true);
  view.setUint32(doc.length, 72, true);
  view.setUint32(doc.length + 4, 0x004e4942, true);
  for (const offset of [0, 36]) {
    const start = doc.length + 8 + offset;
    bytes.set([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82], start);
    view.setUint32(start + 16, offset ? 1 : 20000);
    view.setUint32(start + 20, 1);
  }
  const scan = inspectEngine("glb", bytes.length);
  await scan.consume(bytes);
  expect(scan.finish().issue).toMatchObject({
    textureIndex: 1,
    textureName: undefined,
    reason: "engine_texture_limit",
    limit: 16384,
  });
});
