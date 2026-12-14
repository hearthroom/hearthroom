import { expect, it } from "vitest";
import { draftStore } from "../src/lib/moderation-drafts";

it("keeps only the last 30 drafts, survives remounts and clears on identity change", () => {
  const drafts = draftStore("site:1");
  for (let i=0; i<31; i++) drafts.put("case:"+i, {reason:"draft "+i});
  expect(drafts.get("case:0")).toBeUndefined();
  expect(draftStore("site:1").get("case:1")?.reason).toBe("draft 1");
  expect(draftStore("site:2").get("case:1")).toBeUndefined();
  expect(draftStore("site:1").get("case:1")).toBeUndefined();
});
