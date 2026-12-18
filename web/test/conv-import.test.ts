import { describe, expect, it } from "vitest";
import {
  MAX_IMPORT_MESSAGES,
  estimateRemainingSeconds,
  formatRebuildDuration,
  isRetryableFailedJob,
  mapImportErrorMessage,
  rebuildPercent,
  type ImportJob,
} from "../src/lib/conv-import";

const fakeT = (key: string, params?: Record<string, unknown>) =>
  params ? `${key}:${JSON.stringify(params)}` : key;

function makeJob(overrides: Partial<ImportJob> = {}): ImportJob {
  return {
    importId: "job-1",
    roleId: "role-1",
    status: "ready_for_preview",
    vendor: "mmd",
    format: "mmd-chat-export-v1",
    filename: "chat.txt",
    declaredBytes: 1024,
    uploadedBytes: 1024,
    chunkSize: 4 * 1024 * 1024,
    expectedParts: 1,
    uploadedParts: [0],
    totalMessages: 50,
    committedMessages: 50,
    memoryModel: "official-deepseek-v4.1-flash",
    memoryEstimatedCredits: 20,
    memoryMaxCredits: 40,
    memoryActualCredits: 0,
    memoryTotalSegments: 10,
    memoryCompletedSegments: 0,
    memoryFailedSegments: 0,
    rawDeleted: false,
    canonicalDeleted: false,
    expiresAt: new Date().toISOString(),
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    ...overrides,
  };
}

describe("conv-import helpers", () => {
  it("matches backend default max message ceiling (200,000)", () => {
    expect(MAX_IMPORT_MESSAGES).toBe(200_000);
  });

  it("formats rebuild durations across seconds, minutes, and hours", () => {
    expect(formatRebuildDuration(45, fakeT)).toBe("importChat.quote.timeUnderMin");
    expect(formatRebuildDuration(180, fakeT)).toBe('importChat.quote.timeMinutes:{"minutes":3}');
    expect(formatRebuildDuration(4500, fakeT)).toBe('importChat.quote.timeHoursMinutes:{"hours":1,"minutes":15}');
  });

  it("maps error codes cleanly without leaking raw snake_case codes and appends line hint", () => {
    const withLine = mapImportErrorMessage("invalid_utf8", 42, false, fakeT);
    expect(withLine).toContain("importChat.error.invalidEncoding");
    expect(withLine).toContain('importChat.error.lineHint:{"line":42}');

    expect(mapImportErrorMessage("file_too_large", 0, false, fakeT)).toContain("importChat.error.fileTooLarge");
    expect(mapImportErrorMessage("conversation_limit_reached", 0, true, fakeT)).toContain("importChat.error.saveLimitReached");
    expect(mapImportErrorMessage("storage_read_failed", 0, true, fakeT)).toBe("importChat.error.transientRetryable");
    expect(mapImportErrorMessage("storage_read_failed", 0, false, fakeT)).toBe("importChat.error.failedReselect");
  });

  it("distinguishes retryable failed jobs and blocks retrying credit_cap_exceeded", () => {
    expect(isRetryableFailedJob(makeJob({ status: "memory_failed", errorCode: "insufficient_balance" }))).toBe(true);
    expect(isRetryableFailedJob(makeJob({ status: "memory_failed", errorCode: "credit_cap_exceeded" }))).toBe(false);
    expect(isRetryableFailedJob(makeJob({ status: "failed", errorCode: "invalid_utf8", rawDeleted: false }))).toBe(false);
    expect(isRetryableFailedJob(makeJob({ status: "failed", errorCode: "storage_read_failed", rawDeleted: false }))).toBe(true);
    expect(isRetryableFailedJob(makeJob({ status: "failed", errorCode: "storage_read_failed", rawDeleted: true, canonicalDeleted: true }))).toBe(false);
  });

  it("computes bounded rebuild percentages and remaining ETA", () => {
    expect(rebuildPercent(0, 0)).toBe(0);
    expect(rebuildPercent(5, 10)).toBe(50);
    expect(rebuildPercent(12, 10)).toBe(100);
    const eta = estimateRemainingSeconds(makeJob({
      memoryTotalSegments: 10,
      memoryCompletedSegments: 5,
      preview: {
        vendor: "mmd",
        format: "mmd-chat-export-v1",
        messageCount: 50,
        userCount: 25,
        assistantCount: 25,
        stateSnapshotCount: 0,
        totalDiagnostics: 0,
        estimatedChapters: 8,
        estimatedTokens: 10000,
        estimatedCredits: 20,
        maxCredits: 40,
        estimatedSeconds: 200,
      },
    }));
    expect(eta).toBe(100);
  });
});
