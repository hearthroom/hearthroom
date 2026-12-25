import {env,SELF} from 'cloudflare:test';
import {beforeEach,afterEach,it,expect} from 'vitest';
import {defaultCountryRegion} from '../src/country-region';
import {resetDb,identities,bearer,restoreUpstream} from './helpers';

beforeEach(async()=>{await resetDb();identities({viewer:40004});});
afterEach(restoreUpstream);
it('maps the default once from supported IP countries and UI locale, never CN by IP',()=>{
 for(const code of ['HK','MO','TW','SG','MY','JP','KR','US'])expect(defaultCountryRegion(code,'zh-Hant')).toBe(code);
 for(const code of ['CN','FR','']){for(const locale of ['zh-Hant','zh-Hans'])expect(defaultCountryRegion(code,locale)).toBe('TW');expect(defaultCountryRegion(code,'en')).toBe('OTHER');}
});
it('persists the first default and accepts only listed region codes',async()=>{
 const me=(country='JP',locale='ja')=>SELF.fetch('https://c.test/v1/me',{headers:{...bearer('viewer'),language:locale,'CF-IPCountry':country}});
 expect((await (await me()).json() as any).countryRegion).toBe('JP');
 expect((await (await me('US','en')).json() as any).countryRegion).toBe('JP');
 const settings=(countryRegion:unknown)=>SELF.fetch('https://c.test/v1/me/settings',{method:'POST',headers:{...bearer('viewer'),'Content-Type':'application/json'},body:JSON.stringify({countryRegion})});
 expect((await settings('CN')).status).toBe(200);
 expect((await (await me()).json() as any).countryRegion).toBe('CN');
 expect((await settings('FR')).status).toBe(400);
 expect((await (await me()).json() as any).countryRegion).toBe('CN');
 const row=await env.DB.prepare('SELECT country_region FROM members').first();
 expect(row?.country_region).toBe('CN');
});
it('emits bounded setting save and denial counters without member or card labels',async()=>{
 const save=await SELF.fetch('https://c.test/v1/me/settings',{method:'POST',headers:{...bearer('viewer'),'Content-Type':'application/json'},body:JSON.stringify({countryRegion:'CN'})});
 expect(save.status).toBe(200);
 const denied=await SELF.fetch('https://c.test/v1/me/settings',{method:'POST',headers:{...bearer('viewer'),'Content-Type':'application/json'},body:JSON.stringify({showNsfw:true})});
 expect(denied.status).toBe(403);
 const metrics=await (await SELF.fetch('https://c.test/metrics')).text();
 expect(metrics).toContain('hearthroom_country_region_operations_total{operation="save",outcome="success"} 1');
 expect(metrics).toContain('hearthroom_country_region_operations_total{operation="save",outcome="denied"} 1');
 expect(metrics).not.toContain('countryRegion=');
});
const regionHeaders=()=>({...bearer('viewer'),'Content-Type':'application/json'});
const saveRegion=(countryRegion:unknown,authenticated=true)=>SELF.fetch('https://c.test/v1/me/settings',{method:'POST',headers:authenticated?regionHeaders():{'Content-Type':'application/json'},body:JSON.stringify({countryRegion})});
const readProfile=async()=>await (await SELF.fetch('https://c.test/v1/me',{headers:bearer('viewer')})).json() as any;

it.each([
 ['HK','MO','TW','SG','MY'],
 ['CN','JP','KR','US','OTHER'],
])('accepts every supported region and never grants adult consent (%j)',async(...regions)=>{
 for(const region of regions){
  expect((await saveRegion(region)).status).toBe(200);
  expect(await readProfile()).toMatchObject({countryRegion:region,showNsfw:false,ageVerified:false,adultConsent:false});
 }
});
it('rejects invalid region input and unauthenticated saves without mutation',async()=>{
 expect((await saveRegion('OTHER')).status).toBe(200);
 for(const invalid of [null,{},[],1,true,'FR','cn','']){
  expect((await saveRegion(invalid)).status).toBe(400);
  expect(await readProfile()).toMatchObject({countryRegion:'OTHER'});
 }
 expect((await saveRegion('CN',false)).status).toBe(401);
 expect(await readProfile()).toMatchObject({countryRegion:'OTHER'});
});
it('persists repeated region transitions without granting adult consent',async()=>{
 for(const region of ['CN','TW','CN','JP'])expect((await saveRegion(region)).status).toBe(200);
 expect(await readProfile()).toMatchObject({countryRegion:'JP',showNsfw:false,adultConsent:false});
});
it('uses the interface query locale for the first region default',async()=>{
 const response=await SELF.fetch('https://c.test/v1/me?lang=en',{headers:{...bearer('viewer'),'CF-IPCountry':'CN','Accept-Language':'zh-Hant'}});
 expect((await response.json() as any).countryRegion).toBe('OTHER');
});
it('does not partially save a region or preferences when enabling adult content is rejected',async()=>{
 const setting=(body:unknown)=>SELF.fetch('https://c.test/v1/me/settings',{method:'POST',headers:{...bearer('viewer'),'Content-Type':'application/json'},body:JSON.stringify(body)});
 expect((await setting({countryRegion:'TW'})).status).toBe(200);
 const invalid=await setting({countryRegion:'CN',hiddenTags:['unknown-region-fixture-tag'],followingVisibility:'hidden'});
 expect(invalid.status).toBe(400);
 const rejected=await setting({countryRegion:'CN',showNsfw:true,followingVisibility:'hidden'});
 expect(rejected.status).toBe(403);
 const me=await (await SELF.fetch('https://c.test/v1/me',{headers:bearer('viewer')})).json() as any;
 expect(me).toMatchObject({countryRegion:'TW',followingVisibility:'count',showNsfw:false});
 const metrics=await(await SELF.fetch('https://c.test/metrics')).text();
 expect(metrics).toContain('hearthroom_country_region_operations_total{operation="save",outcome="denied"} 1');
 expect(metrics).not.toContain('hearthroom_country_region_operations_total{operation="admission",outcome="denied"}');
});

it('initializes the first profile from the verified country and keeps it on later direct visits', async () => {
 const { createExecutionContext, waitOnExecutionContext } = await import('cloudflare:test');
 const { default: worker } = await import('../src/index');
 const { signed, bindings, origin } = await import('./edge-fixture');
 for (const headers of [await signed(), {}]) {
   const ctx = createExecutionContext();
   const res = await worker.fetch(new Request(origin + '/v1/me', {
     cf: { country: 'US' }, headers: { ...headers, ...bearer('viewer'), language: 'ja' },
   }), { ...env, ...bindings }, ctx);
   expect(await res.json()).toMatchObject({ countryRegion: 'JP' });
   await waitOnExecutionContext(ctx);
 }
});
