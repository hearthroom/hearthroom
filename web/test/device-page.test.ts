/** When the play page goes to the host that may record, when it comes back, and when it stays. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const session = vi.hoisted(() => ({ me: null as null | { accountNumId: number } }));
const authRequest = vi.hoisted(() => vi.fn());
const pushToMain = vi.hoisted(() => vi.fn(async () => {}));
const app = vi.hoisted(() => ({ android: false, standalone: false }));
vi.mock("@/lib/session", () => ({ useSession: () => session }));
vi.mock("@/lib/managed-auth", () => ({ authRequest }));
vi.mock("@/lib/track", () => ({ track: () => {} }));
vi.mock("@/lib/device-sync", () => ({ pushToMain }));
vi.mock("@/lib/pwa", () => ({ isStandalone: () => app.standalone }));
vi.mock("@/lib/route-lines", () => ({ inAndroidApp: () => app.android }));

const replace = vi.fn();
async function at(url: string, answer: boolean | null = true) {
  vi.resetModules();
  const u = new URL(url);
  vi.stubGlobal("location", { href: u.href, origin: u.origin, host: u.host, hostname: u.hostname, protocol: u.protocol, pathname: u.pathname, search: u.search, hash: u.hash, replace });
  (await import("../src/lib/features")).setMicrophoneForTest(answer);
  return import("../src/lib/device-page");
}
const MAIN = "https://sukisuki.ai/play/100021";
const DEVICE = "https://device.sukisuki.ai/100021/?lang=zh-Hant";
const settle = () => new Promise((done) => setTimeout(done, 0));

beforeEach(() => {
  localStorage.clear(); sessionStorage.clear(); replace.mockReset(); authRequest.mockReset(); pushToMain.mockClear();
  session.me = null; app.android = false; app.standalone = false; history.replaceState(null, "");
  Object.defineProperty(navigator, "userAgentData", { value: {}, configurable: true });
});
afterEach(() => { vi.unstubAllGlobals(); });

describe("from the main site", () => {
  it("opens a declared card on the device host with its language, query and typed text", async () => {
    const { devicePage } = await at("https://sukisuki.ai/en/play/100021?provider=arkolink&greeting=2");
    const keep = vi.fn();
    expect(await devicePage.move(true, keep)).toBe(true);
    expect(keep).toHaveBeenCalledOnce();
    expect(replace).toHaveBeenCalledWith("https://device.sukisuki.ai/100021/?provider=arkolink&greeting=2&lang=en");
    expect(authRequest).not.toHaveBeenCalled();
  });

  it("takes the sign-in along through the site's own handoff", async () => {
    session.me = { accountNumId: 7 };
    authRequest.mockResolvedValue({ url: "https://device.sukisuki.ai/auth/route/prepare?ticket=t" });
    history.replaceState({ playArchive: { conversationId: "conv-9" } }, "");
    const page = await at(MAIN);
    expect(await page.devicePage.move(true)).toBe(true);
    expect(authRequest.mock.calls[0]!.slice(0, 2)).toEqual(["route-start", { targetOrigin: "https://device.sukisuki.ai", returnTo: "/100021/?lang=zh-Hant&archive=conv-9" }]);
    expect(replace).toHaveBeenCalledWith("https://device.sukisuki.ai/auth/route/prepare?ticket=t");
    expect(page.goingToDevice()).toEqual({ to: "/100021/?lang=zh-Hant&archive=conv-9", back: "/play/100021" });
  });

  it.each([
    ["the handoff fails", () => { authRequest.mockRejectedValue(new Error("down")); }],
    ["the handoff points somewhere else", () => { authRequest.mockResolvedValue({ url: "https://evil.test/auth/route/prepare?ticket=t" }); }],
  ])("stays, with nothing saved twice, when %s", async (_name, arrange) => {
    session.me = { accountNumId: 7 };
    arrange();
    const keep = vi.fn();
    const page = await at(MAIN);
    expect(await page.devicePage.move(true, keep)).toBe(false);
    expect([replace.mock.calls.length, keep.mock.calls.length, page.goingToDevice()]).toEqual([0, 0, null]);
  });

  it("is exactly as before while the switch is off or unanswered, or the card declares nothing", async () => {
    for (const [answer, declared] of [[false, true], [null, true], [true, false]] as const) {
      const { devicePage } = await at(MAIN, answer);
      expect(devicePage.move(declared)).toBe(false);
      expect(devicePage.supported()).toBe(false);
    }
    expect(replace).not.toHaveBeenCalled();
    expect(localStorage.length + sessionStorage.length).toBe(0);
  });

  it.each([
    ["in the Android App", () => { app.android = true; }],
    ["in an installed App", () => { app.standalone = true; }],
    ["in a browser that is not known to work", () => { Object.defineProperty(navigator, "userAgentData", { value: undefined, configurable: true }); delete (navigator as { userAgentData?: unknown }).userAgentData; }],
    ["while a reply is running", () => { localStorage.setItem("lt:activeStream:c", JSON.stringify({ pendingSince: Date.now() })); }],
    ["while a stop is being settled", () => { localStorage.setItem("lt:pendingStop:c", JSON.stringify({ requestedAt: Date.now() })); }],
  ])("stays %s", async (_name, arrange) => {
    arrange();
    expect((await at(MAIN)).devicePage.move(true)).toBe(false);
    expect(replace).not.toHaveBeenCalled();
  });

  it("leaves a card under review where the review data is", async () => {
    const { devicePage } = await at(`${MAIN}?review=00000000-0000-4000-8000-000000000001`);
    expect(devicePage.move(true)).toBe(false);
    expect(devicePage.canGo()).toBe(false);
    expect(replace).not.toHaveBeenCalled();
  });

  it("does not let a call that ended long ago hold it back", async () => {
    localStorage.setItem("lt:activeStream:c", JSON.stringify({ pendingSince: Date.now() - 3_600_000 }));
    expect(await (await at(MAIN)).devicePage.move(true)).toBe(true);
  });

  it("does not go again in a tab that was just sent back", async () => {
    const { devicePage } = await at(`${MAIN}#stay`);
    expect(devicePage.move(true)).toBe(false);
    expect((await at(MAIN)).devicePage.move(true)).toBe(false);
    expect(await (await at(MAIN)).devicePage.go()).toBe(true);
  });

  it("does nothing on a card app host or an unknown site", async () => {
    for (const url of ["https://play.sukisuki.ai/100021/", "http://localhost:8850/play/100021"]) expect((await at(url)).devicePage.move(true)).toBe(false);
    expect(replace).not.toHaveBeenCalled();
  });

  it("clears the device host on sign-out only in a browser that has been there", async () => {
    const fetched = vi.fn(async () => new Response());
    vi.stubGlobal("fetch", fetched);
    const page = await at(MAIN);
    page.forgetDevice();
    expect(fetched).not.toHaveBeenCalled();
    await page.devicePage.move(true);
    page.forgetDevice(); page.forgetDevice();
    expect(fetched.mock.calls).toEqual([["https://device.sukisuki.ai/v1/auth/forget", { method: "POST", mode: "no-cors", credentials: "include", keepalive: true }]]);
  });
});

describe("on the device host", () => {
  it("puts a declared card on without waiting for the switch", async () => {
    for (const answer of [true, null]) {
      const { devicePage } = await at(DEVICE, answer);
      expect(devicePage.recording).toBe(true);
      expect(devicePage.move(true)).toBe(false);
      expect(devicePage.supported()).toBe(true);
    }
    expect(replace).not.toHaveBeenCalled();
  });

  it.each([
    ["the card declares nothing", true, false],
    ["the switch is off", false, true],
  ])("goes back to the main site, and never puts the card on, when %s", async (_name, answer, declared) => {
    const { devicePage } = await at("https://device.sukisuki.ai/100021/?lang=en&provider=arkolink", answer);
    const keep = vi.fn();
    expect(devicePage.move(declared, keep)).toBe(true);
    await settle();
    expect([keep.mock.calls.length, pushToMain.mock.calls.length]).toEqual([1, 1]);
    expect(replace).toHaveBeenCalledWith("https://sukisuki.ai/en/play/100021?provider=arkolink#stay");
  });

  it("goes back when this browser cannot record here", async () => {
    app.standalone = true;
    expect((await at(DEVICE)).devicePage.move(true)).toBe(true);
  });

  it("keeps room sessions on the main site and leaves the device host when ?room= is present", async () => {
    const mainRoom = await at(`${MAIN}?room=K7WM2QHX4T`, true);
    expect(mainRoom.devicePage.move(true)).toBe(false);
    expect(mainRoom.devicePage.canGo()).toBe(false);
    expect(mainRoom.whyNotHere()).toBe("browser");
    expect(replace).not.toHaveBeenCalled();

    const deviceRoom = await at("https://device.sukisuki.ai/100021/?lang=en&room=K7WM2QHX4T", true);
    expect(deviceRoom.devicePage.move(true)).toBe(true);
    await settle();
    expect(replace).toHaveBeenCalledWith("https://sukisuki.ai/en/play/100021?room=K7WM2QHX4T#stay");
  });
});

describe("why a page cannot record", () => {
  it.each([
    ["the main site in a browser that can", MAIN, () => {}, "reload"],
    ["the Android app", MAIN, () => { app.android = true; }, "app"],
    ["a card under review", MAIN + "?review=r1", () => {}, "review"],
    ["a card under review in the app", MAIN + "?review=r1", () => { app.android = true; }, "review"],
    ["an installed home screen app", MAIN, () => { app.standalone = true; }, "browser"],
    ["a browser that is not supported", MAIN, () => { Object.defineProperty(navigator, "userAgentData", { value: undefined, configurable: true }); delete (navigator as { userAgentData?: unknown }).userAgentData; }, "browser"],
  ])("on %s", async (_name, url, arrange, why) => {
    arrange();
    expect((await at(url)).whyNotHere()).toBe(why);
  });

  it("inside the editor's test chat", async () => {
    vi.stubGlobal("top", {});
    expect((await at(MAIN)).whyNotHere()).toBe("embedded");
  });
});

describe("switching the feature off while a reply is running on the device host", () => {
  it("finishes there and goes back the next time the card opens", async () => {
    localStorage.setItem("lt:activeStream:conv-1", JSON.stringify({ requestedAt: Date.now() }));
    const { devicePage } = await at(DEVICE, false);
    expect(devicePage.move(true)).toBe(false);
    expect(replace).not.toHaveBeenCalled();
    localStorage.clear();
    expect(devicePage.move(true)).toBe(true);
    await settle();
    expect(replace).toHaveBeenCalledOnce();
  });

  it("still leaves at once for a card that did not declare the microphone", async () => {
    localStorage.setItem("lt:activeStream:conv-1", JSON.stringify({ requestedAt: Date.now() }));
    const { devicePage } = await at(DEVICE, false);
    expect(devicePage.move(false)).toBe(true);
  });

  it.each([
    ["an old record that only says when it was last touched", { updatedAt: Date.now() - 31 * 60_000 }, true],
    ["a fresh one", { updatedAt: Date.now() }, false],
    ["one with no time at all", {}, false],
  ])("%s", async (_name, record, leaves) => {
    localStorage.setItem("lt:activeStream:conv-1", JSON.stringify(record));
    const { devicePage } = await at(DEVICE, false);
    expect(devicePage.move(true)).toBe(leaves);
  });

  it("says whether pressing reload has to wait for the reply", async () => {
    const page = await at(MAIN);
    expect(page.reloadFailure()).toBe("library.loadFailed");
    localStorage.setItem("lt:activeStream:conv-1", JSON.stringify({ updatedAt: Date.now() }));
    expect(await page.devicePage.go()).toBe(false);
    expect(page.reloadFailure()).toBe("play.microphone.replying");
  });
});
