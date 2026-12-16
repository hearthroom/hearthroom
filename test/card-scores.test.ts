import { scoreGateway } from '../src/score-eligibility';
import { approveFixtureResponse } from "./hosted-fixture";
import { SELF, env } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ratingBody, bearer, identities, resetDb, restoreUpstream, rolesOnMainSite } from "./helpers";

// 評分：本站自己的資料，一位成員對一張卡一份 1–5 星，可以改、可以收回。
const AUTHOR = 10001;
const FAN = 20001;
const OTHER = 20002;

let cardId = "";
beforeEach(async () => {
  await resetDb();
  vi.spyOn(scoreGateway, 'read').mockResolvedValue({ eligible: true, turns: 6, credits: '0', requiredTurns: 6, paidTurns: 3, requiredCredits: '500' });
  identities({ "author-token": AUTHOR, fan: FAN, other: OTHER });
  rolesOnMainSite({ roleId: "role-1", authorNumId: AUTHOR });
  const res = await approveFixtureResponse(await SELF.fetch("https://c.test/v1/cards", {
    method: "POST", headers: { "Content-Type": "application/json", ...bearer("author-token") }, body: JSON.stringify({ operationId: crypto.randomUUID(), roleId: "role-1", ...ratingBody(false) }),
  }));
  cardId = ((await res.json()) as { id: string }).id;
});
afterEach(() => { vi.restoreAllMocks(); restoreUpstream(); });

const json = async (r: Response) => (await r.json()) as any;
const read = (token?: string) => SELF.fetch(`https://c.test/v1/cards/${cardId}/score`, { headers: token ? bearer(token) : {} });
const put = (token: string, score: unknown) =>
  SELF.fetch(`https://c.test/v1/cards/${cardId}/score`, { method: "PUT", headers: { "Content-Type": "application/json", ...bearer(token) }, body: JSON.stringify({ score }) });
const clear = (token: string) => SELF.fetch(`https://c.test/v1/cards/${cardId}/score`, { method: "DELETE", headers: bearer(token) });

describe("評分", () => {
  it("沒人評過：平均是 null、分布全 0、未達顯示門檻；訪客沒有自己的分數", async () => {
    const body = await json(await read());
    expect(body).toEqual({ average: null, count: 0, sufficient: false, histogram: [0, 0, 0, 0, 0], mine: null });
  });

  it("未滿 5 人 sufficient 為 false、滿 5 人為 true，但仍回原始分數與分布供作者檢視", async () => {
    for (let i = 1; i <= 4; i++) {
      const m = await env.DB.prepare("INSERT INTO members (id, handle, created_at) VALUES (?, ?, 0) RETURNING id").bind(`m-${i}`, `handle0${i}`).first<{ id: string }>();
      await env.DB.prepare("INSERT INTO card_scores (card_id, member_id, score, created_at, updated_at) VALUES (?, ?, ?, 0, 0)").bind(cardId, m!.id, i === 1 ? 2 : 3).run();
    }
    const four = await json(await read());
    expect(four).toMatchObject({ average: 2.8, count: 4, sufficient: false, histogram: [0, 1, 3, 0, 0] });

    expect((await put("fan", 5)).status).toBe(204);
    const five = await json(await read("fan"));
    expect(five).toMatchObject({ average: 3.2, count: 5, sufficient: true, histogram: [0, 1, 3, 0, 1], mine: 5 });
  });

  it("一人一份：再評一次是改分，不會多算一票；平均與分布跟著變", async () => {
    expect((await put("fan", 5)).status).toBe(204);
    expect((await put("other", 2)).status).toBe(204);
    expect((await put("fan", 4)).status).toBe(204);
    const body = await json(await read("fan"));
    expect(body).toMatchObject({ average: 3, count: 2, histogram: [0, 1, 0, 1, 0], mine: 4 });
    expect((await json(await read("other"))).mine).toBe(2);
  });

  it("收回評分", async () => {
    await put("fan", 5);
    expect((await clear("fan")).status).toBe(204);
    expect(await json(await read("fan"))).toMatchObject({ count: 0, mine: null });
  });

  it("只收 1–5 的整數；沒登入不能評；作者不能評自己的卡", async () => {
    for (const bad of [0, 6, 3.5, "5", null]) expect((await put("fan", bad)).status).toBe(400);
    expect((await put("", 5)).status).toBe(401);
    const own = await put("author-token", 5);
    expect(own.status).toBe(403);
    expect((await json(own)).error).toBe("own_card");
  });

  it("不在榜的卡沒有評分", async () => {
    await env.DB.prepare("UPDATE cards SET status = 'needs_review' WHERE id = ?").bind(cardId).run();
    expect((await read()).status).toBe(404);
    expect((await put("fan", 5)).status).toBe(404);
  });

  it("留言帶上留言者給這張卡的星數；沒評過的是 null", async () => {
    await put("fan", 4);
    for (const [token, content] of [["fan", "好玩"], ["other", "還沒評"]] as const) {
      await SELF.fetch(`https://c.test/v1/cards/${cardId}/comments`, { method: "POST", headers: { "Content-Type": "application/json", ...bearer(token) }, body: JSON.stringify({ content }) });
    }
    const list = await json(await SELF.fetch(`https://c.test/v1/cards/${cardId}/comments?page=1`, { headers: bearer("fan") }));
    const byContent = Object.fromEntries(list.comments.map((c: any) => [c.content, c.score]));
    expect(byContent).toEqual({ 好玩: 4, 還沒評: null });
  });
});

it('invalidates public score snapshots on membership changes and keeps mine private', async () => {
  expect((await put('fan',5)).status).toBe(204);
  const revision=()=>env.DB.prepare('SELECT score_revision FROM cards WHERE id=?').bind(cardId).first('score_revision');
  const before=await revision();
  expect(await json(await read('fan'))).toMatchObject({mine:5,count:1});
  expect(await json(await read())).toMatchObject({mine:null,count:1});
  await env.DB.prepare("UPDATE members SET account_class='test',test_generation=1 WHERE id IN (SELECT member_id FROM card_scores WHERE card_id=?)").bind(cardId).run();
  expect(await revision()).not.toBe(before);
  expect(await json(await read())).toMatchObject({mine:null,count:0});
});
