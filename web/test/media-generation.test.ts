import { afterEach, describe, expect, it, vi } from "vitest";
import { generationClient } from "../src/lib/media-generation";
import { ApiError } from "../src/lib/api";

// 以登入身分生圖（Harbor /open/v1/generations）：OpenAI 錯誤信封、Idempotency-Key、202 改查任務、存進資源庫。
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const harborError = (status: number, type: string, code?: string) => json({ error: { type, code, message: "x" } }, status);
afterEach(() => vi.unstubAllGlobals());

function stub(handler: (url: string, init: RequestInit) => Response | Promise<Response>) {
  const fetcher = vi.fn(async (url: string, init: RequestInit = {}) => handler(url, init));
  vi.stubGlobal("fetch", fetcher);
  return fetcher;
}
const client = (token = async () => "tok") => generationClient("arkolink", token);

describe("generation models", () => {
  it("lists image models only, cheapest first, with the lowest price per image", async () => {
    stub(() => json({ object: "list", data: [
      { id: "gpt-image-2", name: "GPT Image 2", type: "image", pricing: { credits: { standard: 52, "2048": 90 } }, capabilities: { sizes: ["1024x1024"], max_images: 4 } },
      { id: "seedance", name: "Seedance", type: "video", pricing: { credits: { "720p": 10 } }, capabilities: { resolutions: ["720p"] } },
      { id: "gpt-image-2-dawn", name: "GPT Image 2", type: "image", pricing: { credits: { standard: 35 } }, capabilities: { sizes: ["1024x1024", "1536x1024"], max_images: 2 } },
    ] }));
    const models = await client().models();
    expect(models.map((m) => [m.id, m.credits, m.priced, m.maxImages])).toEqual([
      ["gpt-image-2-dawn", 35, 1, 2],
      ["gpt-image-2", 52, 2, 4],
    ]);
  });

  it("reads what a plan costs from the server, and nothing when agent mode is off", async () => {
    stub(() => json({ data: [], plan: { typical_credits: 3, high_credits: 12 } }));
    expect(await client().planEstimate()).toEqual({ typical: 3, max: 12 });
    stub(() => json({ data: [] }));
    expect(await client().planEstimate()).toBeNull();
  });

  it("passes on why a plan could not be used", async () => {
    stub(() => json({ error: { code: "plan_unreadable", reason: "refused" } }, 422));
    await expect(client().plan({ idea: "a", language: "en", hasReference: false, maxImages: 4 })).rejects.toMatchObject({ code: "plan_unreadable", reason: "refused" });
  });

  it("ignores non-string error reasons instead of misclassifying or throwing", async () => {
    stub(() => json({ error: { code: "plan_unreadable", reason: ["refused"] } }, 422));
    await expect(client().plan({ idea: "a", language: "en", hasReference: false, maxImages: 4 })).rejects.toMatchObject({ code: "plan_unreadable", reason: "" });
    stub(() => json({ error: { code: "plan_unreadable", reason: { toString: null } } }, 422));
    await expect(client().plan({ idea: "a", language: "en", hasReference: false, maxImages: 4 })).rejects.toMatchObject({ code: "plan_unreadable", reason: "" });
  });

  it("keeps how many reference images each model takes, none when Harbor does not say", async () => {
    stub(() => json({ data: [
      { id: "gpt-image-2", name: "GPT Image 2", type: "image", pricing: { credits: { standard: 52 } }, capabilities: { sizes: ["1024x1024"], max_images: 4, max_reference_images: 4 } },
      { id: "gpt-image-2-dawn", name: "GPT Image 2", type: "image", pricing: { credits: { standard: 35 } }, capabilities: { sizes: ["1024x1024"], max_images: 2 } },
    ] }));
    expect((await client().models()).map((m) => [m.id, m.maxReferences])).toEqual([["gpt-image-2-dawn", 0], ["gpt-image-2", 4]]);
  });

  it("asks for lane names in the page language and keeps them on same-name models", async () => {
    const fetcher = stub(() => json({ data: [
      { id: "gpt-image-2-dawn", name: "GPT Image 2", lane: "dawn", lane_name: "晨光", type: "image", pricing: { credits: { standard: 35 } }, capabilities: { sizes: ["1024x1024"], max_images: 2 } },
      { id: "gpt-image-2", name: "GPT Image 2", type: "image", pricing: { credits: { standard: 52 } }, capabilities: { sizes: ["1024x1024"], max_images: 4 } },
    ] }));
    const models = await client().models("zh-Hant");
    expect(new URL(fetcher.mock.calls[0]![0]).searchParams.get("language")).toBe("zh-Hant");
    expect(models.map((m) => m.laneName)).toEqual(["晨光", undefined]);
  });

  it("reports a sign-in without media.generate as 403 so the page can ask to sign in again", async () => {
    stub(() => harborError(403, "permission_error"));
    await expect(client().models()).rejects.toMatchObject({ status: 403, code: "permission_error" });
  });

  it("renews a rejected token once", async () => {
    const tokens = vi.fn(async (rejected?: string) => (rejected ? "renewed" : "old"));
    const fetcher = stub((_, init) =>
      new Headers(init.headers).get("Authorization") === "Bearer old" ? harborError(401, "authentication_error") : json({ data: [] }),
    );
    await client(tokens).models();
    expect(tokens).toHaveBeenCalledWith("old");
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
});

describe("generating and saving", () => {
  const input = { model: "gpt-image-2-dawn", prompt: "a lighthouse", size: "1024x1024", n: 2 };

  it.each([0, 12])("keeps the signed-in image balance of %i from a 402", async (amount) => {
    stub(() => json({ error: { code: "insufficient_quota", imageCreditsAvailable: amount } }, 402));
    await expect(client().create(input, "key-402")).rejects.toMatchObject({
      status: 402, code: "insufficient_quota", imageCreditsAvailable: amount,
    });
  });

  it("sends the order key and returns a finished task when the provider answers within its wait", async () => {
    const fetcher = stub(() => json({ created: 1, data: [{ url: "https://assets.test/a.png" }, { url: "https://assets.test/b.png" }], task: { id: "t1", status: "completed" } }));
    const task = await client().create(input, "key-1");
    expect(task).toEqual({ id: "t1", status: "completed", urls: ["https://assets.test/a.png", "https://assets.test/b.png"], saved: ["", ""] });
    const [url, init] = fetcher.mock.calls[0]!;
    expect(url).toBe("https://api.arkolink.com/open/v1/generations/images");
    expect(new Headers(init.headers).get("Idempotency-Key")).toBe("key-1");
    expect(JSON.parse(String(init.body))).toEqual(input);
  });

  it("sends reference images from the library as images", async () => {
    const fetcher = stub(() => json({ id: "t1", status: "queued" }, 202));
    await client().create({ ...input, images: ["https://assets.test/Mira/portrait.png"] }, "key-r");
    expect(JSON.parse(String(fetcher.mock.calls[0]![1].body)).images).toEqual(["https://assets.test/Mira/portrait.png"]);
  });

  it("polls a 202 task until it completes", async () => {
    let polls = 0;
    stub((url) => {
      if (url.endsWith("/images")) return json({ id: "t2", status: "queued" }, 202);
      polls++;
      return json(polls < 2 ? { id: "t2", status: "in_progress" } : { id: "t2", status: "completed", data: [{ url: "https://assets.test/c.png" }] });
    });
    const c = client();
    const first = await c.create(input, "key-2");
    expect(first.status).toBe("queued");
    const done = await c.wait(first, () => false, 0);
    expect(done).toMatchObject({ status: "completed", urls: ["https://assets.test/c.png"] });
    expect(polls).toBe(2);
  });

  it("keeps the failure code of a refused task", async () => {
    stub(() => json({ id: "t3", status: "failed", error: { code: "content_policy_violation", message: "no" } }));
    expect(await client().get("t3")).toMatchObject({ status: "failed", code: "content_policy_violation" });
  });

  it.each([
    [402, "insufficient_quota", undefined, "insufficient_quota"],
    [400, "invalid_request_error", "content_policy_violation", "content_policy_violation"],
    [507, "insufficient_quota", undefined, "insufficient_quota"],
  ])("surfaces HTTP %i with its code", async (status, type, code, expected) => {
    stub(() => harborError(status, type, code));
    const error = await client().create(input, "k").catch((e) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ status, code: expected });
  });

  it("saves only the picked image under the name the author typed", async () => {
    const fetcher = stub(() => json({ id: "t1", object: "media.saved", asset_ids: ["a2"], assets: [{ index: 1, asset_id: "a2", url: "https://assets.test/Mira/hero.png" }] }));
    expect(await client().save("t1", { directory: "Mira" }, [{ index: 1, name: "hero" }])).toEqual([{ index: 1, assetId: "a2", url: "https://assets.test/Mira/hero.png" }]);
    const [url, init] = fetcher.mock.calls[0]!;
    expect(url).toBe("https://api.arkolink.com/open/v1/generations/t1/save");
    expect(JSON.parse(String(init.body))).toEqual({ directory: "Mira", items: [{ index: 1, name: "hero" }] });
  });

  it("reports a taken name as 409 name_taken so the dialog can ask for another", async () => {
    stub(() => harborError(409, "invalid_request_error", "name_taken"));
    const error = await client().save("t1", {}, [{ index: 0, name: "hero" }]).catch((e) => e);
    expect(error).toMatchObject({ status: 409, code: "name_taken" });
  });

  it("pages one view of the generations, keeping each image in its place", async () => {
    const fetcher = stub(() => json({ object: "list", next_before: 1700000000123456, data: [
      { id: "t2", status: "in_progress", model: "gpt-image-2", price_tier: "1024x1536", created_at: 1700000100 },
      { id: "t1", status: "completed", model: "gpt-image-2", price_tier: "1024x1024", credits: 104, created_at: 1700000000, expires_at: 1700604800,
        data: [{ url: "", deleted: true }, { url: "https://assets.test/media-gen/t1/1.png", asset_id: "a2", saved_url: "https://assets.test/u/7/x/keep.png" }] },
    ] }));
    const { tasks, next } = await client().list("unsaved", 1700000000999999);
    expect(new URL(fetcher.mock.calls[0]![0]).search).toBe("?type=image&view=unsaved&limit=20&before=1700000000999999");
    expect(next).toBe(1700000000123456);
    expect(tasks[0]).toMatchObject({ id: "t2", status: "in_progress", urls: [], saved: [], size: "1024x1536" });
    // 刪掉的那張留空字串，第二張還是第二張
    expect(tasks[1]).toMatchObject({ id: "t1", urls: ["", "https://assets.test/media-gen/t1/1.png"], saved: ["", "a2"], savedUrls: ["", "https://assets.test/u/7/x/keep.png"], credits: 104 });
  });

  it("deletes one unsaved image or the whole batch", async () => {
    const fetcher = stub(() => json({ id: "t1", object: "media.deleted", deleted: 2 }));
    expect(await client().remove("t1")).toBe(2);
    expect(await client().remove("t1", 1)).toBe(2);
    expect(fetcher.mock.calls.map(([u, init]) => [u, init.method])).toEqual([
      ["https://api.arkolink.com/open/v1/generations/t1", "DELETE"],
      ["https://api.arkolink.com/open/v1/generations/t1?index=1", "DELETE"],
    ]);
  });
});
