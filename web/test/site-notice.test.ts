import { afterEach, expect, it, vi } from "vitest";
import { createSiteNoticeMonitor, dismissedSiteNotices, recordSiteNoticeDismissal, siteNoticeMessage } from "../src/lib/site-notice";

const now = Date.UTC(2026, 11, 8);
const notice = {
  id: "maintenance-dec",
  startsAt: now - 500,
  endsAt: now + 30_000,
  messages: { "zh-Hant": "維護預告", en: "Scheduled maintenance" },
  link: null,
};

afterEach(() => {
  vi.useRealTimers();
  window.localStorage.clear();
});

it("fetches at start and in the foreground, expires between polls and hides on read failure", async () => {
  vi.useFakeTimers({ now });
  const fetcher = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ notice }))
    .mockResolvedValueOnce(Response.json({ notice: { ...notice, endsAt: now + 600_000 } }))
    .mockRejectedValueOnce(new Error("Offline"));
  const monitor = createSiteNoticeMonitor(fetcher);
  try {
    monitor.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(monitor.state.value).toEqual(notice);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(monitor.state.value).toBeNull();
    expect(fetcher).toHaveBeenCalledTimes(1);
    window.dispatchEvent(new Event("focus"));
    await vi.advanceTimersByTimeAsync(0);
    expect(monitor.state.value?.id).toBe(notice.id);
    await vi.advanceTimersByTimeAsync(270_000);
    expect(monitor.state.value).toBeNull();
    expect(fetcher).toHaveBeenCalledTimes(3);
  } finally {
    monitor.stop();
  }
});

it("uses the current locale then Traditional Chinese and carries the actual text language", () => {
  expect(siteNoticeMessage(notice, "en")).toEqual({ locale: "en", text: "Scheduled maintenance" });
  expect(siteNoticeMessage(notice, "ja")).toEqual({ locale: "zh-Hant", text: "維護預告" });
  expect(siteNoticeMessage({ ...notice, messages: { en: "English only" } }, "ko")).toBeNull();
});

it("keeps only the twenty most recently dismissed IDs across page loads", () => {
  let ids = dismissedSiteNotices();
  expect(ids).toEqual([]);
  for (let index = 0; index < 21; index++) ids = recordSiteNoticeDismissal(ids, `notice-${index}`);
  expect(dismissedSiteNotices()).toEqual(ids);
  expect(ids).toHaveLength(20);
  expect(ids).not.toContain("notice-0");
  expect(ids).toContain("notice-20");
});

it("merges dismissals saved by another tab since this tab loaded", () => {
  const tabBefore = dismissedSiteNotices();
  recordSiteNoticeDismissal(tabBefore, "first-notice");
  recordSiteNoticeDismissal(tabBefore, "second-notice");
  expect(dismissedSiteNotices()).toEqual(["first-notice", "second-notice"]);
});
