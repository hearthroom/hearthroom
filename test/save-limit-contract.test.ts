import { describe, expect, it } from "vitest";
import contract from "../web/public/contracts/sandbox-contract.json";
import wrangler from "../wrangler.toml?raw";

describe("存檔寫入次數上限", () => {
  it("舞台告訴卡片的每分鐘次數，就是伺服器實際限的次數", () => {
    const block = wrangler.split("[[ratelimits]]").find((part) => part.includes('name = "CARD_SAVE_MEMBER_LIMIT"')) ?? "";
    const [, limit, period] = block.match(/limit = (\d+), period = (\d+)/) ?? [];
    expect((contract.save as { writesPerMinute?: number }).writesPerMinute).toBe((Number(limit) * 60) / Number(period));
    expect(contract.rateLimits["save.set"]).toEqual({ count: Number(limit), windowMs: Number(period) * 1000 });
  });
});
