/**
 * 假的對話匯入端點，掛在 mock-upstream（:8899）上，給本機開發與 QA 走查匯入頁與最近對話列的計費狀態用。
 * 形狀照 web/src/lib/conv-import.ts 的 ImportJob 與 docs/integration-openapi.json 的 ConversationImportJob；那邊改了這裡跟著改。
 *
 * 每個情境是一筆固定的匯入，id 為 imp-<情境>，對話 id 為 conv-<情境>，掛在自己的卡 importRoleFor(情境)（UUID，網頁不必登錄卡片也能開）：
 *   http://localhost:8850/cards/<importRoleFor(情境)>/import?job=imp-<情境>      （GET /__imports/roles 列出每個情境的卡片 UUID）
 *
 *   quote-short   預覽：預估 580、上限 1,160、可用 700（餘額未達上限，差 460）
 *   quote-ok      預覽：可用 5,000，可以送出（按主按鈕看預扣確認彈窗；確認後轉為 pending）
 *   quote-waived  預覽：免收批（可用 0 也能送出，說明改為免收）
 *   quote-race    預覽時夠，送出前積分被花掉：確認後伺服器回 402，重讀預覽變成可用 700、未達上限
 *   pending       排隊中，尚未預扣
 *   held          重建中，已用 300、預扣中 860
 *   atcap         重建中，已用滿上限 1,160，預扣用完
 *   waived-pending 排隊中，免收批
 *   waived        重建中，免收批（不預扣、不收費）
 *   unsettled     重建中，預扣制度前開始、還沒結算第一段（沒預扣、沒花費、不是免收）
 *   legacy        重建中，伺服器沒帶預扣欄位（舊版伺服器）
 *   done-refund   完成：實際 610、退回 550
 *   done-atcap    完成：實際 1,160、退回 0（超出由平台吸收）
 *   done-waived   完成：免收批，實際 0
 *   done-resumed  完成：中斷後續建過，實際 800、伺服器加總的退回 1,220（畫面只顯示上限沒用到的 360）
 *   done-legacy   完成：預扣制度前完成的舊單（只顯示實際消耗）
 *   failed-cap    中斷：舊資料的達上限（credit_cap_exceeded）
 *   resumed-pending 中斷後按繼續重建、排隊中（已扣 300，續建只扣住剩下的上限，畫面走舊列）
 *
 * 最近對話列：一張卡只存一筆對話。用 PUT /v1/me/conversations（經 Worker）存 { roleId: importRoleFor(情境), conversationId: "conv-<情境>" }，
 * Worker 讀 /open/v1/conversation/owned 時帶回重建欄位。
 * /__imports/reset 把 quote-ok 送出後的狀態還原。
 */
export const IMPORT_ROLE = "6f1c2a3b-4d5e-4f60-8a71-92b3c4d5e6f7";

const base = {
  roleId: IMPORT_ROLE, vendor: "mmd", format: "mmd-chat-export-v1", filename: "chat-export.txt",
  declaredBytes: 482_113, uploadedBytes: 482_113, chunkSize: 4 * 1024 * 1024, expectedParts: 1, uploadedParts: [0],
  totalMessages: 1_520, committedMessages: 1_520, memoryModel: "official-deepseek-v4.1-flash",
  memoryEstimatedCredits: 580, memoryMaxCredits: 1_160, memoryActualCredits: 0,
  memoryTotalSegments: 10, memoryCompletedSegments: 0, memoryFailedSegments: 0,
  rawDeleted: true, canonicalDeleted: false,
};
const preview = (availableCredits) => ({
  vendor: "mmd", format: "mmd-chat-export-v1", title: "雪夜的燈塔", characterName: "艾琳",
  messageCount: 1_520, userCount: 760, assistantCount: 760, stateSnapshotCount: 0, totalDiagnostics: 0,
  entities: [{ id: "u", role: "user", name: "旅人" }, { id: "a", role: "assistant", name: "艾琳" }],
  estimatedChapters: 10, estimatedTokens: 420_000, memoryModel: "official-deepseek-v4.1-flash",
  estimatedCredits: 580, maxCredits: 1_160, estimatedSeconds: 900,
  availableCredits, sufficientBalance: availableCredits >= 1_160,
});
const running = { status: "memory_running", memoryHeldCredits: 0 };
const SCENARIOS = {
  "quote-short": { status: "ready_for_preview", rawDeleted: false, committedMessages: 0, memoryTotalSegments: 0, preview: preview(700) },
  "quote-ok": { status: "ready_for_preview", rawDeleted: false, committedMessages: 0, memoryTotalSegments: 0, preview: preview(5_000) },
  "quote-waived": { status: "ready_for_preview", rawDeleted: false, committedMessages: 0, memoryTotalSegments: 0, memoryWaived: true, preview: { ...preview(0), sufficientBalance: true } },
  "quote-race": { status: "ready_for_preview", rawDeleted: false, committedMessages: 0, memoryTotalSegments: 0, preview: preview(5_000) },
  pending: { status: "memory_pending", memoryHeldCredits: 0 },
  "resumed-pending": { status: "memory_pending", memoryHeldCredits: 0, memoryActualCredits: 300, memoryCompletedSegments: 3 },
  "waived-pending": { status: "memory_pending", memoryHeldCredits: 0, memoryWaived: true },
  "retry-wait": { ...running, memoryWaitReason: "retry", memoryCompletedMessages: 480, memoryTotalMessages: 1_520, memoryActualCredits: 300, memoryHeldCredits: 860, memoryCompletedSegments: 3 },
  held: { ...running, memoryActualCredits: 300, memoryHeldCredits: 860, memoryCompletedSegments: 3 },
  atcap: { ...running, memoryActualCredits: 1_160, memoryCompletedSegments: 8 },
  waived: { ...running, memoryCompletedSegments: 4, memoryWaived: true },
  unsettled: { ...running },
  legacy: { status: "memory_running", memoryActualCredits: 300, memoryCompletedSegments: 3 },
  "done-refund": { status: "ready", memoryActualCredits: 610, memoryRefundedCredits: 550, memoryCompletedSegments: 10, memoryHeldCredits: 0 },
  "done-atcap": { status: "ready", memoryActualCredits: 1_160, memoryRefundedCredits: 0, memoryCompletedSegments: 10, memoryHeldCredits: 0 },
  "done-waived": { status: "ready", memoryCompletedSegments: 10, memoryHeldCredits: 0, memoryWaived: true },
  "done-resumed": { status: "ready", memoryActualCredits: 800, memoryRefundedCredits: 1_220, memoryCompletedSegments: 10, memoryHeldCredits: 0 },
  "done-legacy": { status: "ready", memoryActualCredits: 610, memoryCompletedSegments: 10 },
  "failed-cap": { status: "memory_failed", errorCode: "credit_cap_exceeded", memoryActualCredits: 1_160, memoryCompletedSegments: 7 },
};
const overrides = new Map();
const stamp = new Date().toISOString();
function job(name) {
  const s = { ...SCENARIOS[name], ...overrides.get(name) };
  return { importId: `imp-${name}`, ...base, roleId: importRoleFor(name), ...s, ...(s.status.startsWith("memory_") || s.status === "ready" ? { conversationId: `conv-${name}` } : {}),
    expiresAt: new Date(Date.now() + 2 * 86400e3).toISOString(), createdAt: stamp, updatedAt: new Date().toISOString() };
}
/** 每個情境一張卡：UUID 最後八位換成情境名的雜湊，加情境也不會讓其他情境的卡換號。 */
export const importRoleFor = (name) => {
  let h = 0x811c9dc5;
  for (const ch of name) h = Math.imul(h ^ ch.charCodeAt(0), 0x01000193) >>> 0;
  return IMPORT_ROLE.slice(0, -8) + h.toString(16).padStart(8, "0");
};
const rebuildStatus = { memory_pending: "pending", memory_running: "running", memory_failed: "failed" };

export function handleImports({ m, path, url, body, json, res }) {
  let mm;
  if (path === "/__imports/reset") { overrides.clear(); return json(res, 200, { ok: true }), true; }
  if (path === "/__imports/roles") return json(res, 200, Object.fromEntries(Object.keys(SCENARIOS).map((name) => [name, importRoleFor(name)]))), true;
  if (m === "GET" && path === "/open/v1/conversation/imports") {
    return json(res, 200, { imports: [] }), true;
  }
  if ((mm = path.match(/^\/open\/v1\/conversation\/imports\/imp-([a-z-]+)(\/[a-z]+)?$/))) {
    const name = mm[1], action = mm[2] ?? "";
    if (!SCENARIOS[name]) return json(res, 404, { error: "not_found", code: "not_found" }), true;
    if (m === "GET" && !action) return json(res, 200, job(name)), true;
    if (m === "POST" && action === "/commit") {
      const pv = job(name).preview;
      if (name === "quote-race") overrides.set(name, { preview: preview(700) });
      if (name === "quote-race" || (pv && !pv.sufficientBalance)) return json(res, 402, { error: "insufficient_balance", code: "insufficient_balance" }), true;
      overrides.set(name, { status: "memory_pending", memoryHeldCredits: 0, committedMessages: base.totalMessages, memoryTotalSegments: 10, ...(body?.title ? { title: body.title } : {}) });
      return json(res, 200, job(name)), true;
    }
    return json(res, 409, { error: "import_state_conflict", code: "import_state_conflict" }), true;
  }
  if (m === "GET" && path === "/open/v1/conversation/owned") {
    const cid = url.searchParams.get("conversationId") || "";
    const name = cid.startsWith("conv-") ? cid.slice(5) : "";
    if (!SCENARIOS[name]) return false;
    const j = job(name), status = rebuildStatus[j.status];
    return json(res, 200, {
      conversationId: cid, roleId: importRoleFor(name), title: `匯入：${name}`, roleName: "艾琳", canGenerate: j.status === "ready",
      ...(status ? {
        memoryRebuildStatus: status, importJobId: j.importId, memoryCompletedSegments: j.memoryCompletedSegments, memoryTotalSegments: j.memoryTotalSegments,
        memoryEstimatedSeconds: 540, memoryActualCredits: j.memoryActualCredits, memoryEstimatedCredits: j.memoryEstimatedCredits,
        ...(typeof j.memoryHeldCredits === "number" ? { memoryHeldCredits: j.memoryHeldCredits } : {}),
        ...(j.memoryWaitReason ? { memoryWaitReason: j.memoryWaitReason, memoryCompletedMessages: j.memoryCompletedMessages, memoryTotalMessages: j.memoryTotalMessages } : {}),
        ...(j.errorCode ? { memoryErrorCode: j.errorCode } : {}),
      } : {}),
    }), true;
  }
  return false;
}
