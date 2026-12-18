import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import { DISCOVERY_LOCK_BITS, LOCKABLE_TAGS } from "../shared/tag-catalog";
import { resetDb } from "./helpers";

const insert = (id: number, tags: unknown) => env.DB.prepare(
  "INSERT INTO cards(id,source_role_id,author_num_id,author_name,names,summaries,tags,registered_at,last_synced_at,status,provider) VALUES (?,?,1,'A','{}','{}',?,0,0,'approved','arkolink')",
).bind(id < 100_000 ? 200_000 + id : id, "lock-" + id, typeof tags === "string" ? tags : JSON.stringify(tags));
const mask = async (id: number) => (await env.DB.prepare("SELECT discovery_locks AS m FROM cards WHERE id=?").bind(id < 100_000 ? 200_000 + id : id).first<{ m: number }>())!.m;

/** The clause the mask replaced: expand each card's tags and match the catalog names. */
function expandedClause(keys: readonly string[]) {
  const names = new Set(LOCKABLE_TAGS.filter(entry => keys.includes(entry.key))
    .flatMap(entry => [entry.key, ...Object.values(entry.names)].map(name => name.toLowerCase())));
  if (!names.size) return "1";
  return `NOT EXISTS (SELECT 1 FROM json_each(c.tags) WHERE trim(value) COLLATE NOCASE IN (${[...names].map(n => `'${n}'`).join(",")}))`;
}
const maskClause = (keys: readonly string[]) => {
  const bits = keys.reduce((all, key) => all | DISCOVERY_LOCK_BITS[key]!, 0);
  return bits ? `(c.discovery_locks & ${bits})=0` : "1";
};

describe("cards.discovery_locks", () => {
  beforeEach(async () => { await resetDb(); });

  it("gives every lockable catalog tag its own bit", () => {
    const bits = LOCKABLE_TAGS.map(entry => DISCOVERY_LOCK_BITS[entry.key]);
    expect(bits.every(bit => Number.isInteger(bit) && bit! > 0 && (bit! & (bit! - 1)) === 0)).toBe(true);
    expect(new Set(bits).size).toBe(LOCKABLE_TAGS.length);
    expect(Object.keys(DISCOVERY_LOCK_BITS).sort()).toEqual(LOCKABLE_TAGS.map(entry => entry.key).sort());
  });

  // Fails when the catalog gains a lockable tag or a new name without a migration that re-derives the triggers.
  it("sets the key's bit on insert for every catalog name, trimmed and in any ASCII case", async () => {
    let id = 900_000;
    for (const entry of LOCKABLE_TAGS) {
      for (const name of new Set([entry.key, ...Object.values(entry.names)])) {
        for (const written of [name, ` ${name.toUpperCase()} `, name.toLowerCase()]) {
          await insert(++id, ["劇情", written]).run();
          expect(await mask(id), `${entry.key}: ${JSON.stringify(written)}`).toBe(DISCOVERY_LOCK_BITS[entry.key]);
        }
      }
    }
  });

  it("combines bits, ignores near misses and follows later tag edits", async () => {
    await insert(1, ["r18g", "하드코어"]).run();
    await insert(2, ["R18G-lite", "hardcore fan", "重口"]).run();
    await insert(3, []).run();
    await insert(4, { a: "Hardcore" }).run();
    expect([await mask(1), await mask(2), await mask(3), await mask(4)]).toEqual([3, 0, 0, 2]);
    await env.DB.prepare("UPDATE cards SET tags=? WHERE id=200001").bind(JSON.stringify(["ハード"])).run();
    await env.DB.prepare("UPDATE cards SET tags=? WHERE id=200003").bind(JSON.stringify(["R18G"])).run();
    await env.DB.prepare("UPDATE cards SET tags=? WHERE id=200002").bind(JSON.stringify(["劇情"])).run();
    expect([await mask(1), await mask(2), await mask(3)]).toEqual([2, 0, 1]);
  });

  it("selects the same cards as the expanded-tags clause for every unlock combination", async () => {
    const fixtures: unknown[][] = [["劇情"], ["R18G"], [" r18g "], ["重口味"], ["Hardcore", "劇情"], ["ハード"], ["하드코어"],
      ["r18g", "HARDCORE"], ["蘿莉"], ["R18"], []];
    for (const [index, tags] of fixtures.entries()) await insert(800_000 + index, tags).run();
    const keySets = [[], ["r18g"], ["hardcore"], ["r18g", "hardcore"]];
    for (const keys of keySets) {
      const pick = async (clause: string) => (await env.DB.prepare(`SELECT id FROM cards c WHERE ${clause} ORDER BY id`).all<{ id: number }>()).results.map(r => r.id);
      expect(await pick(maskClause(keys)), keys.join("+") || "none").toEqual(await pick(expandedClause(keys)));
    }
  });

  // A moderation tag override replaces cards.tags inside the same statement; the bits must follow the final tags in either trigger order.
  for (const order of ["as migrated", "moderation triggers recreated last"]) {
    it(`follows a moderation tag override on insert and sync (${order})`, async () => {
      if (order !== "as migrated") {
        const triggers = (await env.DB.prepare("SELECT name, sql FROM sqlite_schema WHERE type='trigger' AND name IN ('moderation_registration','moderation_tag_projection')").all<{ name: string; sql: string }>()).results;
        expect(triggers).toHaveLength(2);
        for (const trigger of triggers) await env.DB.batch([env.DB.prepare(`DROP TRIGGER ${trigger.name}`), env.DB.prepare(trigger.sql)]);
      }
      await env.DB.prepare("INSERT INTO moderation_state(provider,source_role_id,tags_override) VALUES ('arkolink','lock-1',?)").bind(JSON.stringify(["R18G"])).run();
      await insert(1, ["story"]).run();
      expect(await mask(1)).toBe(1);
      await env.DB.prepare("UPDATE cards SET tags=? WHERE id=200001").bind(JSON.stringify(["story", "more"])).run();
      expect(await mask(1)).toBe(1);
      await env.DB.prepare("UPDATE moderation_state SET tags_override=NULL WHERE source_role_id='lock-1'").run();
      await env.DB.prepare("UPDATE cards SET tags=? WHERE id=200001").bind(JSON.stringify(["劇情"])).run();
      expect(await mask(1)).toBe(0);
    });
  }

  it("backfills existing cards from the same match", async () => {
    await insert(1, ["R18G"]).run();
    await insert(2, [" hardcore ", "r18g"]).run();
    await insert(3, ["劇情"]).run();
    await env.DB.prepare("UPDATE cards SET discovery_locks=0").run();
    const backfill = (env.TEST_MIGRATIONS as { name: string; queries: string[] }[]).find(m => m.name.startsWith("0231_"))!;
    for (const query of backfill.queries) await env.DB.prepare(query).run();
    expect([await mask(1), await mask(2), await mask(3)]).toEqual([1, 3, 0]);
  });
});
