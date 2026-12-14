import { createExecutionContext, env, waitOnExecutionContext } from "cloudflare:test";
import { expect, it } from "vitest";
import { upsertCard } from "../src/cards";
import worker from "../src/index";
import { gamesGate, resetDb, role } from "./helpers";

it.each([false, true])("keeps game and main boards isolated when game is warmed first: %s", async initialGame => {
  await resetDb();
  await gamesGate("on");
  await upsertCard(env.DB, role({ roleId: "game-phaser", name: "Phaser game" }), 101, { status: "approved" });
  await upsertCard(env.DB, role({ roleId: "game-three", name: "Three game" }), 102, { status: "approved" });
  await upsertCard(env.DB, role({ roleId: "game-main", name: "Main card" }), 103, { status: "approved" });
  for (const engine of ["phaser", "three"]) {
    await env.DB.prepare("UPDATE cards SET is_game=1,game_engine=? WHERE source_role_id=?").bind(engine, "game-" + engine).run();
  }
  const bindings = { ...env, PUBLIC_LIST_RESPONSE_CACHE_TTL_SECONDS: "180" };
  const list = async (params = "") => {
    const ctx = createExecutionContext();
    const response = await worker.fetch(new Request(`https://game-board-${initialGame}.test/v1/cards?zone=all&sort=new&lang=en${params}`), bindings, ctx);
    await waitOnExecutionContext(ctx);
    expect(response.status).toBe(200);
    return { layer: response.headers.get("X-Cache-Layer"), body: await response.json<{
      items: { id: string; name: string; isGame: boolean }[];
      nextCursor?: string;
    }>() };
  };
  const lists = initialGame ? ["&game=1", ""] : ["", "&game=1"];
  for (const query of lists) {
    const wanted = query ? ["Three game", "Phaser game"] : ["Main card", "Three game", "Phaser game"];
    const first = await list(query);
    const second = await list(query);
    expect(first.body.items.map(item => item.name)).toEqual(wanted);
    expect(second.body.items.map(item => item.name)).toEqual(wanted);
    expect(second.layer).toBe("edge");
  }
  const games = (await list("&game=1")).body.items;
  expect(games.every(item => item.isGame)).toBe(true);
  expect(games.some(item => "gameEngine" in item)).toBe(false);
  for (const engine of ["phaser", "three", "unknown"]) {
    const filtered = await list(`&game=1&engine=${engine}`);
    expect(filtered.body.items).toEqual(games);
    expect(filtered.layer).toBe("edge");
  }
  expect((await list("&engine=phaser")).body.items).toEqual((await list()).body.items);

  const firstPage = (await list("&game=1&limit=1&engine=three")).body;
  expect(firstPage.items).toEqual(games.slice(0, 1));
  expect(firstPage.nextCursor).toBeTruthy();
  const secondPage = (await list(`&game=1&limit=1&offset=1&cursor=${firstPage.nextCursor}&engine=unknown`)).body;
  expect(secondPage.items).toEqual(games.slice(1));

  const detailCtx = createExecutionContext();
  const detail = await worker.fetch(new Request(`https://game-board-${initialGame}.test/v1/cards/${games[0]!.id}?view=0`), bindings, detailCtx);
  await waitOnExecutionContext(detailCtx);
  expect(detail.status).toBe(200);
  const card = await detail.json();
  expect(card).toMatchObject({ isGame: true });
  expect(card).not.toHaveProperty("gameEngine");
});

it("forms the game candidate set before limit and offset even when games are sparse", async () => {
  await resetDb();
  await gamesGate("on");
  await env.DB.prepare(`WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<250)
    INSERT INTO cards(id,provider,source_role_id,zone,author_num_id,author_name,status,registered_at,last_synced_at,heat,is_game,game_engine)
    SELECT 600000+i,'arkolink','candidate-'||i,'zh',8100,'Fixture','approved',i,0,i,
    CASE WHEN i<=2 THEN 1 ELSE 0 END,CASE WHEN i=1 THEN 'phaser' WHEN i=2 THEN 'three' END FROM n`).run();
  const { publicCandidates } = await import("../src/work-pagination");
  const result = await publicCandidates(env, { gameOnly: true, sort: "hot",
    limit: 1, offset: 0, allowNsfw: false }, 0);
  expect(result.ids).toEqual(["600002", "600001"]);
  expect(result.more).toBe(false);
});
