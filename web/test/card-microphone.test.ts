import { beforeEach, describe, expect, it, vi } from "vitest";
import { nextTick } from "vue";
import { cardMicrophone, cardMicrophoneHost } from "../src/lib/card-microphone";
import { setMicrophoneForTest } from "../src/lib/features";
import { registerPlayCard } from "../src/lib/play-social";
import { setSandboxCard } from "../src/lib/sandbox-card";
import { clearStageStorage } from "../src/lib/stage-storage";

const track = vi.hoisted(() => vi.fn());
vi.mock("../src/lib/track", () => ({ track }));
const page = vi.hoisted(() => ({ why: "browser", failure: "library.loadFailed", go: vi.fn(async () => true) }));
vi.mock("../src/lib/device-page", () => ({ devicePage: { recording: false, supported: () => false, move: () => false, canGo: () => page.why === "reload", go: page.go }, whyNotHere: () => page.why, reloadFailure: () => page.failure }));
const shown = vi.hoisted(() => ({ toasts: [] as string[], closed: 0, notices: [] as { text: string; action?: { label: string; run: () => Promise<void> } }[] }));

let account: number | null = 7;
const host = () => cardMicrophoneHost({
  account: () => account,
  t: (key) => key,
  toast: (text) => { shown.toasts.push(text); return () => { shown.closed++; }; },
  notice: (options) => { shown.notices.push(options); return () => { shown.closed++; }; },
});
/** The card the page is playing; only listed cards have a details panel. */
function play(roleId: string, number: string, listed = true) {
  setSandboxCard({ roleId, number });
  registerPlayCard(listed ? { roleId, cardId: "c" + number, provider: "arkolink" } : null);
}

describe("the site's side of a card using the microphone", () => {
  beforeEach(() => { localStorage.clear(); account = 7; track.mockClear(); setMicrophoneForTest(false); play("role-1", "100021"); });

  it("follows the feature switch", async () => {
    const mic = host(), changed = vi.fn();
    const stop = mic.onChange(changed);
    expect(mic.enabled()).toBe(false);
    setMicrophoneForTest(true); await nextTick();
    expect(mic.enabled()).toBe(true);
    expect(changed).toHaveBeenCalledOnce();
    stop(); setMicrophoneForTest(false); await nextTick();
    expect(changed).toHaveBeenCalledOnce();
  });

  it("tells the stage when the site has not answered yet, which is not the same as off", async () => {
    setMicrophoneForTest(null);
    const mic = host(), changed = vi.fn();
    mic.onChange(changed);
    expect(mic.enabled()).toBeNull();
    setMicrophoneForTest(false); await nextTick();
    expect(mic.enabled()).toBe(false);
    expect(changed).toHaveBeenCalledOnce();
  });

  it("keeps the choice for one card and one account, across versions of the card", () => {
    const { choice } = host();
    choice.set("role-1", "allowed");
    expect(host().choice.get("role-1")).toBe("allowed");
    play("role-1-next-version", "100021");
    expect(choice.get("role-1-next-version")).toBe("allowed");
    play("role-2", "100022");
    expect(choice.get("role-2")).toBeNull();
    play("role-1", "100021");
    account = 8;
    expect(choice.get("role-1")).toBeNull();
    account = 7;
    choice.set("role-1", null);
    expect(choice.get("role-1")).toBeNull();
  });

  it("holds a refusal only until the card is opened again when its player has no details panel to undo it in", () => {
    const { choice } = host();
    choice.set("role-1", "denied");
    expect(host().choice.get("role-1")).toBe("denied");
    play("draft", "100030", false);
    choice.set("draft", "allowed");
    choice.set("draft", "denied");
    expect(choice.get("draft")).toBe("denied");
    expect(host().choice.get("draft")).toBeNull();
    host().setCard("draft", null);
    const again = host();
    again.choice.set("draft", "denied");
    again.setCard("draft", null);
    expect(again.choice.get("draft")).toBe("denied");
    again.setCard("role-1", null);
    expect(again.choice.get("draft")).toBeNull();
    // Pressing the mark to stop means "ask me again".
    choice.set("draft", null);
    expect(choice.get("draft")).toBeNull();
  });

  it("asks again instead of failing when the browser refuses storage or holds something unreadable", () => {
    localStorage.setItem("hearthroom.card-microphone", "not json");
    expect(host().choice.get("role-1")).toBeNull();
    const set = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("full"); });
    expect(() => host().choice.set("role-1", "allowed")).not.toThrow();
    // Allowed a moment ago must still count for this visit.
    expect(host().choice.get("role-1")).toBe("allowed");
    set.mockRestore();
  });

  it("forgets every choice when signing out", async () => {
    host().choice.set("role-1", "allowed");
    await clearStageStorage(10);
    expect(host().choice.get("role-1")).toBeNull();
    expect(localStorage.getItem("hearthroom.card-microphone")).toBeNull();
  });

  it("shows the current card's switch and drops a late update from a card already left", () => {
    const mic = host(), card = { choice: null, choose: () => {} };
    mic.setCard("role-1", card);
    expect(cardMicrophone.value).toEqual({ roleId: "role-1", ...card });
    mic.setCard("older", null);
    expect(cardMicrophone.value?.roleId).toBe("role-1");
    mic.setCard("role-1", null);
    expect(cardMicrophone.value).toBeNull();
  });

  it("counts the outcome and nothing else", () => {
    host().count("stop_player");
    expect(track.mock.calls).toEqual([["card_mic", { detail: "stop_player" }]]);
  });

  describe("when the player presses record where it cannot work", () => {
    beforeEach(() => { shown.toasts = []; shown.notices = []; shown.closed = 0; page.go.mockReset(); });

    it.each([["app", "play.microphone.app"], ["review", "play.microphone.review"], ["browser", "play.microphone.browser"], ["embedded", "editor.test.microphone"]])("says why: %s", (why, key) => {
      page.why = why;
      host().page.unavailable();
      expect([shown.toasts, shown.notices]).toEqual([[key], []]);
    });

    it("shows one at a time, and none after the card is left", () => {
      page.why = "app";
      const mic = host();
      mic.page.unavailable(); mic.page.unavailable();
      expect([shown.toasts.length, shown.closed]).toEqual([2, 1]);
      mic.setCard("role-1", null);
      expect(shown.closed).toBe(2);
    });

    it("offers the reload that makes it work, and says so when that fails", async () => {
      page.why = "reload";
      host().page.unavailable();
      const [notice] = shown.notices;
      expect([notice!.text, notice!.action!.label]).toEqual(["play.info.microphone.reloadHint", "play.info.microphone.reload"]);
      page.go.mockResolvedValue(true); await notice!.action!.run();
      expect(shown.toasts).toEqual([]);
      page.go.mockResolvedValue(false); await notice!.action!.run();
      expect(shown.toasts).toEqual(["library.loadFailed"]);
      page.failure = "play.microphone.replying"; await notice!.action!.run();
      expect(shown.toasts.at(-1)).toBe("play.microphone.replying");
    });
  });
});
