import {beforeEach,afterEach,it,expect,vi} from 'vitest';
import {resetManagedAuthForTest} from '@/lib/managed-auth';
import {managedToken,managedLogout,disconnectManaged,managedAuth} from '@/lib/managed-auth';
import {persist,restorePersisted,refresh,revokeSession} from '@/lib/oauth';

beforeEach(()=>{resetManagedAuthForTest();localStorage.clear();sessionStorage.clear();});
afterEach(()=>vi.unstubAllGlobals());
it.each([2, 99])('checks managed credential ownership for an account-bound upload (actual account %s)',async(actual)=>{
  const {accountToken,forgetVerifiedAccount}=await import('@/lib/connections');
  forgetVerifiedAccount('arkolink');
  vi.stubGlobal('fetch',vi.fn(async(url:string)=>{
    if(url.endsWith('/config'))return Response.json({managed:true});
    if(url.endsWith('/token'))return Response.json({accessToken:'renewed-upload-token',expiresAt:Date.now()+3600000});
    return Response.json({accountNumId:actual});
  }));
  expect(await accountToken('arkolink',2,{verifyManaged:true})).toBe(actual===2?'renewed-upload-token':null);
  expect(fetch).toHaveBeenCalledWith('https://api.arkolink.com/open/v1/me',expect.anything());
});
it('renews a managed token rejected by the ownership check before resuming uploads',async()=>{
  const {accountToken,forgetVerifiedAccount}=await import('@/lib/connections');
  forgetVerifiedAccount('arkolink');
  let issued=0;
  vi.stubGlobal('fetch',vi.fn(async(url:string,init?:RequestInit)=>{
    if(url.endsWith('/config'))return Response.json({managed:true});
    if(url.endsWith('/token'))return Response.json({accessToken:issued++?'current-upload-token':'expired-upload-token',expiresAt:Date.now()+3600000});
    return new Headers(init?.headers).get('Authorization')==='Bearer current-upload-token'
      ?Response.json({accountNumId:2}):new Response('{}',{status:401});
  }));
  expect(await accountToken('arkolink',2,{verifyManaged:true})).toBe('current-upload-token');
  expect(issued).toBe(2);
});
it('restores server-held provider authorization without local credentials and keeps access tokens in memory',async()=>{
  vi.stubGlobal('fetch',vi.fn(async(url:string)=>{
    if(url==='/v1/auth/config')return Response.json({managed:true});
    if(url==='/v1/auth/token')return Response.json({accessToken:'short-lived',expiresAt:Date.now()+60000});
    return Response.json({ok:true});
  }));
  const pair=await refresh('arkolink');
  expect(pair?.accessToken).toBe('short-lived');
  persist(pair!,'arkolink');
  expect(restorePersisted('arkolink')?.accessToken).toBe('short-lived');
  expect(localStorage.getItem('hearthroom.oauth.access.harbor')).toBeNull();
  expect(localStorage.getItem('hearthroom.oauth.refresh.harbor')).toBeNull();
  await revokeSession('arkolink');
  expect(fetch).not.toHaveBeenCalledWith(expect.stringContaining('/oauth/revoke'),expect.anything());
});

it('clears legacy mirrors and scoped credentials when managed mode is enabled',async()=>{
  for(const key of ['hearthroom.oauth.refresh','hearthroom.oauth.refresh.harbor','hearthroom.oauth.access.retired'])localStorage.setItem(key,'old-private');
  vi.stubGlobal('fetch',async()=>Response.json({managed:true}));
  await managedAuth();
  expect([...Array(localStorage.length)].map((_,i)=>localStorage.getItem(localStorage.key(i)!))).not.toContain('old-private');
});

it('does not reinstall a token response that arrives after logout or disconnect',async()=>{
  let finish!:(r:Response)=>void;
  vi.stubGlobal('fetch',vi.fn(async(url:string)=>{
    if(url.endsWith('/config'))return Response.json({managed:true});
    if(url.endsWith('/token'))return new Promise<Response>(resolve=>{finish=resolve;});
    return Response.json({ok:true,pending:false});
  }));
  await managedAuth();
  const waiting=managedToken('arkolink');
  await managedLogout();
  finish(Response.json({accessToken:'late-token',expiresAt:Date.now()+60000}));
  expect(await waiting).toBeNull();
  expect(restorePersisted('arkolink')).toBeNull();
  expect(await managedToken('arkolink')).toBeNull();
});

it('clears tokens and embedded app state when another tab logs out',async()=>{
  const reload=vi.fn();vi.stubGlobal('location',{reload});
  vi.stubGlobal('fetch',async()=>Response.json({managed:true}));
  await managedAuth();persist({accessToken:'previous-tab',expiresAt:Date.now()+60000},'arkolink');
  window.dispatchEvent(new StorageEvent('storage',{key:'hearthroom.auth.change',newValue:JSON.stringify({action:'logout',nonce:'test'})}));
  expect(restorePersisted('arkolink')).toBeNull();
  // 重新載入前先刪掉舞台的聊天快取（stage-storage），所以 reload 是非同步的。
  await vi.waitFor(()=>expect(reload).toHaveBeenCalledOnce());
  expect(await managedToken('arkolink')).toBeNull();
});

// 重用只在五分鐘內、且離到期超過一分鐘（managed-token-reuse.test.ts）。另一台設備換綁後，
// 快到期的那張不會再被拿出來用；還很新的那張由供應商拒絕後換掉（recoverRejectedToken）。
it('uses the current server grant after another device reconnects once the local access token is near expiry',async()=>{
  const {createPinia,setActivePinia}=await import('pinia');
  const {useSession}=await import('@/lib/session');
  const {accountToken}=await import('@/lib/connections');
  setActivePinia(createPinia());
  vi.stubGlobal('fetch',vi.fn(async(url:string)=>url.endsWith('/config')
    ?Response.json({managed:true})
    :Response.json({accessToken:'new-generation',expiresAt:Date.now()+60000})));
  await managedAuth();
  const old={accessToken:'superseded',expiresAt:Date.now()+60000};
  persist(old,'arkolink');
  expect(await accountToken('arkolink')).toBe('new-generation');
  const session=useSession();session.token=old;
  expect(await session.accessToken()).toBe('new-generation');
});
// 邊緣或 Harbor 部署時回的 5xx 常常是 HTML，不是 JSON。那是「暫時連不上」，不是「授權不對」：
// 以前先 parse JSON 就丟出 SyntaxError，手上的授權被當成無效丟掉，玩家看起來像被登出。
it('treats a non-JSON server error as temporarily unavailable, not as a bad grant',async()=>{
  vi.stubGlobal('fetch',vi.fn(async(url:string)=>{
    if(url==='/v1/auth/config')return Response.json({managed:true});
    return new Response('<html>502 Bad Gateway</html>',{status:502,headers:{'Content-Type':'text/html'}});
  }));
  await expect(managedToken('arkolink')).rejects.toThrow('auth_provider_unavailable');
});
