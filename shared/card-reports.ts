export const CARD_REPORT_REASONS = ["tags", "copying", "rating", "cover", "politics", "other", "minor"] as const;
export type CardReportReason = typeof CARD_REPORT_REASONS[number];
export type CardReportResult = "upheld" | "dismissed";

export function isCardReportReason(value: unknown): value is CardReportReason {
  return typeof value === "string" && (CARD_REPORT_REASONS as readonly string[]).includes(value);
}
