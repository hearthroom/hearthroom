import {SELF,env} from 'cloudflare:test';
import {beforeEach,afterEach,it,expect,vi} from 'vitest';
import {resetDb,restoreUpstream,bearer,myRolesOnUpstream} from './helpers';
import {upstream} from '../src/upstream';
beforeEach(async()=>{await resetDb();myRolesOnUpstream({valid:[]});vi.spyOn(upstream,'fetchMe').mockImplementation(async(_e,t,p)=>({accountNumId:p==='arkolink'?22:11,nickName:p==='arkolink'?'Provider name':'Original name',avatar:'https://example.com/avatar.png'}));});
afterEach(()=>{vi.restoreAllMocks();restoreUpstream()});
const me=async(p='arkolink')=>(await (await SELF.fetch('https://c.test/v1/me',{headers:{...bearer('valid'),'X-Provider':p}})).json()) as any;
it('stores a community profile once and keeps it independent of the sign-in provider',async()=>{
 vi.spyOn(upstream,'setNickname').mockResolvedValue('ok');
 const first=await me();expect(first.displayName).toBe('Provider name');
 const r=await SELF.fetch('https://c.test/v1/me/profile',{method:'PUT',headers:{...bearer('valid'),'Content-Type':'application/json'},body:JSON.stringify({displayName:'My community name',bio:'Community bio'})});expect(r.status).toBe(200);
 const second=await me('arkolink');expect(second.handle).toBe(first.handle);expect(second.displayName).toBe('My community name');expect(second.avatarUrl).toBe('https://example.com/avatar.png');
});
it('validates profile updates and never changes another member',async()=>{
 const before=await me();
 for(const body of [{displayName:'',avatarUrl:''},{displayName:'Name',avatarUrl:'javascript:alert(1)'}]){
 const r=await SELF.fetch('https://c.test/v1/me/profile',{method:'PUT',headers:{...bearer('valid'),'Content-Type':'application/json'},body:JSON.stringify(body)});expect(r.status).toBe(400);
 }
 expect((await me()).displayName).toBe(before.displayName);
});
it('shows the community profile on public cards and the author page',async()=>{
 vi.spyOn(upstream,'setNickname').mockResolvedValue('ok');
 const {upsertCard}=await import('../src/cards');const {role}=await import('./helpers');
 const profile=await me();
 await SELF.fetch('https://c.test/v1/me/profile',{method:'PUT',headers:{...bearer('valid'),'Content-Type':'application/json'},body:JSON.stringify({displayName:'Community author',bio:'Community bio'})});
 await upsertCard(env.DB,role({roleId:'public-card',authorNumId:22,authorName:'Upstream name'}),Date.now(),{status:'approved'});
 const card=await (await SELF.fetch('https://c.test/v1/cards/public-card')).json() as any;
 expect(card.author.name).toBe('Community author');expect(card.author.avatar).toBe('https://example.com/avatar.png');
 const author=await (await SELF.fetch('https://c.test/v1/authors/'+profile.handle)).json() as any;
 expect(author.name).toBe('Community author');
});
// 社群站是暱稱的來源：改了顯示名稱就寫回 Arkolink，控制台的「我的用戶」才看得到名字。
// 寫回失敗不影響本站存檔。
it('writes the new display name back to Harbor without blocking the save',async()=>{
 await me();
 const push=vi.spyOn(upstream,'setNickname').mockResolvedValue('ok');
 const r=await SELF.fetch('https://c.test/v1/me/profile',{method:'PUT',headers:{...bearer('valid'),'X-Provider':'arkolink','Content-Type':'application/json'},body:JSON.stringify({displayName:'  Night ferry  ',bio:''})});
 expect(r.status).toBe(200);
 expect(push).toHaveBeenCalledWith(expect.anything(),'valid','arkolink','Night ferry');
 push.mockClear();push.mockRejectedValue(new Error('upstream down'));
 const again=await SELF.fetch('https://c.test/v1/me/profile',{method:'PUT',headers:{...bearer('valid'),'X-Provider':'arkolink','Content-Type':'application/json'},body:JSON.stringify({displayName:'Another',bio:''})});
 expect(again.status).toBe(200);
 expect((await me()).displayName).toBe('Another');
});
