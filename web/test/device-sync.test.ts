/** What the device host brings over from the main site when a card opens, and what it may write back. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { COMPOSER_DRAFT, GUEST_DRAFT, readItems, writeItems, type FromBridge, type Stores, type ToBridge } from "../../shared/device-bridge";

const memory = (): Storage => {
  const m = new Map<string, string>();
  return { get length() { return m.size; }, key: (i) => [...m.keys()][i] ?? null, getItem: (k) => m.get(k) ?? null, setItem: (k, v) => { m.set(k, v); }, removeItem: (k) => { m.delete(k); }, clear: () => m.clear() };
};
let main: Stores;
let asked: string[];
const key = (role: string) => COMPOSER_DRAFT + JSON.stringify(["me", role, "conv"]);
const draft = (text: string, age = 5000) => JSON.stringify({ text, savedAt: Date.now() - age });
const text = (store: Storage, role = "mic") => { const raw = store.getItem(key(role)); return raw && (JSON.parse(raw) as { text: string }).text; };

/** One page load on the device host that plays `role`; `then` runs while it is open. */
async function visit(role = "mic", then: (sync: typeof import("../src/lib/device-sync")) => void = () => {}) {
  vi.resetModules();
  vi.useFakeTimers();
  vi.spyOn(document.body, "append").mockImplementation((node) => {
    const frame = node as HTMLIFrameElement, origin = new URL(frame.src).origin;
    const say = (data: FromBridge) => window.dispatchEvent(new MessageEvent("message", { data, origin, source: page as unknown as Window }));
    const page = { postMessage: (m: ToBridge) => queueMicrotask(() => {
      asked.push(m.t);
      if (m.t === "read") say({ t: "state", items: readItems(main) });
      if (m.t === "write") { writeItems(main, m.items); say({ t: "done", id: m.id }); }
      if (m.t === "signout") say({ t: "done", id: m.id });
    }) };
    Object.defineProperty(frame, "contentWindow", { value: page });
    queueMicrotask(() => say({ t: "ready" }));
  });
  const sync = await import("../src/lib/device-sync");
  await sync.pullFromMain();
  sync.takeDrafts(role);
  then(sync);
  await vi.advanceTimersByTimeAsync(3000);
  vi.clearAllTimers();
  vi.useRealTimers();
  return sync;
}
beforeEach(() => { localStorage.clear(); sessionStorage.clear(); main = { local: memory(), session: memory() }; asked = []; });
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe("drafts between the main site and its device host", () => {
  it("brings this card's text over and writes back what is typed here", async () => {
    main.local.setItem(key("mic"), draft("from main"));
    await visit("mic", () => { expect(text(localStorage)).toBe("from main"); localStorage.setItem(key("mic"), draft("typed here", 0)); });
    expect(text(main.local)).toBe("typed here");
  });

  it("leaves the drafts of other cards where they are", async () => {
    main.local.setItem(key("ordinary"), draft("other"));
    await visit();
    expect(localStorage.getItem(key("ordinary"))).toBeNull();
    expect(text(main.local, "ordinary")).toBe("other");
    localStorage.setItem(key("ordinary"), draft("old copy"));
    main.local.removeItem(key("ordinary"));
    await visit();
    expect(main.local.getItem(key("ordinary"))).toBeNull();
  });

  it("does not bring back text the player already sent on the main site", async () => {
    main.local.setItem(key("mic"), draft("sent"));
    await visit();
    main.local.removeItem(key("mic"));
    await visit();
    expect([text(main.local), text(localStorage)]).toEqual([null, null]);
  });

  it("nor text that was typed here, went back, and was sent there", async () => {
    await visit("mic", () => localStorage.setItem(key("mic"), draft("typed here", 0)));
    expect(text(main.local)).toBe("typed here");
    main.local.removeItem(key("mic"));
    await visit();
    expect([text(main.local), text(localStorage)]).toEqual([null, null]);
  });

  it("keeps text that never made it back", async () => {
    main.local.setItem(key("mic"), draft("first"));
    await visit();
    main.local.removeItem(key("mic"));
    localStorage.setItem(key("mic"), draft("typed while offline", 0));
    await visit();
    expect(text(main.local)).toBe("typed while offline");
  });

  it("removes it on the main site when it is sent here, and does not take the first copy again", async () => {
    main.local.setItem(key("mic"), draft("send me"));
    await visit("mic", (sync) => { localStorage.removeItem(key("mic")); sync.takeDrafts("mic"); });
    expect([text(main.local), text(localStorage)]).toEqual([null, null]);
  });

  it("does not bring back text sent here when the page closed before the write back", async () => {
    main.local.setItem(key("mic"), draft("sent here"));
    await visit();
    localStorage.removeItem(key("mic"));
    await visit();
    expect([text(main.local), text(localStorage)]).toEqual([null, null]);
  });

  it("takes newer text from the main site even after the older one was sent here", async () => {
    main.local.setItem(key("mic"), draft("sent here"));
    await visit();
    localStorage.removeItem(key("mic"));
    main.local.setItem(key("mic"), draft("typed on the main site", 0));
    await visit();
    expect([text(main.local), text(localStorage)]).toEqual(["typed on the main site", "typed on the main site"]);
  });

  it("treats a guest's opening and the display settings the same way", async () => {
    const guest = JSON.stringify({ roleId: "mic", content: "hi", greetingIndex: 1, savedAt: Date.now() - 5000 });
    main.session.setItem(GUEST_DRAFT, guest);
    main.local.setItem("hearthroom.theme", "forest");
    await visit();
    expect([sessionStorage.getItem(GUEST_DRAFT), localStorage.getItem("hearthroom.theme")]).toEqual([guest, "forest"]);
    main.session.removeItem(GUEST_DRAFT);
    main.local.removeItem("hearthroom.theme");
    await visit();
    expect([main.session.getItem(GUEST_DRAFT), main.local.getItem("hearthroom.theme"), sessionStorage.getItem(GUEST_DRAFT), localStorage.getItem("hearthroom.theme")]).toEqual([null, null, null, null]);
  });

  it("signs the main site out as well when signing out here", async () => {
    const fetch = vi.fn(async () => new Response(null));
    vi.stubGlobal("fetch", fetch);
    const sync = await visit();
    await sync.signOutMain();
    expect(asked.at(-1)).toBe("signout");
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect([new URL(url).pathname, init.method, init.credentials]).toEqual(["/v1/auth/forget", "POST", "include"]);
  });
});
