// Shared by the author picker and the Worker. Read only the GLB directory,
// embedded image headers and KTX2 indices. Never follow URIs or decode pixels.
export const engineTypes = {
  glb: "model/gltf-binary",
  vrm: "application/x-vrm",
  ktx2: "image/ktx2",
  hdr: "image/vnd.radiance",
} as const;
export type Engine = keyof typeof engineTypes;
export type Terms = { version: string; fields: Record<string, string>; missing: boolean };
type Issue = {
  textureIndex?: number;
  textureName?: string;
  reason: string;
  extension?: string;
  estimated?: number;
  limit?: number;
};
type Scan<T> = Generator<[offset: number, length: number], T, Uint8Array>;

export const TEXTURE_SIDE = 16384;
export const TEXTURES = 512 * 1024 * 1024;
const GEOMETRY = 256 * 1024 * 1024;
const MAX_INLINE_ACTIVE_PROBES = 64;
const MAX_INLINE_TOTAL_PROBES = 2048;
const MAX_INLINE_HEADERS = 1024;
const MAX_STRING_KEEP = 1024;
const MAX_JSON_DEPTH = 10000;
const invalid: Issue = { reason: "engine_format_invalid" };
function check(ok: unknown): asserts ok {
  if (!ok) throw invalid;
}
function limit(estimated: number, max: number) {
  if (estimated > max)
    throw { reason: max === GEOMETRY ? "engine_geometry_limit" : "engine_texture_limit", estimated, limit: max };
}
function integer(n: number, min = 0) {
  check(Number.isSafeInteger(n) && n >= min);
  return n;
}
function fits(start: number, length: number, size: number) {
  check(integer(start) <= size && integer(length, 1) <= size - start);
}
const view = (b: Uint8Array) => new DataView(b.buffer, b.byteOffset, b.length);
const u32 = (b: Uint8Array, i: number) => view(b).getUint32(i, true);
const u64 = (b: Uint8Array, i: number) => integer(Number(view(b).getBigUint64(i, true)));

// URI headers are decoded before their enclosing view may be known. Record
// their required bounds and check them when the view length is available.
type Extent = { min: number; exact?: number };
function requireSize(size: number | Extent, n: number, exact = false) {
  if (typeof size === "number") check(exact ? size === n : size >= n);
  else if (exact) size.exact = n;
  else size.min = Math.max(size.min, n);
}
function* ktx(start: number, size: number | Extent): Scan<number> {
  const h = yield [start, 80];
  check(String.fromCharCode(...h.subarray(0, 12)) === "\xabKTX 20\xbb\r\n\x1a\n");
  const format = u32(h, 12),
    w = u32(h, 20),
    height = u32(h, 24),
    d = u32(h, 28);
  const layers = Math.max(1, u32(h, 32)),
    faces = u32(h, 36),
    levels = Math.max(1, u32(h, 40)),
    scheme = u32(h, 44);
  const side = Math.max(w, height, d);
  check(
    w &&
      (!d || height) &&
      (faces === 1 || (faces === 6 && w === height && !d)) &&
      levels <= 32 - Math.clz32(side) &&
      [1, 2, 4, 8].includes(u32(h, 16)) &&
      scheme <= 3,
  );
  limit(side, TEXTURE_SIDE);
  let end = 80 + 24 * levels;
  function region(pos: number, n: number, align: number) {
    if (!n) return check(!pos);
    check(pos >= end && !(pos % align));
    requireSize(size, pos + n);
    end = pos + n;
  }
  const entries = yield [start + 80, 24 * levels];
  const df = u32(h, 48),
    dl = u32(h, 52),
    sl = u64(h, 72);
  check(dl >= 28);
  region(df, dl, 4);
  region(u32(h, 56), u32(h, 60), 4);
  region(u64(h, 64), sl, 8);
  const descriptor = yield [start + df, 13];
  const color = descriptor[12];
  check(
    u32(descriptor, 0) === dl &&
      (scheme === 1 ? !format && color === 163 && sl >= 20 : !sl && (format || color === 166)),
  );
  let total = 0;
  for (let i = levels - 1; i >= 0; i--) {
    const n = u64(entries, i * 24 + 8),
      raw = u64(entries, i * 24 + 16);
    check(n && (scheme !== 0 || raw === n) && (scheme === 1) === !raw);
    region(u64(entries, i * 24), n, 1);
    const x = Math.max(1, w >> i),
      y = Math.max(1, height >> i),
      z = Math.max(1, d >> i);
    total += Math.max(raw, x * y * z * layers * faces * 4);
    limit(total, TEXTURES);
    if ((format >= 131 && format <= 156) || (!format && color === 166)) {
      const block = [131, 132, 133, 134, 139, 140, 147, 148, 149, 150, 153, 154].includes(format) ? 8 : 16;
      check(raw === Math.ceil(x / 4) * Math.ceil(y / 4) * z * layers * faces * block);
    }
  }
  requireSize(size, end, true);
  return total;
}

function* image(mime: string, start: number, n: number | Extent): Scan<number> {
  if (mime === "image/ktx2") {
    requireSize(n, 104);
    return yield* ktx(start, n);
  }
  let w = 0,
    h = 0;
  if (mime === "image/png") {
    requireSize(n, 33);
    const b = yield [start, 24];
    check(
      String.fromCharCode(...b.subarray(0, 8)) === "\x89PNG\r\n\x1a\n" &&
        view(b).getUint32(8) === 13 &&
        u32(b, 12) === 0x52444849,
    );
    w = view(b).getUint32(16);
    h = view(b).getUint32(20);
  } else if (mime === "image/webp") {
    requireSize(n, 25);
    const b = yield [start, 25];
    check(u32(b, 0) === 0x46464952 && u32(b, 8) === 0x50424557);
    requireSize(n, u32(b, 4) + 8, true);
    const codec = String.fromCharCode(...b.subarray(12, 16));
    if (codec === "VP8X") {
      requireSize(n, 30);
      const rest = yield [start + 25, 5];
      w = 1 + b[24] + rest[0] * 256 + rest[1] * 65536;
      h = 1 + rest[2] + rest[3] * 256 + rest[4] * 65536;
    } else if (codec === "VP8L") {
      check(b[20] === 47);
      w = 1 + (u32(b, 21) & 0x3fff);
      h = 1 + ((u32(b, 21) >>> 14) & 0x3fff);
    } else if (codec === "VP8 ") {
      requireSize(n, 30);
      const rest = yield [start + 25, 5];
      check(b[23] === 157 && b[24] === 1 && rest[0] === 42);
      w = u32(rest, 1) & 0x3fff;
      h = (u32(rest, 1) >>> 16) & 0x3fff;
    }
  } else if (mime === "image/jpeg") {
    requireSize(n, 10);
    check(view(yield [start, 2]).getUint16(0) === 0xffd8);
    for (let pos = 2; ;) {
      check((yield [start + pos++, 1])[0] === 0xff);
      let marker = 0xff;
      while (marker === 0xff) {
        marker = (yield [start + pos++, 1])[0];
      }
      const sof = marker === 192 || marker === 193 || marker === 194;
      check(
        sof ||
          marker === 196 ||
          marker === 219 ||
          marker === 221 ||
          (marker >= 224 && marker <= 239) ||
          marker === 254,
      );
      const len = view(yield [start + pos, 2]).getUint16(0);
      check(len >= 2);
      requireSize(n, pos + len);
      if (sof) {
        check(len >= 8);
        const frame = yield [start + pos + 2, len - 2];
        const fv = view(frame);
        const channels = fv.getUint8(5);
        check(fv.getUint8(0) === 8 && (channels === 1 || channels === 3 || channels === 4) && len === 8 + 3 * channels);
        h = fv.getUint16(1);
        w = fv.getUint16(3);
        const seen = new Set<number>();
        for (let i = 0; i < channels; i++) {
          const cid = frame[6 + 3 * i];
          check(!seen.has(cid));
          seen.add(cid);
          const hv = frame[7 + 3 * i];
          const hf = hv >> 4,
            vf = hv & 0x0f;
          const tq = frame[8 + 3 * i];
          check(hf >= 1 && hf <= 4 && vf >= 1 && vf <= 4 && tq <= 3);
        }
        break;
      }
      pos += len;
    }
  }
  check(w && h);
  limit(Math.max(w, h), TEXTURE_SIDE);
  return w * h * 4;
}

// Radiance supports raw pixels, legacy runs and per-channel scanline RLE.
// Retain only the current header line or incomplete scanline.
function radiance() {
  let line = "",
    header = 0,
    format = false,
    width = 0,
    rows = 0,
    used = 0;
  let row = new Uint8Array();
  function scan(): number {
    if (used < 4) return 0;
    let i = 0;
    if (width >= 8 && row[0] === 2 && row[1] === 2 && row[2] < 128) {
      check(view(row).getUint16(2) === width);
      i = 4;
      for (let channel = 0; channel < 4; channel++) {
        for (let left = width; left;) {
          if (i >= used) return 0;
          const code = row[i++],
            count = code > 128 ? code - 128 : code;
          check(count && count <= left);
          left -= count;
          i += code > 128 ? 1 : count;
          if (i > used) return 0;
        }
      }
    } else {
      let shift = 0,
        needHi = false;
      for (let left = width; left; i += 4) {
        if (i + 4 > used) return 0;
        if (row[i] === 1 && row[i + 1] === 1 && row[i + 2] === 1) {
          check(left < width && shift <= 8 && !(shift === 8 && row[i + 3] === 0));
          left -= row[i + 3] << shift;
          check(left >= 0);
          needHi = shift === 0 && row[i + 3] === 0;
          shift += 8;
        } else {
          check(!needHi);
          left--;
          shift = 0;
        }
      }
      check(!needHi);
    }
    return i;
  }
  return {
    consume(bytes: Uint8Array) {
      let at = 0;
      while (!width && at < bytes.length) {
        const c = bytes[at++];
        if (c !== 10) {
          check(line.length < 65536);
          line += String.fromCharCode(c);
          continue;
        }
        line = line.replace(/\r$/, "");
        if (!header) {
          check(line === "#?RADIANCE" || line === "#?RGBE");
          header++;
        } else if (header === 1) {
          if (!line) {
            check(format);
            header++;
          } else if (line.startsWith("FORMAT=")) {
            check(!format && line === "FORMAT=32-bit_rle_rgbe");
            format = true;
          }
        } else {
          const m = /^[+-]([XY])\s+(\d+)\s+[+-]([XY])\s+(\d+)$/.exec(line.trim());
          check(m && m[1] !== m[3]);
          rows = integer(Number(m[2]), 1);
          width = integer(Number(m[4]), 1);
          limit(Math.max(rows, width), TEXTURE_SIDE);
          limit(width * rows * 8, TEXTURES);
          row = new Uint8Array(8 * width + 4);
        }
        line = "";
      }
      while (at < bytes.length) {
        check(rows && used < row.length);
        const n = Math.min(row.length - used, bytes.length - at);
        row.set(bytes.subarray(at, at + n), used);
        used += n;
        at += n;
        for (let consumed = scan(); consumed; consumed = scan()) {
          check(rows > 0);
          rows--;
          row.copyWithin(0, consumed, used);
          used -= consumed;
        }
      }
    },
    done: () => width > 0 && rows === 0 && used === 0,
  };
}

const required = new Set(
  `KHR_materials_anisotropy KHR_materials_clearcoat KHR_materials_diffuse_transmission KHR_materials_dispersion
KHR_materials_emissive_strength KHR_materials_ior KHR_materials_iridescence KHR_materials_pbrSpecularGlossiness
KHR_materials_sheen KHR_materials_specular KHR_materials_transmission KHR_materials_unlit KHR_materials_variants KHR_materials_volume
KHR_lights_punctual KHR_mesh_quantization KHR_texture_transform KHR_texture_basisu EXT_texture_webp KHR_draco_mesh_compression
EXT_meshopt_compression EXT_mesh_gpu_instancing VRM VRMC_vrm VRMC_materials_mtoon VRMC_springBone VRMC_node_constraint
VRMC_materials_hdr_emissiveMultiplier`.split(/\s+/),
);
const active = new Set([
  "script",
  "scripts",
  "KHR_xmp_json_ld_script",
  "KHR_interactivity",
  "EXT_scripts",
  "MSFT_audio_emitter",
  "KHR_audio",
]);
// Tokenize incrementally so padding and opaque extras never become a second
// copy of the file. Even discarded values go through the same JSON grammar,
// UTF-8 decoding, escape checks and duplicate-key checks.
type Frame = {
  state: "firstKey" | "key" | "colon" | "firstItem" | "value" | "comma" | "end";
  kind: "root" | "array" | "object";
  key: string;
  keys?: Set<string>;
  value: Entry;
  opaque: boolean;
  keep: boolean;
  section?: string;
};
async function* readIndex(
  n: number,
  blobs: Map<string, Inline>,
): AsyncGenerator<[number, number], Entry, Uint8Array> {
  const root: Frame = { state: "value", kind: "root", key: "doc", value: {}, opaque: false, keep: true };
  const stack = [root];
  let frame = root;
  const inlineBudget: InlineBudget = { probes: 0, headers: 0 };
  function keepValue() {
    if (!frame.keep) return false;
    if (frame.kind === "object") {
      if (frame.key === "extras" || (stack.length === 2 && frame.key === "extensionsUsed")) return false;
      if (frame.key === "name" && !(stack.length === 4 && (frame.section === "images" || frame.section === "textures")))
        return false;
      if (stack.length === 3 && frame.section === "asset" && (frame.key === "copyright" || frame.key === "generator"))
        return false;
    }
    return true;
  }
  function take(value: unknown) {
    check(frame.state === "value" || frame.state === "firstItem");
    if (keepValue()) {
      if (frame.kind === "array") frame.value.push(value);
      else frame.value[frame.key] = value;
    }
    frame.state = frame.kind === "root" ? "end" : "comma";
  }
  function punctuation(c: string) {
    if (c === "{" || c === "[") {
      check(stack.length < MAX_JSON_DEPTH);
      const object = c === "{";
      const child: Frame = {
        state: object ? "firstKey" : "firstItem",
        kind: object ? "object" : "array",
        key: "",
        keys: object ? new Set() : undefined,
        value: object ? Object.create(null) : [],
        opaque: frame.opaque || frame.key === "extras",
        keep: keepValue(),
        section:
          stack.length === 2 ? frame.key : stack.length === 3 && frame.kind === "array" ? frame.section : undefined,
      };
      take(child.value);
      stack.push(child);
      frame = child;
    } else if (c === "}" || c === "]") {
      check(c === "}" ? frame.kind === "object" : frame.kind === "array");
      check(frame.state === "comma" || frame.state === "firstKey" || frame.state === "firstItem");
      stack.pop();
      frame = stack[stack.length - 1];
    } else if (c === ":") {
      check(frame.state === "colon");
      frame.state = "value";
    } else {
      check(c === "," && frame.state === "comma");
      frame.state = frame.kind === "object" ? "key" : "value";
    }
  }
  let quoted = false,
    key = false,
    keep = false,
    token = "",
    carry = "";
  let inline: ReturnType<typeof inlineURI> | undefined;
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  const special = /["\\\x00-\x1f]/g;
  for (let i = 0; i < n; i += 65536) {
    const length = Math.min(65536, n - i),
      last = i + length === n;
    const text = carry + decoder.decode(yield [20 + i, length], { stream: !last });
    carry = "";
    let pos = 0;
    while (pos < text.length) {
      if (quoted) {
        // Keep at most an incomplete escape between chunks.
        special.lastIndex = pos;
        let stop = text.length,
          closed = false;
        for (let match; (match = special.exec(text));) {
          const c = match[0];
          if (c === '"') {
            stop = match.index;
            closed = true;
            break;
          }
          check(c === "\\");
          const end = match.index + (text[match.index + 1] === "u" ? 6 : 2);
          if (end > text.length) {
            stop = match.index;
            carry = text.slice(stop);
            break;
          }
          special.lastIndex = end;
        }
        const part = JSON.parse('"' + text.slice(pos, stop) + '"');
        if (inline) token = (await inline(part, closed)) ?? "";
        else if (keep) {
          if (key) token += part;
          else if (token.length < MAX_STRING_KEEP) token += part.slice(0, MAX_STRING_KEEP - token.length);
        }
        if (!closed) break;
        if (key) {
          const canonical = frame.opaque ? token : token.toLowerCase();
          check(!frame.keys!.has(canonical) && (frame.opaque || !active.has(token)));
          frame.keys!.add(canonical);
          frame.key = token;
          frame.state = "colon";
        } else take(token);
        token = "";
        quoted = false;
        inline = undefined;
        pos = stop + 1;
        continue;
      }
      const c = text[pos++];
      if (c === " " || c === "\n" || c === "\r" || c === "\t") continue;
      if (c === '"') {
        quoted = true;
        key = frame.state === "key" || frame.state === "firstKey";
        keep = key || keepValue();
        if (!key && keep && frame.key === "uri" && (frame.section === "images" || frame.section === "buffers"))
          inline = inlineURI(blobs, inlineBudget);
      } else if ("{}[]:,".includes(c)) punctuation(c);
      else {
        const start = pos - 1;
        while (pos < text.length && !/[\x20\t\r\n{}\[\]:,"]/.test(text[pos])) pos++;
        if (!last && pos === text.length) {
          carry = text.slice(start);
          break;
        }
        take(JSON.parse(text.slice(start, pos)));
      }
    }
  }
  check(!quoted && !carry && frame === root && root.state === "end");
  const data = root.value.doc;
  check(data.asset.version === "2.0" && (data.asset.minVersion ?? "2.0") === "2.0");
  for (const ext of list(data.extensionsRequired)) {
    check(typeof ext === "string");
    if (!required.has(ext)) throw { reason: "engine_extension_required", extension: ext };
  }
  return data;
}
type Entry = Record<string, any>;
function list(value: any): any[] {
  if (value === undefined) return [];
  check(Array.isArray(value));
  return value;
}
function ref(items: any, index: number) {
  check(integer(index) < list(items).length);
  return items[index];
}
function optional(items: any, index?: number) {
  if (index !== undefined) ref(items, index);
}
function hasWrongCaseKey(obj: Entry, exact: string) {
  const lower = exact.toLowerCase();
  for (const k of Object.keys(obj)) {
    if (k !== exact && k.toLowerCase() === lower) return true;
  }
  return false;
}
function rights(doc: Entry, terms: Terms[], vrm: boolean) {
  for (const key of ["VRM", "VRMC_vrm"]) {
    const ext = doc.extensions?.[key];
    if (ext === undefined) continue;
    check(ext && typeof ext === "object" && !Array.isArray(ext));
    check(!hasWrongCaseKey(ext, "specVersion") && !hasWrongCaseKey(ext, "meta"));
    const modern = key === "VRMC_vrm";
    const meta = ext.meta;
    check(meta && typeof meta === "object" && !Array.isArray(meta));
    if (modern) {
      check(!hasWrongCaseKey(meta, "allowRedistribution") && !hasWrongCaseKey(meta, "thumbnailImage"));
      check(
        ext.specVersion === "1.0" &&
          (meta.allowRedistribution === undefined || typeof meta.allowRedistribution === "boolean"),
      );
      optional(doc.images, meta.thumbnailImage);
    } else {
      check(!hasWrongCaseKey(meta, "licenseName") && !hasWrongCaseKey(meta, "texture"));
      check(
        typeof ext.specVersion === "string" &&
          /^0\..+/.test(ext.specVersion) &&
          (meta.licenseName === undefined || typeof meta.licenseName === "string"),
      );
      if (meta.texture !== -1) optional(doc.textures, meta.texture);
    }
    const fields: Record<string, string> = {};
    for (const field of modern
      ? [
          "authors",
          "licenseUrl",
          "avatarPermission",
          "commercialUsage",
          "modification",
          "allowRedistribution",
          "otherLicenseUrl",
        ]
      : [
          "author",
          "licenseName",
          "otherLicenseUrl",
          "allowedUserName",
          "commercialUssageName",
          "otherPermissionUrl",
        ]) {
      const v = meta[field];
      if (field === "authors" && Array.isArray(v)) fields[field] = v.filter((x) => typeof x === "string").join(", ");
      else if (["string", "boolean", "number"].includes(typeof v) && v !== "") fields[field] = String(v);
    }
    terms.push({ version: ext.specVersion, fields, missing: modern && meta.allowRedistribution === undefined });
    if ((modern && meta.allowRedistribution === false) || (!modern && meta.licenseName === "Redistribution_Prohibited"))
      throw { reason: "engine_rights_denied" };
  }
  check(!vrm || terms.length);
}

function references(d: Entry) {
  optional(d.scenes, d.scene);
  for (const scene of list(d.scenes)) for (const i of list(scene.nodes)) ref(d.nodes, i);
  for (const n of list(d.nodes)) {
    for (const i of list(n.children)) ref(d.nodes, i);
    optional(d.meshes, n.mesh);
    optional(d.cameras, n.camera);
    optional(d.skins, n.skin);
    for (const a of Object.values(n.extensions?.EXT_mesh_gpu_instancing?.attributes ?? {}))
      ref(d.accessors, a as number);
  }
  for (const s of list(d.skins)) {
    for (const i of list(s.joints)) ref(d.nodes, i);
    optional(d.nodes, s.skeleton);
    optional(d.accessors, s.inverseBindMatrices);
  }
  for (const a of list(d.animations)) {
    for (const s of list(a.samplers)) {
      ref(d.accessors, s.input);
      ref(d.accessors, s.output);
    }
    for (const c of list(a.channels)) {
      ref(a.samplers, c.sampler);
      optional(d.nodes, c.target.node);
    }
  }
  for (const mesh of list(d.meshes)) {
    check(list(mesh.primitives).length);
    for (const p of mesh.primitives) {
      check(Object.keys(p.attributes).length);
      optional(d.accessors, p.indices);
      optional(d.materials, p.material);
      for (const attr of [p.attributes, ...list(p.targets)])
        for (const i of Object.values(attr)) ref(d.accessors, i as number);
      const variants = p.extensions?.KHR_materials_variants;
      if (variants !== undefined) {
        check(list(variants.mappings).length);
        for (const mapping of variants.mappings) {
          ref(d.materials, mapping.material);
          check(list(mapping.variants).length);
          for (const index of mapping.variants) ref(d.extensions?.KHR_materials_variants?.variants, index);
        }
      }
      const dr = p.extensions?.KHR_draco_mesh_compression;
      if (dr) {
        check(
          !ref(d.bufferViews, dr.bufferView).extensions?.EXT_meshopt_compression && Object.keys(dr.attributes).length,
        );
        for (const [k, i] of Object.entries(dr.attributes)) {
          check(Object.hasOwn(p.attributes, k));
          integer(i as number);
        }
      }
    }
  }
  const work: Entry[] = [];
  for (const m of list(d.materials)) {
    if (m && typeof m === "object" && !Array.isArray(m)) work.push(m);
  }
  while (work.length) {
    const m = work.pop()!;
    for (const [key, v] of Object.entries(m)) {
      if (key === "extensions") {
        if (v && typeof v === "object" && !Array.isArray(v)) {
          for (const [name, body] of Object.entries(v)) {
            if (required.has(name) && body && typeof body === "object" && !Array.isArray(body)) work.push(body as Entry);
          }
        }
      } else if (key.endsWith("Texture")) {
        check(v && typeof v === "object" && !Array.isArray(v));
        ref(d.textures, (v as Entry).index);
      } else if (key !== "extras" && v && typeof v === "object" && !Array.isArray(v)) {
        work.push(v as Entry);
      }
    }
  }
  for (const t of list(d.textures)) {
    optional(d.samplers, t.sampler);
    optional(d.images, t.source);
    for (const [ext, type] of [
      ["KHR_texture_basisu", "image/ktx2"],
      ["EXT_texture_webp", "image/webp"],
    ]) {
      if (!t.extensions?.[ext]) continue;
      const img = ref(d.images, t.extensions[ext].source);
      check(img.mimeType ? img.mimeType === type : img.uri?.startsWith("data:" + type + ";base64,"));
    }
  }
}
// A buffer URI may precede both its views and the images referring to it.
// Probe only supported signatures, keeping the decoded dimensions and the
// bounds each header needs. Match those against the actual views later.
type Header = { mime: string; extent: Extent; cost: number; issue?: Issue };
type Inline = { mime: string; size: number; headers: Map<number, Header> };
type InlineBudget = { probes: number; headers: number };

function inlineHeaders(mime: string, budget: InlineBudget) {
  const headers = new Map<number, Header>();
  const probes = new Map<number, { header: Header; scan: Scan<number>; step: ReturnType<Scan<number>["next"]> }>();
  let offset = 0,
    carry = "";
  function advance(
    start: number,
    probe: { header: Header; scan: Scan<number>; step: ReturnType<Scan<number>["next"]> },
    raw: string,
    base: number,
  ): number {
    const { header, scan } = probe;
    try {
      while (!probe.step.done) {
        const [pos, n]: [number, number] = probe.step.value;
        const index = pos - base;
        check(index >= 0);
        if (index + n > raw.length) {
          return Math.max(0, raw.length - index);
        }
        header.extent.min = Math.max(header.extent.min, pos + n - start);
        const bytes = new Uint8Array(n);
        for (let j = 0; j < n; j++) bytes[j] = raw.charCodeAt(index + j);
        probe.step = scan.next(bytes);
      }
      header.cost = probe.step.value;
      if (budget.headers < MAX_INLINE_HEADERS) {
        headers.set(start, header);
        budget.headers++;
      }
    } catch (e) {
      if ((e as Issue)?.reason === "engine_texture_limit" && budget.headers < MAX_INLINE_HEADERS) {
        header.issue = e as Issue;
        headers.set(start, header);
        budget.headers++;
      }
    }
    probes.delete(start);
    return 0;
  }
  function begin(start: number, kind: string, raw: string, base: number, direct: boolean): { ok: boolean; need: number } {
    if (probes.has(start) || headers.has(start)) return { ok: true, need: 0 };
    if (!direct && (probes.size >= MAX_INLINE_ACTIVE_PROBES || budget.probes >= MAX_INLINE_TOTAL_PROBES)) {
      return { ok: false, need: 0 };
    }
    if (budget.headers >= MAX_INLINE_HEADERS) return { ok: false, need: 0 };
    if (!direct) budget.probes++;
    const extent: Extent = { min: 0 };
    const scan = image(kind, start, extent);
    const probe = { header: { mime: kind, extent, cost: 0 }, scan, step: scan.next() };
    probes.set(start, probe);
    return { ok: true, need: advance(start, probe, raw, base) };
  }
  function add(piece: string) {
    const raw = carry + piece;
    const base = offset - carry.length;
    let keep = Math.min(11, raw.length);
    for (const [start, probe] of [...probes]) {
      keep = Math.max(keep, advance(start, probe, raw, base));
    }
    if (mime.startsWith("image/")) {
      if (!offset) keep = Math.max(keep, begin(0, mime, raw, base, true).need);
    } else if (
      probes.size < MAX_INLINE_ACTIVE_PROBES &&
      budget.probes < MAX_INLINE_TOTAL_PROBES &&
      budget.headers < MAX_INLINE_HEADERS
    ) {
      // Retain enough overlap for any signature that straddles a block.
      for (const m of raw.matchAll(/(?=(\xff\xd8\xff|\x89PNG\r\n\x1a\n|RIFF....WEBP|\xabKTX 20\xbb\r\n\x1a\n))/gs)) {
        const start = base + m.index;
        if (start + m[1].length <= offset) continue;
        const tag = m[1][0];
        const kind =
          tag === "\xff" ? "image/jpeg" : tag === "R" ? "image/webp" : tag === "\x89" ? "image/png" : "image/ktx2";
        const res = begin(start, kind, raw, base, false);
        keep = Math.max(keep, res.need);
        if (!res.ok) break;
      }
    }
    offset += piece.length;
    carry = raw.slice(-keep);
  }
  return { add, finish: (): Inline => ({ mime, size: offset, headers }) };
}
function inlineCost(blob: Inline, mime: string, start: number, size: number) {
  const header = blob.headers.get(start);
  check(
    header &&
      header.mime === mime &&
      header.extent.min <= size &&
      (header.extent.exact === undefined || header.extent.exact === size),
  );
  if (header.issue) throw header.issue;
  return header.cost;
}

// Fingerprint fixed-size chunks of the entire URI, including the last partial
// block. Duplicates count once, regardless of JSON or transport boundaries.
function inlineURI(blobs: Map<string, Inline>, budget: InlineBudget) {
  let tail = "",
    signature = "",
    ended = false;
  let reader: ReturnType<typeof inlineHeaders> | undefined;
  const block = 65536;
  const encoder = new TextEncoder();
  async function consume(piece: string) {
    check(!ended && piece.length % 4 === 0 && /^[a-zA-Z0-9+/]+={0,2}$/.test(piece));
    ended = piece.endsWith("=");
    const decoded = atob(piece);
    reader!.add(decoded);
    const hash = await crypto.subtle.digest("SHA-256", encoder.encode(piece));
    signature += String.fromCharCode(...new Uint8Array(hash));
  }
  return async (part: string, last: boolean) => {
    tail += part;
    if (!reader) {
      if (!last && tail.length < 48) return;
      const match = /^data:(application\/(?:octet-stream|gltf-buffer)|image\/(?:png|jpeg|webp|ktx2));base64,/.exec(
        tail,
      );
      check(match);
      reader = inlineHeaders(match[1], budget);
      signature = match[0];
      tail = tail.slice(match[0].length);
    }
    while (tail.length >= block) {
      await consume(tail.slice(0, block));
      tail = tail.slice(block);
    }
    if (last) {
      if (tail) await consume(tail);
      const value = reader.finish();
      check(value.size);
      if (!blobs.has(signature)) blobs.set(signature, value);
      return signature;
    }
  };
}
function uri(key: string, blobs: Map<string, Inline>) {
  const value = blobs.get(key);
  check(value);
  return value;
}
function layout(d: Entry, bin: number, blobs: Map<string, Inline>) {
  let geometry = 0;
  const outputs = new Set(
    list(d.bufferViews)
      .filter((v) => v.extensions?.EXT_meshopt_compression)
      .map((v) => v.buffer),
  );
  const buffers = list(d.buffers).map((b, i) => {
    integer(b.byteLength, 1);
    if (b.uri !== undefined) {
      const blob = uri(b.uri, blobs);
      const { mime, size } = blob;
      check(
        (mime === "application/octet-stream" || mime === "application/gltf-buffer") &&
          size === b.byteLength &&
          (i || !bin),
      );
      return { blob, size };
    }
    if (!i) {
      check(bin >= b.byteLength && bin - b.byteLength <= 3);
      return { size: b.byteLength };
    }
    check(outputs.has(i) || b.extensions?.EXT_meshopt_compression?.fallback === true);
    return { size: b.byteLength, virtual: true };
  });
  check(!bin || buffers.length);
  const views = list(d.bufferViews);
  const seen = new Set<string>();
  for (const v of views) {
    const buffer = ref(buffers, v.buffer);
    fits(v.byteOffset ?? 0, v.byteLength, buffer.size);
    if (v.byteStride !== undefined) check(integer(v.byteStride, 4) <= 252 && v.byteStride % 4 === 0);
    const m = v.extensions?.EXT_meshopt_compression;
    if (!m) {
      check(!buffer.virtual);
      continue;
    }
    const source = ref(buffers, m.buffer);
    check((!v.byteStride || v.byteStride === m.byteStride) && (m.mode !== "TRIANGLES" || m.count % 3 === 0));
    check(!source.virtual && integer(m.count, 1) * integer(m.byteStride, 1) === v.byteLength);
    fits(m.byteOffset ?? 0, m.byteLength, source.size);
    check(
      ["ATTRIBUTES", "TRIANGLES", "INDICES"].includes(m.mode) &&
        (m.mode === "ATTRIBUTES" ? m.byteStride <= 256 && !(m.byteStride % 4) : [2, 4].includes(m.byteStride)),
    );
    check(["NONE", "OCTAHEDRAL", "QUATERNION", "EXPONENTIAL"].includes(m.filter ?? "NONE"));
    const key = [v.buffer, v.byteOffset ?? 0, v.byteLength, m.buffer, m.byteOffset ?? 0, m.byteLength].join("/");
    if (!seen.has(key)) {
      geometry += v.byteLength;
      seen.add(key);
    }
  }
  for (const a of list(d.accessors)) {
    const widths: Record<number, number> = { 5120: 1, 5121: 1, 5122: 2, 5123: 2, 5125: 4, 5126: 4 };
    const components: Record<string, number> = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT2: 4, MAT3: 9, MAT4: 16 };
    const unit = integer(widths[integer(a.componentType)], 1);
    const width = unit * integer(components[a.type], 1);
    const count = integer(a.count, 1);
    const v = a.bufferView === undefined ? null : ref(views, a.bufferView);
    const offset = integer(a.byteOffset ?? 0);
    const padded = a.type === "MAT2" && unit === 1 ? 8 : a.type === "MAT3" && unit < 4 ? 12 * unit : width;
    const stride = v?.byteStride ?? padded;
    if (v) {
      check(stride >= padded && offset % unit === 0 && ((v.byteOffset ?? 0) + offset) % unit === 0);
      fits(offset, (count - 1) * stride + width, v.byteLength);
    } else check(!offset);
    if (!v?.extensions?.EXT_meshopt_compression) {
      const key = v ? [v.buffer, (v.byteOffset ?? 0) + offset, count, width, stride].join(":") : "";
      if (!key || !seen.has(key)) geometry += count * width;
      seen.add(key);
    }
    if (a.sparse) {
      const { indices, values, count: n } = a.sparse;
      check(integer(n, 1) <= count && [5121, 5123, 5125].includes(indices.componentType));
      fits(indices.byteOffset ?? 0, n * widths[indices.componentType], ref(views, indices.bufferView).byteLength);
      fits(values.byteOffset ?? 0, n * width, ref(views, values.bufferView).byteLength);
      geometry += n * width;
    }
    limit(geometry, GEOMETRY);
  }
  limit(geometry, GEOMETRY);
  return buffers;
}

async function* model(
  size: number,
  vrm: boolean,
  terms: Terms[],
): AsyncGenerator<[number, number], void, Uint8Array> {
  const h = yield [0, 20];
  const n = u32(h, 12);
  check(
    u32(h, 0) === 0x46546c67 && u32(h, 4) === 2 && u32(h, 8) === size && n % 4 === 0 && u32(h, 16) === 0x4e4f534a,
  );
  fits(20, n, size);
  const blobs = new Map<string, Inline>();
  const doc = yield* readIndex(n, blobs);
  rights(doc, terms, vrm);
  references(doc);
  let cursor = 20 + n,
    bin = 0;
  if (cursor < size) {
    const chunk = yield [cursor, 8];
    if (u32(chunk, 4) === 0x004e4942) {
      bin = u32(chunk, 0);
      check(bin % 4 === 0);
      fits(cursor + 8, bin, size);
    } else {
      check(u32(chunk, 4) !== 0x4e4f534a && !(u32(chunk, 0) % 4));
      cursor += 8 + u32(chunk, 0);
    }
  }
  const buffers = layout(doc, bin, blobs);
  const ranges = new Map<string, { start: number; size: number; mime: string; index: number }>();
  const images = list(doc.images);
  // Byte order can differ from the author’s image order. Retain the original
  // image position only for a dimension failure, never a cumulative limit.
  function identify(error: unknown, index: number): never {
    const issue = error as Issue;
    if (issue?.reason !== "engine_texture_limit" || issue.limit !== TEXTURE_SIDE) throw error;
    const label = (v: unknown) => (typeof v === "string" ? v.trim() : "");
    const name =
      label(images[index].name) ||
      list(doc.textures).find(
        (t) =>
          label(t.name) &&
          (t.source === index ||
            t.extensions?.KHR_texture_basisu?.source === index ||
            t.extensions?.EXT_texture_webp?.source === index),
      )?.name;
    throw { ...issue, textureIndex: index, textureName: label(name) || undefined };
  }
  function embedded(blob: Inline, mime: string, start: number, length: number, index: number) {
    try {
      return inlineCost(blob, mime, start, length);
    } catch (e) {
      identify(e, index);
    }
  }
  let total = 0;
  const inline = new Map<string, string>();
  for (const [index, img] of images.entries()) {
    if (img.uri !== undefined) {
      check(img.bufferView === undefined);
      if (inline.has(img.uri)) {
        check(!img.mimeType || inline.get(img.uri) === img.mimeType);
        continue;
      }
      const blob = uri(img.uri, blobs);
      const { mime, size: length } = blob;
      check(!img.mimeType || img.mimeType === mime);
      inline.set(img.uri, mime);
      total += embedded(blob, mime, 0, length, index);
    } else {
      const v = ref(doc.bufferViews, img.bufferView);
      check(!v.extensions?.EXT_meshopt_compression && !v.byteStride);
      const start = v.byteOffset ?? 0,
        key = [v.buffer, start, v.byteLength].join(":");
      if (ranges.has(key)) {
        check(ranges.get(key)!.mime === img.mimeType);
        continue;
      }
      ranges.set(key, { start, size: v.byteLength, mime: img.mimeType, index });
      const blob = buffers[v.buffer].blob;
      if (blob) {
        total += embedded(blob, img.mimeType, start, v.byteLength, index);
        ranges.get(key)!.start = -1;
      }
    }
    limit(total, TEXTURES);
  }
  const binRanges = [...ranges.values()]
    .filter((r) => r.start >= 0)
    .sort((a, b) => a.start - b.start || a.index - b.index);
  if (binRanges.length) {
    const binBase = cursor + 8;
    type Active = {
      r: (typeof binRanges)[number];
      scan: Scan<number>;
      want: [number, number];
    };
    const active: Active[] = [];
    let nextRange = 0;
    let winStart = 0;
    let win: Uint8Array = new Uint8Array(0);
    while (nextRange < binRanges.length || active.length) {
      let frontier = active.length
        ? Math.min(...active.map((a) => a.want[0]))
        : binBase + binRanges[nextRange].start;
      if (win.length) frontier = Math.max(frontier, winStart + win.length);
      while (nextRange < binRanges.length && binBase + binRanges[nextRange].start <= frontier) {
        const r = binRanges[nextRange++];
        try {
          const scan = image(r.mime, binBase + r.start, r.size);
          const step = scan.next();
          if (step.done) {
            total += step.value;
            limit(total, TEXTURES);
          } else {
            active.push({ r, scan, want: step.value });
          }
        } catch (e) {
          identify(e, r.index);
        }
      }
      if (!active.length) continue;
      active.sort((a, b) => a.want[0] - b.want[0] || a.r.index - b.r.index);
      const current = active[0];
      const [wantPos, wantLen] = current.want;
      const wantEnd = wantPos + wantLen;
      if (wantPos > winStart + win.length) {
        winStart = wantPos;
        win = yield [wantPos, wantLen];
      } else {
        if (wantPos > winStart) {
          win = win.subarray(wantPos - winStart);
          winStart = wantPos;
        }
        const haveEnd = winStart + win.length;
        if (wantEnd > haveEnd) {
          const more = yield [haveEnd, wantEnd - haveEnd];
          const combined = new Uint8Array(win.length + more.length);
          combined.set(win, 0);
          combined.set(more, win.length);
          win = combined;
        }
      }
      const slice = win.subarray(wantPos - winStart, wantEnd - winStart);
      try {
        const nextStep = current.scan.next(slice);
        if (nextStep.done) {
          active.shift();
          total += nextStep.value;
          limit(total, TEXTURES);
        } else {
          current.want = nextStep.value;
        }
      } catch (e) {
        identify(e, current.r.index);
      }
    }
  }
  if (bin) cursor += 8 + bin;
  while (cursor < size) {
    const extra = yield [cursor, 8];
    check(![0x4e4f534a, 0x004e4942].includes(u32(extra, 4)) && u32(extra, 0) % 4 === 0);
    cursor += 8 + u32(extra, 0);
  }
  check(cursor === size);
}

// Drive ordered reads across arbitrary stream boundaries. Never keep a BIN
// chunk. The JSON scanner carries partial tokens between successive reads.
export function inspectEngine(kind: Engine, size: number) {
  const terms: Terms[] = [];
  const hdr = kind === "hdr" ? radiance() : null;
  const scan = kind === "ktx2" ? ktx(0, size) : model(size, kind === "vrm", terms);
  let step: Awaited<ReturnType<typeof scan.next>> | undefined,
    pos = 0,
    used = 0,
    pending: Uint8Array | undefined,
    issue: Issue | undefined;
  return {
    async consume(bytes: Uint8Array) {
      if (issue) return false;
      try {
        const end = pos + bytes.length;
        check(end <= size && size <= 100 * 1024 * 1024);
        if (hdr) hdr.consume(bytes);
        else {
          step ??= await scan.next();
          while (!step.done) {
            const [start, n]: [number, number] = step.value;
            fits(start, n, size);
            check(start + used >= pos);
            if (start >= end) break;
            pending ??= new Uint8Array(n);
            const fragment = bytes.subarray(start + used - pos, start + n - pos);
            pending.set(fragment, used);
            used += fragment.length;
            if (used < n) break;
            step = await scan.next(pending);
            pending = undefined;
            used = 0;
          }
        }
        pos = end;
        return true;
      } catch (e) {
        issue = (e as Issue)?.reason ? (e as Issue) : invalid;
        return false;
      }
    },
    finish() {
      return { terms, issue: issue ?? (pos === size && (hdr ? hdr.done() : step?.done) ? undefined : invalid) };
    },
  };
}
