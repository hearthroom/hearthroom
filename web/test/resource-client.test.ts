import { afterEach, describe, expect, it, vi } from "vitest";
import { resourceClient } from "../src/lib/resource-client";
import { i18n } from "../src/lib/i18n";
const response = (data: unknown) =>
  new Response(JSON.stringify({ code: 0, data }), { status: 200 });
afterEach(() => vi.unstubAllGlobals());
describe("renewable resource authorization", () => {
  it.each(["uploadIntent", "uploadComplete", "folder/addItems", "upload"])(
    "renews a rejected token at %s without repeating stored bytes",
    async (rejectedPath) => {
      let token = "expired";
      const credentials = vi.fn(async (rejected?: string) => {
        if (rejected) token = "renewed";
        return token;
      });
      const fetcher = vi.fn(async (url: string, init: RequestInit) => {
        if (url.endsWith("uploadIntent") && rejectedPath === "upload")
          return new Response("{}", { status: 404 });
        if (url.endsWith(rejectedPath) && new Headers(init.headers).get("Authorization") === "Bearer expired")
          return new Response("{}", { status: 401 });
        if (url.endsWith("uploadIntent"))
          return response({ uploadId: "u", uploadUrl: "https://storage.test/u" });
        return response({ imageId: "i", imageUrl: "https://assets.test/1014/a.png" });
      });
      const send = vi.fn(function (this: any) { this.onload(); });
      vi.stubGlobal("fetch", fetcher);
      vi.stubGlobal("XMLHttpRequest", class {
        status = 200; upload = {}; open() {} setRequestHeader() {} onload = () => {}; send = send;
      });
      const c = resourceClient("arkolink", credentials);
      const file = new File(["x"], "a.png", { type: "image/png" });
      await expect(c.upload(file, ["folder"], () => {}, "1014")).resolves.toBe("https://assets.test/1014/a.png");
      expect(credentials).toHaveBeenCalledWith("expired");
      expect(send).toHaveBeenCalledTimes(rejectedPath === "upload" ? 0 : 1);
      const retried = fetcher.mock.calls.filter(([url]) => url.endsWith(rejectedPath));
      expect(retried).toHaveLength(2);
      expect(new Headers(retried[1][1].headers).get("Authorization")).toBe("Bearer renewed");
      if (rejectedPath === "uploadComplete") {
        expect(retried[1][1].body).toBe(retried[0][1].body);
        expect(JSON.parse(retried[1][1].body as string)).toMatchObject({ uploadId: "u", relativePath: "1014/a.png", folderIds: ["folder"] });
      }
    },
  );
  it("gets current credentials for each request in a long-lived client", async () => {
    let token = "first";
    const fetcher = vi.fn(async () => response({ folders: [] }));
    vi.stubGlobal("fetch", fetcher);
    const c = resourceClient("arkolink", async () => token);
    await c.folders();
    token = "second";
    await c.folders();
    expect(fetcher.mock.calls.map(([, init]) => new Headers(init.headers).get("Authorization"))).toEqual(["Bearer first", "Bearer second"]);
  });
  it("bounds renewal and leaves completion resumable when authentication is unavailable", async () => {
    let token: string | null = "expired";
    const fetcher = vi.fn(async (url: string) => url.endsWith("uploadIntent")
      ? response({ uploadId: "u", uploadUrl: "https://storage.test/u" })
      : token === "renewed" ? response({ imageId: "i", imageUrl: "https://assets.test/a.png" }) : new Response("{}", { status: 401 }));
    const send = vi.fn(function (this: any) { this.onload(); });
    vi.stubGlobal("fetch", fetcher);
    vi.stubGlobal("XMLHttpRequest", class {
      status = 200; upload = {}; open() {} setRequestHeader() {} onload = () => {}; send = send;
    });
    const credentials = vi.fn(async (rejected?: string) => { if (rejected) token = null; return token; });
    const c = resourceClient("arkolink", credentials), file = new File(["x"], "a.png", { type: "image/png" });
    await expect(c.upload(file, [], () => {})).rejects.toMatchObject({ status: 401 });
    expect(fetcher).toHaveBeenCalledTimes(2);
    token = "renewed";
    await expect(c.upload(file, [], () => {})).resolves.toBe("https://assets.test/a.png");
    expect(send).toHaveBeenCalledTimes(1);
    expect(fetcher.mock.calls.filter(([url]) => url.endsWith("uploadIntent"))).toHaveLength(1);
  });
  it("does not loop when replacement credentials are also rejected", async () => {
    const fetcher = vi.fn(async () => new Response("{}", { status: 401 }));
    vi.stubGlobal("fetch", fetcher);
    await expect(resourceClient("arkolink", async (rejected) => rejected ? "renewed" : "expired").folders()).rejects.toMatchObject({ status: 401 });
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
  it("does not send requests after sign-out", async () => {
    const fetcher = vi.fn();
    vi.stubGlobal("fetch", fetcher);
    await expect(resourceClient("arkolink", async () => null).folders()).rejects.toMatchObject({ status: 401 });
    expect(fetcher).not.toHaveBeenCalled();
  });
  it.each([401, 403, 503])("does not replay %s when no replacement token is available", async (status) => {
    const fetcher = vi.fn(async () => new Response("{}", { status }));
    const credentials = vi.fn(async () => "unchanged");
    vi.stubGlobal("fetch", fetcher);
    await expect(resourceClient("arkolink", credentials).folders()).rejects.toMatchObject({ status });
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(credentials).toHaveBeenCalledTimes(status === 401 ? 2 : 1);
  });
});
describe("provider-bound resources", () => {
  it("normalizes Harbor folder IDs and preserves authored directory paths in completion", async () => {
    const fetcher = vi.fn(async (url: string) => {
      if (url.endsWith("folder/list")) return response({ folders: [{id:"folder-1",name:"立繪",itemCount:3}] });
      if (url.endsWith("uploadIntent")) return response({uploadId:"u",uploadUrl:"https://storage.test/u"});
      return response({imageId:"i",imageUrl:"https://assets.test/u/author/立繪/表情/happy.png"});
    });
    vi.stubGlobal("fetch",fetcher);
    vi.stubGlobal("XMLHttpRequest",class {status=200;upload={};open(){};setRequestHeader(){};onload=()=>{};send(){this.onload();}});
    const c=resourceClient("arkolink","token");
    expect(await c.folders()).toEqual([{folderId:"folder-1",name:"立繪",imageCount:3}]);
    const file=new File(["x"],"happy.png",{type:"image/png"});
    Object.defineProperty(file,"webkitRelativePath",{value:"表情/happy.png"});
    await c.upload(file,["folder-1"],()=>{});
    const complete=fetcher.mock.calls.find(([url])=>url.endsWith("uploadComplete"));
    expect(JSON.parse(complete![1].body)).toMatchObject({relativePath:"表情/happy.png",fileName:"happy.png",folderIds:["folder-1"]});
  });
  it("pins reads and mutations to the requested provider, preserving string IDs", async () => {
    const fetcher = vi.fn(async () =>
      response({
        imageList: [{ id: "asset-uuid", imageUrl: "https://cdn.test/a.png" }],
        total: 1,
      }),
    );
    vi.stubGlobal("fetch", fetcher);
    const c = resourceClient("arkolink", "harbor-token");
    const p = await c.list({
      scope: "all",
      kind: "all",
      page: 2,
      pageSize: 48,
    });
    expect(p.items[0].id).toBe("asset-uuid");
    expect(p.usedBytes).toBeNull();
    expect(String(fetcher.mock.calls[0][0])).toContain(
      "https://api.arkolink.com/open/v1/image/list?",
    );
    await c.remove(["asset-uuid"], { dryRun: true });
    expect(JSON.parse(fetcher.mock.calls[1][1].body)).toEqual({
      imageIds: ["asset-uuid"],
      dryRun: true,
    });
  });
  it("keeps server-reported zero quota", async () => {
    const fetcher = vi.fn(async () =>
      response({
        imageList: [],
        total: 0,
        usedBytes: 0,
        byteQuota: 0,
        libraryPrefix: "",
      }),
    );
    vi.stubGlobal("fetch", fetcher);
    const c = resourceClient("arkolink", "luna-token");
    expect(
      (await c.list({ scope: "all", kind: "all", page: 1, pageSize: 24 }))
        .byteQuota,
    ).toBe(0);
  });
});

it("retries completion without uploading the file a second time", async () => {
  let completions = 0;
  const fetcher = vi.fn(async (url: string) => {
    if (url.endsWith("uploadIntent"))
      return response({ uploadId: "u1", uploadUrl: "https://storage.test/u1" });
    if (url.endsWith("uploadComplete") && completions++ === 0)
      return new Response(
        JSON.stringify({ error: "temporarily_unavailable" }),
        { status: 503 },
      );
    return response({ imageId: "i1", imageUrl: "https://cdn.test/i1" });
  });
  const send = vi.fn(function (this: any) {
    this.onload();
  });
  vi.stubGlobal("fetch", fetcher);
  vi.stubGlobal(
    "XMLHttpRequest",
    class {
      status = 200;
      upload = {};
      open() {}
      setRequestHeader() {}
      send = send;
      onload = () => {};
    },
  );
  const c = resourceClient("arkolink", "token"),
    f = new File(["x"], "a.png", { type: "image/png" });
  await expect(c.upload(f, [], () => {})).rejects.toThrow();
  await expect(c.upload(f, [], () => {})).resolves.toBe("https://cdn.test/i1");
  expect(
    fetcher.mock.calls.filter(([url]) => url.endsWith("uploadIntent")),
  ).toHaveLength(1);
  expect(send).toHaveBeenCalledTimes(1);
});

it("uses the same issuer for legacy multipart fallback", async () => {
  const fetcher = vi.fn(async (url: string) =>
    url.endsWith("uploadIntent")
      ? new Response("{}", { status: 404 })
      : response({ imageUrl: "https://cdn.test/legacy" }),
  );
  vi.stubGlobal("fetch", fetcher);
  await expect(
    resourceClient("arkolink", "token").upload(
      new File(["x"], "a.png"),
      [],
      () => {},
    ),
  ).resolves.toBe("https://cdn.test/legacy");
  expect(
    fetcher.mock.calls.every(([url]) =>
      url.startsWith("https://api.arkolink.com/"),
    ),
  ).toBe(true);
});

it.each([
  ["uploadComplete", "mp3_content_mismatch", "res.error.mp3Content", "夜巡ED.MP3"],
  ["upload", "mp3_content_mismatch", "res.error.mp3Content", "夜巡ED.MP3"],
  ["uploadComplete", "unity_data_disabled", "res.error.unityDisabled", "build.data"],
  ["uploadComplete", "unity_data_invalid", "res.error.unityInvalid", "build.data"],
  ["upload", "unity_data_invalid", "res.error.unityInvalid", "build.data"],
])("gives guidance for %s %s", async (failedPath, reason, key, name) => {
  let completed = false;
  const fetcher = vi.fn(async (url: string) => {
    if (url.endsWith("uploadIntent")) {
      return failedPath === "upload"
        ? new Response("{}", { status: 404 })
        : response({ uploadId: "u", uploadUrl: "https://storage.test/u" });
    }
    expect(url.endsWith("/" + failedPath)).toBe(true);
    if (completed) return new Response(JSON.stringify({ error: "upload_missing" }), { status: 404 });
    completed = true;
    return new Response(JSON.stringify({ error: "invalid_param", detail: { reason } }), { status: 400 });
  });
  vi.stubGlobal("fetch", fetcher);
  vi.stubGlobal("XMLHttpRequest", class {
    status = 204;
    upload = {};
    open() {}
    setRequestHeader() {}
    onload = () => {};
    send() { this.onload(); }
  });
  const client = resourceClient("arkolink", "token");
  const file = new File(["m4a"], name, { type: "audio/mp4" });
  const message = i18n.global.t(key);
  await expect(client.upload(file, [], () => {})).rejects.toMatchObject({ message });
  if (failedPath === "uploadComplete") {
    await expect(client.upload(file, [], () => {})).rejects.toMatchObject({ message });
    expect(fetcher.mock.calls.filter(([url]) => url.endsWith("/uploadComplete"))).toHaveLength(1);
  }
});

describe("direct upload timing", () => {
  // 模擬瀏覽器的 XHR：尊重 timeout 屬性，並依腳本在指定時間點回報進度或完成。
  function scriptedXhr(steps: { at: number; loaded?: number; done?: boolean }[]) {
    const aborted = vi.fn();
    class Xhr {
      status = 0;
      timeout = 0;
      upload: { onprogress?: (e: any) => void } = {};
      onload = () => {};
      onerror = () => {};
      ontimeout = () => {};
      onabort = () => {};
      open() {}
      setRequestHeader() {}
      abort() { aborted(); this.onabort(); }
      send() {
        const timers = steps.map((s) =>
          setTimeout(() => {
            if (s.done) { this.status = 200; this.onload(); }
            else this.upload.onprogress?.({ lengthComputable: true, loaded: s.loaded, total: 100 });
          }, s.at),
        );
        if (this.timeout > 0)
          setTimeout(() => { timers.forEach(clearTimeout); this.ontimeout(); }, this.timeout);
      }
    }
    return { Xhr, aborted };
  }
  const fetcher = () => vi.fn(async (url: string) =>
    url.endsWith("uploadIntent")
      ? response({ uploadId: "u", uploadUrl: "https://storage.test/u" })
      : response({ imageId: "i", imageUrl: "https://cdn.test/i" }),
  );
  afterEach(() => vi.useRealTimers());

  it("lets a slow upload finish as long as bytes keep moving", async () => {
    vi.useFakeTimers();
    const steps = Array.from({ length: 10 }, (_, i) => ({ at: (i + 1) * 30_000, loaded: (i + 1) * 10 }));
    const { Xhr } = scriptedXhr([...steps, { at: 330_000, done: true }]);
    vi.stubGlobal("fetch", fetcher());
    vi.stubGlobal("XMLHttpRequest", Xhr);
    const done = resourceClient("arkolink", "token").upload(new File(["x"], "big.mp4", { type: "video/mp4" }), [], () => {});
    await vi.advanceTimersByTimeAsync(340_000);
    await expect(done).resolves.toBe("https://cdn.test/i");
  });

  it("gives up when no bytes move for a minute", async () => {
    vi.useFakeTimers();
    const { Xhr, aborted } = scriptedXhr([{ at: 10_000, loaded: 5 }, { at: 600_000, done: true }]);
    vi.stubGlobal("fetch", fetcher());
    vi.stubGlobal("XMLHttpRequest", Xhr);
    const done = resourceClient("arkolink", "token").upload(new File(["x"], "big.mp4", { type: "video/mp4" }), [], () => {});
    const settled = expect(done).rejects.toMatchObject({ status: 408 });
    await vi.advanceTimersByTimeAsync(75_000);
    await settled;
    expect(aborted).toHaveBeenCalled();
  });
});

describe("code, data and SVG uploads", () => {
  const xhr = () =>
    vi.stubGlobal("XMLHttpRequest", class { status = 200; upload = {}; open() {} setRequestHeader() {} onload = () => {}; send() { this.onload(); } });
  it.each([
    ["card.js", "application/x-javascript", "text/javascript"],
    ["module.mjs", "", "text/javascript"],
    ["engine.wasm", "", "application/wasm"],
    ["save.json", "application/json", "application/json"],
    ["icon.svg", "", "image/svg+xml"],
    ["clip.m4v", "video/x-m4v", "video/mp4"],
  ])("declares %s (%s) as %s, the type the library accepts", async (name, type, want) => {
    const fetcher = vi.fn(async (url: string) =>
      url.endsWith("uploadIntent")
        ? response({ uploadId: "u", uploadUrl: "https://storage.test/u" })
        : response({ imageId: "i", imageUrl: "https://cdn.test/i" }),
    );
    vi.stubGlobal("fetch", fetcher);
    xhr();
    await resourceClient("arkolink", "token").upload(new File(["x"], name, { type }), [], () => {});
    const intent = fetcher.mock.calls.find(([url]) => url.endsWith("uploadIntent"));
    expect(JSON.parse(intent![1].body).contentType).toBe(want);
  });

  it("offers the code and data tabs when the library does not report its kinds", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => response({ imageList: [], total: 0 })));
    const p = await resourceClient("arkolink", "token").list({ scope: "all", kind: "all", page: 1, pageSize: 24 });
    expect(p.capabilities.kinds).toEqual(["image", "video", "audio", "font", "code", "data"]);
  });

  it("tells the author to export MP4 when the library refuses a QuickTime video", async () => {
    vi.stubGlobal("fetch", vi.fn(async () =>
      new Response(JSON.stringify({ error: "invalid_param", detail: { reason: "quicktime", use: "video/mp4" } }), { status: 400 }),
    ));
    const err = await resourceClient("arkolink", "token")
      .upload(new File(["x"], "clip.mp4", { type: "video/mp4" }), [], () => {})
      .catch((e) => e);
    expect(err.message).toBe(i18n.global.t("res.error.mov"));
    expect(err.message).toContain("MP4");
  });
});

it("keeps per-format write switches separate from recognized types", async () => {
  const engineAssetWrites = { glb: false, ktx2: true };
  vi.stubGlobal("fetch", async () => response({ capabilities: { engineAssetWrites } }));
  const list = await resourceClient("arkolink", "fixture").list({ scope: "all", kind: "all", page: 1, pageSize: 1 });
  expect(list.capabilities.engineAssetWrites).toEqual(engineAssetWrites);
});

it("keeps texture estimates and their units together on small screens", async () => {
  const {describeApiError} = await import("../src/lib/api");
  const reason="engine_texture_limit";
  expect(describeApiError(400,"invalid_param",{reason,estimated:20000,limit:16384})).toContain("16384\u00a0px");
  expect(describeApiError(400,"invalid_param",{reason,estimated:536870913,limit:536870912})).toContain("512\u00a0MiB");
});

it("gives different advice for a single texture dimension and combined size",async()=>{
  const {describeApiError}=await import("../src/lib/api");
  const reason="engine_texture_limit";
  const single=describeApiError(400,"invalid_param",{reason,estimated:20000,limit:16384,textureIndex:1,textureName:"Fur"});
  expect(single).toContain("Fur");
  expect(single).not.toContain("減少");
  const values = { estimated:"20000\u00a0px", limit:"16384\u00a0px" };
  const edge = { reason, estimated:20000, limit:16384 };
  expect(describeApiError(400, "invalid_param", edge)).toBe(i18n.global.t("res.error.engineTextureSide", values));
  expect(describeApiError(400, "invalid_param", {...edge,textureIndex:0})).toBe(
    i18n.global.t("res.error.engineTextureSideIndexed", {...values,index:1})
  );
  const total=describeApiError(400,"invalid_param",{reason,estimated:536870913,limit:536870912});
  expect(total).toContain("減少");
  expect(total).not.toContain("尺寸或");
});

it("gives actionable Draco-to-meshopt advice in all five locales", async () => {
  const { describeApiError } = await import("../src/lib/api");
  const prev = i18n.global.locale.value;
  try {
    for (const loc of ["zh-Hant", "zh-Hans", "en", "ja", "ko"] as const) {
      i18n.global.locale.value = loc;
      const msg = describeApiError(400, "invalid_param", {
        reason: "engine_extension_required",
        extension: "KHR_draco_mesh_compression",
      });
      expect(msg, loc).toContain("KHR_draco_mesh_compression");
      expect(msg, loc).toContain("meshopt");
      expect(msg, loc).toContain("npx @gltf-transform/cli meshopt");
    }
  } finally {
    i18n.global.locale.value = prev;
  }
});
