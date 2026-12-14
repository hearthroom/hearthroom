import { afterEach, describe, expect, it, vi } from "vitest";
import { flushEarlyLandingTap } from "../src/lib/landing-early";

afterEach(() => sessionStorage.clear());

describe("flushEarlyLandingTap", () => {
  it("sends the hero tap the boot script remembered, once", () => {
    const send = vi.fn();
    sessionStorage.setItem("hearthroom.landing.early", "start");
    flushEarlyLandingTap(send);
    flushEarlyLandingTap(send);
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith("landing", { detail: "start", subject: "root" });
  });

  it("ignores anything that is not a hero button", () => {
    const send = vi.fn();
    sessionStorage.setItem("hearthroom.landing.early", "<script>");
    flushEarlyLandingTap(send);
    expect(send).not.toHaveBeenCalled();
    expect(sessionStorage.getItem("hearthroom.landing.early")).toBeNull();
  });
});
