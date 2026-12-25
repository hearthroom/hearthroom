/** 同一套一致性測試的第 1 份（共三份），每一步之後都把房間從記憶體趕出去。 */
import { describe, expect, it } from "vitest";
import { roomConformance } from "../../stage/src/common/__tests__/room-conformance";
import { harness, part } from "./harness";

roomConformance(part(0, 3, { describe, expect, it }) as never, "Durable Object，每一步之後都從記憶體趕出去", () => harness(true));
