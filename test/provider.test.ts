import {env,SELF} from 'cloudflare:test';
import {beforeEach,expect,it} from 'vitest';
import {resetDb,identitiesFor,bearer} from './helpers';
import {parseProvider,apiBaseOf,configuredProviders,reviewEnabled,DEFAULT_PROVIDER} from '../src/providers';
import { cardRewardCredentials } from '../src/transport-settings';
import { providerReceiptNamespace } from '../src/provider-alias';
import type { Env } from '../src/types';
beforeEach(async()=>{await resetDb();identitiesFor({arkolink:{one:10001,two:10002}})});
it('parses the sole supported issuer and fails closed for other values',()=>{
 expect(parseProvider(undefined)).toBe('arkolink');expect(parseProvider(' Harbor ')).toBe('arkolink');
 for(const value of ['retired','openai','unknown;arkolink'])expect(()=>parseProvider(value)).toThrow();
});
it('requires an explicitly configured provider endpoint',()=>{
 expect(configuredProviders({})).toEqual([]);expect(()=>apiBaseOf({})).toThrow();
 const previous = { PREVIOUS_PROVIDER_BINDING_PREFIX: 'ORIGINAL', PROVIDER_API_BASE_ORIGINAL: 'https://previous.test' };
 expect(apiBaseOf({ ...previous, ARKOLINK_API_BASE:'https://upstream.test' })).toBe('https://upstream.test');
 expect(apiBaseOf(previous)).toBe('https://previous.test');
});
it('normalizes the new issuer alias to the stored provider during rollout', () => {
 expect(parseProvider(' Arkolink ')).toBe(DEFAULT_PROVIDER);
 expect(apiBaseOf({ARKOLINK_API_BASE:'https://issuer.test'}, parseProvider('arkolink'))).toBe('https://issuer.test');
});
it('retains separate community identities for different Harbor accounts',async()=>{
 const me=async(token:string)=>(await(await SELF.fetch('https://c.test/v1/me',{headers:bearer(token)})).json()) as {handle:string};
 const first=await me('one');expect((await me('one')).handle).toBe(first.handle);expect((await me('two')).handle).not.toBe(first.handle);
});
it('requires the explicit review switch',()=>{expect(reviewEnabled({REVIEW_ENABLED:'true'})).toBe(true);expect(reviewEnabled({})).toBe(false)});

it('uses only the privately configured previous binding family and keeps service credentials paired', () => {
 const previous = {
  PREVIOUS_PROVIDER_BINDING_PREFIX: 'ORIGINAL',
  PROVIDER_API_BASE_ORIGINAL: 'https://previous.test',
  ORIGINAL_CARD_REWARDS_CLIENT_ID: 'original-client',
  ORIGINAL_CARD_REWARDS_CLIENT_SECRET: 'original-secret',
  UNRELATED_CARD_REWARDS_CLIENT_ID: 'unrelated-client',
  ARKOLINK_CARD_REWARDS_CLIENT_ID: 'current-client',
 };
 expect(apiBaseOf(previous)).toBe('https://previous.test');
 expect(cardRewardCredentials({ ...env, ...previous })).toEqual({ client_id: 'original-client', client_secret: 'original-secret' });
 expect(cardRewardCredentials({ ...env, ...previous, PREVIOUS_PROVIDER_BINDING_PREFIX: '' })).toBeUndefined();
});

it('uses the deployment namespace for server receipts and cached provider aliases', () => {
 const previous=(env as Env).AUTH_PREVIOUS_PROVIDER_NAMESPACE!;
 expect(providerReceiptNamespace(DEFAULT_PROVIDER)).toBe(previous);
 expect(providerReceiptNamespace('retired')).toBe('retired');
 expect(parseProvider(previous)).toBe(DEFAULT_PROVIDER);
 expect(()=>parseProvider('other-issuer')).toThrow();
});

it('preserves a previously linked community when its founding Luna account retires',async()=>{
 const {resolveMember,memberProfile}=await import('../src/members');
 const original=await resolveMember(env.DB,'retired',99,1);
 const other=await resolveMember(env.DB,'arkolink',10001,2);
 await env.DB.prepare("UPDATE members SET display_name='Retained community' WHERE id=?").bind(original).run();
 await env.DB.prepare("INSERT INTO member_connections(provider,external_id,owner_member_id,linked_at) VALUES('arkolink','10001',?,3)").bind(original).run();
 const response=await SELF.fetch('https://c.test/v1/me',{headers:bearer('one')});
 const profile=await response.json() as any;
 expect(profile.handle).toBe((await memberProfile(env.DB,original))!.handle);
 expect(profile.displayName).toBe('Retained community');
 expect(profile.identities.map((i:any)=>i.provider)).toEqual(['arkolink']);
 expect(await resolveMember(env.DB,'arkolink',10001,4)).toBe(original);
 expect(other).not.toBe(original);
});
