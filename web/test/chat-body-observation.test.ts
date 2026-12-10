import { afterEach, describe, expect, it, vi } from "vitest";
import { trackGa4 } from "../src/lib/ga4";

vi.mock("../src/lib/ga4", () => ({ trackGa4: vi.fn() }));

const observation = {
  modelFamily: "gemini",
  hasDisplayRules: true,
  hasCardCss: false,
  pageMode: "classic",
  hasThinking: true,
};

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe("缺少可見正文的分析回報", () => {
  it("只送五個分類，省略憑證與來源網址", async () => {
    vi.stubGlobal("navigator", { sendBeacon: vi.fn() });
    const send = vi.fn().mockResolvedValue({ status: 204 });
    vi.stubGlobal("fetch", send);
    const { trackMissingReplyBody } = await import("../src/lib/track");
    trackMissingReplyBody({ ...observation, id: "private-id", content: "private content" });
    expect(send).toHaveBeenCalledOnce();
    const [path, options] = send.mock.calls[0]!;
    expect(path).toBe("/v1/e");
    expect(options).toMatchObject({ credentials: "omit", referrerPolicy: "no-referrer", keepalive: true });
    expect(JSON.parse(options.body)).toEqual([{ event: "chat_body_missing", ...observation }]);
    expect(trackGa4).not.toHaveBeenCalled();
  });

  it.each([{ doNotTrack: "1" }, { globalPrivacyControl: true }])("遵循關閉分析的瀏覽器偏好 %j", async preference => {
    vi.stubGlobal("navigator", { sendBeacon: vi.fn(), ...preference });
    const send = vi.fn();
    vi.stubGlobal("fetch", send);
    const { trackMissingReplyBody } = await import("../src/lib/track");
    trackMissingReplyBody(observation);
    expect(send).not.toHaveBeenCalled();
  });
});
