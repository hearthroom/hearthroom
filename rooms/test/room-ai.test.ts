/** 房間共同 AI 的同一套一致性測試，跑在真的 Durable Object 上；跟計費伺服器往來的每一則都照契約驗。 */
import { describe, expect, it } from "vitest";
import { roomAiConformance } from "../../stage/src/common/__tests__/room-ai-conformance";
import { harness } from "./harness";

roomAiConformance({ describe, expect, it } as never, "Durable Object", ((ai: never, ask: never) => {
  const rooms = harness(false, ai, ask);
  return { ...rooms, async settle() { await rooms.settle(); expect(rooms.billing?.problems ?? []).toEqual([]); } };
}) as never);
