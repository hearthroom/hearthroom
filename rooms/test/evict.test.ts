/** 同一套一致性測試，每一步之後都把房間從記憶體趕出去。自己一個檔案：測試工具的請求會越跑越慢，兩輪放在一起，後面的會逾時。 */
import { describe, expect, it } from "vitest";
import { roomConformance } from "../../stage/src/common/__tests__/room-conformance";
import { harness } from "./harness";

roomConformance({ describe, expect, it } as never, "Durable Object，每一步之後都從記憶體趕出去", () => harness(true));
