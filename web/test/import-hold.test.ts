import { describe, expect, it } from "vitest";
import {
  commitConfirmKeys,
  conversationHeldCredits,
  importBalanceShortfall,
  importSettlement,
  mapImportErrorMessage,
  stoppedSentences,
  rebuildHoldView,
  type ImportJob,
} from "../src/lib/conv-import";
import type { ConversationSummary } from "../src/lib/library";
import { i18n, loadLocale } from "../src/lib/i18n";
import { siteName } from "../../shared/site-name";
import en from "../src/locales/en.json";
import ja from "../src/locales/ja.json";
import ko from "../src/locales/ko.json";
import zhHans from "../src/locales/zh-Hans.json";
import zhHant from "../src/locales/zh-Hant.json";

function job(overrides: Partial<ImportJob> = {}): ImportJob {
  return {
    importId: "job-1", roleId: "role-1", status: "memory_running", vendor: "mmd", format: "mmd-chat-export-v1",
    filename: "chat.txt", declaredBytes: 1, uploadedBytes: 1, chunkSize: 1, expectedParts: 1, uploadedParts: [0],
    totalMessages: 50, committedMessages: 50, memoryModel: "official-deepseek-v4.1-flash",
    memoryEstimatedCredits: 580, memoryMaxCredits: 1160, memoryActualCredits: 0,
    memoryTotalSegments: 10, memoryCompletedSegments: 0, memoryFailedSegments: 0,
    rawDeleted: false, canonicalDeleted: false, expiresAt: "", createdAt: "", updatedAt: "",
    ...overrides,
  };
}

describe("balance shortfall against the cap", () => {
  it("counts the gap to the cap, not to the estimate", () => {
    expect(importBalanceShortfall({ estimatedCredits: 580, maxCredits: 1160, availableCredits: 700 })).toBe(460);
  });
  it("never shows zero or a negative gap", () => {
    expect(importBalanceShortfall({ estimatedCredits: 580, maxCredits: 1160, availableCredits: 1160 })).toBe(1);
    expect(importBalanceShortfall({ estimatedCredits: 580, maxCredits: 0, availableCredits: 100 })).toBe(480);
  });
});

describe("rebuild hold view", () => {
  it("keeps the old two rows when the server does not report a hold yet", () => {
    expect(rebuildHoldView(job({ memoryActualCredits: 100 }))).toEqual({ kind: "legacy" });
    expect(rebuildHoldView(job({ memoryActualCredits: 0 }))).toEqual({ kind: "legacy" });
  });
  it("says the cap will be held while queued, never that it already is", () => {
    expect(rebuildHoldView(job({ status: "memory_pending", memoryHeldCredits: 0 }))).toEqual({ kind: "pending", maxCredits: 1160 });
  });
  it("keeps the old rows for a resumed rebuild in the queue, which holds only what is left of the cap", () => {
    expect(rebuildHoldView(job({ status: "memory_pending", memoryHeldCredits: 0, memoryActualCredits: 300 }))).toEqual({ kind: "legacy" });
  });
  it("shows what is still held while running", () => {
    expect(rebuildHoldView(job({ memoryHeldCredits: 860, memoryActualCredits: 300 })))
      .toEqual({ kind: "held", held: 860, actual: 300, maxCredits: 1160 });
  });
  it("switches to the cap message once the hold is used up", () => {
    expect(rebuildHoldView(job({ memoryHeldCredits: 0, memoryActualCredits: 1160 }))).toEqual({ kind: "atCap", maxCredits: 1160 });
  });
  it("calls a rebuild free only when the server says so", () => {
    expect(rebuildHoldView(job({ memoryHeldCredits: 0, memoryActualCredits: 0, memoryWaived: true }))).toEqual({ kind: "waived" });
    expect(rebuildHoldView(job({ status: "memory_pending", memoryHeldCredits: 0, memoryWaived: true }))).toEqual({ kind: "waived" });
    // An older rebuild that has not settled its first section looks the same without the flag.
    expect(rebuildHoldView(job({ memoryHeldCredits: 0, memoryActualCredits: 0 }))).toEqual({ kind: "legacy" });
  });
  it("falls back for a rebuild that started before holds existed", () => {
    expect(rebuildHoldView(job({ memoryHeldCredits: 0, memoryActualCredits: 300 }))).toEqual({ kind: "legacy" });
  });
});

describe("completed import settlement", () => {
  const ready = (o: Partial<ImportJob>) => job({ status: "ready", memoryCompletedSegments: 10, ...o });
  it("shows nothing for a short import without memory", () => {
    expect(importSettlement(ready({ memoryTotalSegments: 0 }))).toEqual({ kind: "none" });
  });
  it("shows the unused part of the cap for an import that held it", () => {
    expect(importSettlement(ready({ memoryActualCredits: 610, memoryRefundedCredits: 550 })))
      .toEqual({ kind: "refund", maxCredits: 1160, actual: 610, refunded: 550 });
    // Resumed twice: the server sums both releases (860 + 360); the cap only had 360 unused.
    expect(importSettlement(ready({ memoryActualCredits: 800, memoryRefundedCredits: 1220 })))
      .toEqual({ kind: "refund", maxCredits: 1160, actual: 800, refunded: 360 });
  });
  it("says the excess was covered when the cap was used up", () => {
    expect(importSettlement(ready({ memoryActualCredits: 1160, memoryRefundedCredits: 0 })))
      .toEqual({ kind: "atCap", maxCredits: 1160, actual: 1160 });
  });
  it("calls a finished import free only when the server says so", () => {
    expect(importSettlement(ready({ memoryActualCredits: 0, memoryWaived: true }))).toEqual({ kind: "waived" });
    expect(importSettlement(ready({ memoryActualCredits: 0 }))).toEqual({ kind: "actualOnly", actual: 0 });
  });
  it("returns the whole cap when a held rebuild ended up costing nothing", () => {
    expect(importSettlement(ready({ memoryActualCredits: 0, memoryRefundedCredits: 1160 })))
      .toEqual({ kind: "refund", maxCredits: 1160, actual: 0, refunded: 1160 });
  });
  it("shows only the actual cost for an import finished before holds existed", () => {
    expect(importSettlement(ready({ memoryActualCredits: 610 }))).toEqual({ kind: "actualOnly", actual: 610 });
    expect(importSettlement(ready({ memoryActualCredits: 610, memoryMaxCredits: 0 }))).toEqual({ kind: "actualOnly", actual: 610 });
  });
});

describe("recent chat hold line", () => {
  const chat = (o: Partial<ConversationSummary>) => ({ provider: "arkolink", conversationId: "c", conversationRoleId: "r", conversationTitle: null, roleName: "", roleAvatar: "", ...o }) as ConversationSummary;
  it("only shows a hold for a running rebuild that still holds credits", () => {
    expect(conversationHeldCredits(chat({ memoryRebuildStatus: "running", memoryHeldCredits: 860 }))).toBe(860);
    expect(conversationHeldCredits(chat({ memoryRebuildStatus: "running", memoryHeldCredits: 0 }))).toBe(0);
    expect(conversationHeldCredits(chat({ memoryRebuildStatus: "running" }))).toBe(0);
    expect(conversationHeldCredits(chat({ memoryRebuildStatus: "pending", memoryHeldCredits: 860 }))).toBe(0);
    expect(conversationHeldCredits(chat({}))).toBe(0);
  });
});

describe("commitConfirmKeys", () => {
  it("asks to hold the cap unless the server marks the import waived", () => {
    expect(commitConfirmKeys(job({}))).toEqual({ title: "importChat.confirm.title", body: "importChat.confirm.body", submit: "importChat.confirm.submit" });
    expect(commitConfirmKeys(job({ memoryWaived: true }))).toEqual({ title: "importChat.confirm.waivedTitle", body: "importChat.confirm.waivedBody", submit: "importChat.confirm.waivedSubmit" });
  });
});

describe("stoppedSentences", () => {
  const say = (over: object) => stoppedSentences(job({ memoryCompletedMessages: 480, memoryTotalMessages: 1200, ...over })).map(k => k.replace("importChat.failed.", ""));
  it("says what is kept, then why it stopped, and mentions returned credits only when some came back", () => {
    expect(say({ errorCode: "memory_full", memoryRefundedCredits: 300 })).toEqual(["saved", "refunded"]);
    expect(say({ errorCode: "memory_full", memoryRefundedCredits: 0 })).toEqual(["saved"]);
    expect(say({ errorCode: "insufficient_balance" })).toEqual(["saved", "reasonBalance"]);
    expect(say({ errorCode: "refusal" })).toEqual(say({ errorCode: "upstream_refused" }));
    expect(say({ errorCode: "model_unavailable" })).toEqual(["saved", "reasonService"]);
    expect(say({ errorCode: "credit_cap_exceeded" })).toEqual(["saved", "reasonCap"]);
  });
  it("does not invent a count when nothing was organised or the server gives none", () => {
    expect(say({ memoryCompletedMessages: 0 })).toEqual(["savedNone"]);
    expect(say({ memoryTotalMessages: undefined })).toEqual(["savedNone"]);
  });
  it("sends the player to the team when going on cannot help", () => {
    expect(say({ errorCode: "memory_full", memoryResumable: false, memoryRefundedCredits: 300 })).toEqual(["reasonStuck", "saved", "refunded", "contactHint"]);
    expect(say({ errorCode: "memory_full", memoryResumable: true })).toEqual(["saved"]);
  });
});

describe("hold wording in every locale", () => {
  const locales = ["zh-Hant", "zh-Hans", "en", "ja", "ko"] as const;
  const dicts = { "zh-Hant": zhHant, "zh-Hans": zhHans, en, ja, ko } as Record<string, Record<string, string>>;
  const vars = (text: string) => [...new Set(text.match(/\{\w+\}/g) ?? [])].sort();
  const keys = [
    "importChat.quote.pricingNote", "importChat.quote.insufficientBody",
    "importChat.confirm.title", "importChat.confirm.body", "importChat.confirm.submit",
    "importChat.confirm.waivedTitle", "importChat.confirm.waivedBody", "importChat.confirm.waivedSubmit",
    "importChat.rebuild.heldLabel", "importChat.rebuild.heldValue", "importChat.rebuild.usedLabel", "importChat.rebuild.usedAtCap",
    "importChat.rebuild.pendingHoldNote", "importChat.rebuild.holdNote", "importChat.rebuild.atCapNote",
    "importChat.rebuild.waivedLabel", "importChat.rebuild.waivedValue", "importChat.rebuild.waivedNote",
    "importChat.done.summaryWithMemory", "importChat.done.partSkipped", "importChat.done.actualLabel", "importChat.done.actualValue",
    "importChat.done.refundLabel", "importChat.done.refundValue", "importChat.done.capSettleLabel", "importChat.done.capSettleValue",
    "library.rebuild.heldNote",
    ...["saved", "savedNone", "reasonBalance", "reasonRefusal", "reasonService", "reasonCap", "reasonStuck", "refunded", "contactHint", "contact", "holdNote", "resume", "resuming"].map(k => `importChat.failed.${k}`),
    ...["failedSub", "failedBalanceSub", "failedCapSub"].flatMap(k => [`library.rebuild.${k}`, `library.rebuild.${k}NoCount`]),
    "importChat.tooLong.title", "importChat.tooLong.body", "importChat.quote.changed", "importChat.parse.body",
  ];
  it("has every hold message with the same placeholders as the source language", () => {
    for (const key of keys) {
      const source = vars(dicts["zh-Hant"][key] ?? "");
      for (const code of locales) {
        expect(dicts[code][key], `${code} ${key}`).toBeTruthy();
        expect(vars(dicts[code][key]), `${code} ${key}`).toEqual(source);
      }
    }
    expect(vars(dicts["zh-Hant"]["importChat.quote.insufficientBody"])).toEqual(["{balance}", "{shortfall}"]);
  });
  it("never names the model, sections or context capacity anywhere in the import flow", () => {
    const banned = { "zh-Hant": /模型|線路|章|段記憶|容量|DeepSeek/, "zh-Hans": /模型|线路|章|段记忆|容量|DeepSeek/, en: /\bmodel|\blane|chapter|section|capacity|DeepSeek/i, ja: /モデル|回線|章|セクション|容量|DeepSeek/, ko: /모델|회선|장으로|챕터|구간|용량|DeepSeek/ };
    for (const code of locales) for (const [key, value] of Object.entries(dicts[code]))
      if (/^(importChat|library\.rebuild)\./.test(key)) expect(value, `${code} ${key}`).not.toMatch(banned[code]);
  });
  it("never mentions holding or charging in the waived confirmation", () => {
    for (const code of locales) {
      const text = ["waivedTitle", "waivedBody", "waivedSubmit"].map((k) => dicts[code][`importChat.confirm.${k}`]).join(" ");
      expect(text, code).not.toMatch(/先預扣|先预扣|預扣上限|预扣上限|扣點|扣点|cap is held|hold cap|を仮押さえし|仮押さえして|예치되며|예치 후|\{maxCredits\}|\{credits\}/i);
    }
  });
  it("no longer says the rebuild stops at the cap or that credits are not returned", () => {
    for (const code of locales) {
      const text = dicts[code]["importChat.quote.pricingNote"] + dicts[code]["importChat.confirm.body"];
      expect(text, code).not.toMatch(/不予退還|不予退还|自動停止|自动停止|non-refundable|stops automatically|返還不可|自動停止し|환불 불가|자동 중단/);
    }
  });
});

it.each(["zh-Hant", "zh-Hans", "en", "ja", "ko"] as const)("names this site in the unsupported file message in %s", async (locale) => {
  await loadLocale(locale);
  const text = mapImportErrorMessage("unsupported_format", undefined, false, (key, params) => i18n.global.t(key, params ?? {}, { locale }));
  expect(text).toContain("MMD");
  expect(text).toContain(siteName(locale));
  expect(text).not.toContain("{");
});
