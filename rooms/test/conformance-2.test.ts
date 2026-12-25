/** 同一套一致性測試的第 2 份（共兩份），跑在真的 Durable Object 上。 */
import { describe, expect, it } from "vitest";
import { roomConformance } from "../../stage/src/common/__tests__/room-conformance";
import { harness, part } from "./harness";

roomConformance(part(1, 2, { describe, expect, it }) as never, "Durable Object", () => harness());
