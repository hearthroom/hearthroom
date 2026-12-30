import worker from "../src/index";
import { createExecutionContext, waitOnExecutionContext, env, SELF } from "cloudflare:test";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { bearer, identities, makeDiscoveryReader, makeMember, resetDb, restoreUpstream, testHandle } from "./helpers";
import { opsMetrics } from "../src/ops-metrics";

const owner = 10001;
const endpoint = "https://c.test/v1/me/card-pins";
const [a,b,c,d,r,other] = ["100001","100002","100003","100004","100005","100006"];
const read = (token = "author-token", q = "") => SELF.fetch(endpoint + q, { headers: bearer(token) });
const save = (expectedIds: string[], cardIds: string[], token = "author-token", q = "") =>
  SELF.fetch(endpoint + q, { method: "PUT", headers: { ...bearer(token), "Content-Type":"application/json" },
    body: JSON.stringify({ expectedIds, cardIds }) });
type Pin = {id:string;name:string;avatarUrl:string|null};
const body = async (res:Response) => res.json<{pins:Pin[];error?:string;message?:string;limit:number}>();
async function current() {
  const res = await read();
  expect(res.status).toBe(200);
  expect(res.headers.get("cache-control")).toContain("no-store");
  return (await body(res)).pins.map(p=>p.id);
}
async function page(params:string, token?:string) {
  const res = await SELF.fetch(`https://c.test/v1/cards?author=${testHandle(owner)}&${params}`, {headers:token ? bearer(token):{}});
  expect(res.status).toBe(200);
  return (await res.json<{items:{id:string;pinned?:boolean}[]}>()).items.map(p=>p.id+(p.pinned?"*":""));
}
beforeEach(async () => {
  await resetDb();
  identities({"author-token":owner, reader:20001});
  await makeDiscoveryReader(owner);
  await makeMember(20001);
  await env.DB.prepare(`WITH RECURSIVE seq(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM seq WHERE n<6)
    INSERT INTO cards(id,provider,source_role_id,author_num_id,registered_at,last_synced_at,status,rating,names,background_url,talk_num)
    SELECT 100000+n,'arkolink','pin-'||n,CASE WHEN n=6 THEN 20001 ELSE 10001 END,n,1,'approved',
      CASE WHEN n=5 THEN 'R' ELSE 'G' END,json_object('zh','卡'||n,'en','Card '||n),'cover-'||n,n FROM seq`).run();
});
afterEach(restoreUpstream);

it("accepts only the authenticated author's distinct public cards, and rejects invalid lists atomically", async () => {
  expect((await SELF.fetch(endpoint)).status).toBe(401);
  expect((await save([], [a], "")).status).toBe(401);
  expect((await save([], [a], "reader")).status).toBe(403);
  expect((await save([], [a,b])).status).toBe(200);
  for(const ids of [[a,a],[a,b,c,d],["1e5"],["100001.0"]]) expect((await save([a,b],ids)).status).toBe(400);
  await env.DB.prepare("UPDATE cards SET status='pending' WHERE id=?").bind(c).run();
  for(const id of [other,c,"999999"]) {
    const res = await save([a,b],[a,id]);
    expect(res.status).toBe(403);
    expect(await body(res)).toMatchObject({error:"pin_unavailable"});
  }
  expect(await current()).toEqual([a,b]);
  expect((await body(await read("reader"))).pins).toEqual([]);
});

it("isolates both profile sorts and pages from more works and cached public lists", async () => {
  expect(await page("sort=new")).toEqual([d,c,b,a]);
  expect((await save([], [r,a,b], "author-token", "?nsfw=1")).status).toBe(200);
  for(const sort of ["new","hot"]) {
    const q = "profile=1&sort="+sort;
    expect(await page(q+"&limit=2")).toEqual([a+"*",b+"*"]);
    expect(await page(q+"&limit=2&offset=2")).toEqual([d,c]);
    expect(await page(q+"&nsfw=1","author-token")).toEqual([r+"*",a+"*",b+"*",d,c]);
    expect(await page("sort="+sort)).toEqual([d,c,b,a]);
  }
  expect(await page("profile=1&sort=new&rating=G")).toEqual([d,c,b,a]);
  expect(await page("profile=1&sort=new&q=Card")).not.toContain(a+"*");
  expect((await save([r,a,b],[b,r,a])).status).toBe(200);
  expect(await page("profile=1&sort=new&limit=2")).toEqual([b+"*",a+"*"]);
  expect((await save([b,r,a],[])).status).toBe(200);
  expect(await page("profile=1&sort=new&limit=2")).toEqual([d,c]);
});

it("prevents lost updates, returns current slots for replacement, masks adult covers and counts bounded outcomes", async () => {
  const attempts = await Promise.all([save([], [a]), save([], [b])]);
  expect(attempts.map(x=>x.status).sort()).toEqual([200,409]);
  const old = await current();
  expect((await save(old,[a,r,b],"author-token","?nsfw=1")).status).toBe(200);
  const full = await save(old,[c,...old]);
  expect(full.status).toBe(409);
  expect(await body(full)).toEqual(expect.objectContaining({error:"pins_full",limit:3,pins:[
    {id:a,name:"卡1",avatarUrl:"cover-1"},{id:r,name:"卡5",avatarUrl:null},{id:b,name:"卡2",avatarUrl:"cover-2"},
  ]}));
  expect((await body(await read("author-token","?lang=en&nsfw=1"))).pins[1]).toEqual({id:r,name:"Card 5",avatarUrl:"cover-5"});
  expect((await save([a,r,b],[a,c,b])).status).toBe(200);
  expect((await save([a,r,b],[a,c,b])).status).toBe(200);
  expect((await save([a,c,b],[a,b])).status).toBe(200);
  expect(await current()).toEqual([a,b]);
  const metrics=await opsMetrics(env.DB);
  for (const pair of ['action="pin",outcome="ok"','action="pin",outcome="full"','action="unpin",outcome="ok"'])
    expect(metrics).toContain('hearthroom_author_card_pins_total{'+pair+'} ');
});

it("permanently unpins on delisting, private access and deletion even after restoration", async () => {
  expect((await save([],[a,b,c])).status).toBe(200);
  await env.DB.batch([
    env.DB.prepare("UPDATE cards SET board_hidden=1 WHERE id=?").bind(a),
    env.DB.prepare("UPDATE cards SET board_hidden=0 WHERE id=?").bind(a),
    env.DB.prepare("INSERT INTO works(id,member_id,source_provider,source_role_id,created_at) VALUES('pin-work',?,'arkolink','pin-2',1)").bind("member-"+owner),
    env.DB.prepare("INSERT INTO managed_work_access(work_id,provider,source_role_id,access,epoch,restriction) VALUES('pin-work','arkolink','pin-2','private',1,'none')"),
    env.DB.prepare("DELETE FROM cards WHERE id=?").bind(c),
  ]);
  expect(await current()).toEqual([]);
  expect((await save([],[b])).status).toBe(403);
  expect((await save([],[d])).status).toBe(200);
});

it("requires real adult access for a new R pin and supplies five localized refusals", async () => {
  const replies = new Set<string>();
  for (const locale of ["zh-Hant","zh-Hans","en","ja","ko"]) {
    const res = await save([], [r],"author-token","?lang="+locale);
    expect(res.status).toBe(403);
    const reply=await body(res);
    expect(reply.message).toBeTruthy();
    replies.add(reply.message!);
  }
  expect(replies.size).toBe(5);
  expect(await current()).toEqual([]);
  await env.DB.prepare("UPDATE members SET show_nsfw=0 WHERE id=?").bind("member-"+owner).run();
  expect((await save([], [r],"author-token","?nsfw=1")).status).toBe(403);
  expect(await page("sort=new&profile=1&nsfw=1","author-token")).toEqual([d,c,b,a]);
});

it("counts oversized saves and returns the same localized refusal as an invalid order",async()=>{
  const invalid=await save([], [a,a], "author-token", "?lang=ja");
  const tooLarge=await save([], ["x".repeat(5000)], "author-token", "?lang=ja");
  expect(tooLarge.status).toBe(400);
  expect(await body(tooLarge)).toEqual(await body(invalid));
  expect(await opsMetrics(env.DB)).toContain('hearthroom_author_card_pins_total{action="save",outcome="denied"} 2');
});

it.each(["candidates","visibility","write","readback"])("marks a PUT D1 failure at %s without exposing the request",async step=>{
  const error=new Error("D1_ERROR: malformed JSON: 'private fixture 100001': SQLITE_ERROR");
  let batches=0;
  const db=new Proxy(env.DB,{get(target,key){
    if(key==="withSession") return undefined;
    if(key==="prepare") return (sql:string)=>{
      if(step==="visibility" && sql.includes("CROSS JOIN managed_work_access")) throw error;
      return target.prepare(sql);
    };
    if(key==="batch") return async (queries:D1PreparedStatement[])=>{
      batches++;
      if(step==="readback" && batches===2) return [{},{results:[{card_id:Number(b)}]}];
      if((step==="candidates" && batches===1)||(step==="write" && batches===2)||(step==="readback" && batches===3)) throw error;
      return target.batch(queries);
    };
    const value=Reflect.get(target,key);
    return typeof value==="function"?value.bind(target):value;
  }});
  const log=vi.spyOn(console,"error").mockImplementation(()=>{});
  try {
    const ctx=createExecutionContext();
    const response=await worker.fetch(new Request(endpoint,{
      method:"PUT",headers:{...bearer("author-token"),"Content-Type":"application/json"},
      body:JSON.stringify({expectedIds:[],cardIds:[a]}),
    }),{...env,DB:db},ctx);
    await waitOnExecutionContext(ctx);
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({error:"internal error"});
    expect(log.mock.calls).toEqual([["unhandled_error",{category:"public_d1_other",d1Code:"SQLITE_ERROR",d1Message:"malformed JSON ?",pinStep:step}]]);
  } finally { log.mockRestore(); }
});

it("returns 409 and the winning order when another PUT wins just before the write batch", async () => {
  const original=[a,b], winner=[b,a];
  expect((await save([],original)).status).toBe(200);
  let replacing=false, removed:number|undefined;
  const db=new Proxy(env.DB,{get(target,key){
    if(key==="withSession") return undefined;
    if(key==="prepare") return (sql:string)=>{
      if(sql.startsWith("DELETE FROM author_card_pins")) replacing=true;
      return target.prepare(sql);
    };
    if(key==="batch") return async (queries:D1PreparedStatement[])=>{
      if(!replacing) return target.batch(queries);
      replacing=false;
      // Both requests saw the same nonempty order. Commit the other one first.
      expect((await save(original,winner)).status).toBe(200);
      const results=await target.batch(queries);
      removed=results[0].meta.changes;
      return results;
    };
    const value=Reflect.get(target,key);
    return typeof value==="function"?value.bind(target):value;
  }});
  const ctx=createExecutionContext();
  const response=await worker.fetch(new Request(endpoint,{
    method:"PUT",headers:{...bearer("author-token"),"Content-Type":"application/json"},
    body:JSON.stringify({expectedIds:original,cardIds:[a,c]}),
  }),{...env,DB:db},ctx);
  await waitOnExecutionContext(ctx);
  expect(removed).toBe(0);
  expect(response.status).toBe(409);
  const result=await body(response);
  expect(result.error).toBe("pins_changed");
  expect(result.pins.map(pin=>pin.id)).toEqual(winner);
  expect(await current()).toEqual(winner);
});
