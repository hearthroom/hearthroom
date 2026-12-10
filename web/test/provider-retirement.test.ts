import {beforeEach,describe,expect,it} from 'vitest';
import {currentProvider,PROVIDERS,setProvider} from '@/lib/provider';
import {readCredential} from '@/lib/credential-store';
import {playProvider} from '@/lib/play-context';
import {resolveUpstream} from '@/lib/config';

beforeEach(()=>{localStorage.clear();sessionStorage.clear()});
describe('permanent provider retirement',()=>{
 it('offers only the active provider and refuses old play URLs',()=>{
  expect(PROVIDERS.map(p=>p.id)).toEqual(['arkolink']);
  expect(currentProvider()).toBe('arkolink');
  expect(()=>playProvider('retired')).toThrow();
 });
 it.each(['retired',null])('never adopts ambiguous legacy credentials (%s)',stored=>{
  if(stored)localStorage.setItem('hearthroom.provider',stored);
  localStorage.setItem('hearthroom.oauth.access','retired');
  localStorage.setItem('hearthroom.oauth.access.retired','retired');
  expect(readCredential('hearthroom.oauth.access','arkolink')).toBeNull();
  setProvider('arkolink');
  expect(readCredential('hearthroom.oauth.access','arkolink')).toBeNull();
  expect(localStorage.getItem('hearthroom.oauth.access.retired')).toBeNull();
 });
 it('preserves the current issuer credentials when the saved selection was retired',()=>{
  localStorage.setItem('hearthroom.provider','retired');
  localStorage.setItem('hearthroom.oauth.access.arkolink','current-token');
  setProvider('arkolink');
  expect(readCredential('hearthroom.oauth.access','arkolink')).toBe('current-token');
 });
 it('ignores retired regional gateway caches',async()=>{
  sessionStorage.setItem('hr.apiBase','https://retired-provider.test');
  expect(await resolveUpstream()).toBe('https://api.arkolink.com');
 });
});

it('rejects a pre-retirement OAuth callback before exchanging its code at the active provider',async()=>{
 const {completeLogin}=await import('@/lib/oauth');
 const {resetManagedAuthForTest}=await import('@/lib/managed-auth');
 resetManagedAuthForTest(false);
 sessionStorage.setItem('hearthroom.oauth.pending',JSON.stringify({provider:'retired'}));
 sessionStorage.setItem('hearthroom.oauth.state','state');
 sessionStorage.setItem('hearthroom.oauth.verifier','private-verifier');
 await expect(completeLogin(new URLSearchParams({state:'state',code:'old-code'}))).rejects.toThrow();
});
