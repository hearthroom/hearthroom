import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {availableProviders,chooseProvider} from '@/lib/provider-switch';
import {currentProvider,setProvider} from '@/lib/provider';
beforeEach(()=>{localStorage.clear();sessionStorage.clear();setProvider('arkolink')});
afterEach(()=>vi.unstubAllGlobals());
it('ignores Luna even if an older server still advertises it',async()=>{
 vi.stubGlobal('fetch',async()=>Response.json({providers:[{id:'retired'},{id:'arkolink'},{id:'unknown'}]}));
 expect(await availableProviders()).toEqual([{id:'arkolink',name:'Arkolink'}]);
});
it('offers Arkolink when discovery is unavailable',async()=>{
 vi.stubGlobal('fetch',async()=>{throw Error('offline')});
 expect((await availableProviders()).map(p=>p.id)).toEqual(['arkolink']);
});
it('starts Arkolink authorization without signing out an existing account',async()=>{
 const login=vi.fn(),logout=vi.fn();await chooseProvider('arkolink',{login,logout,signedIn:true});
 expect(currentProvider()).toBe('arkolink');expect(login).toHaveBeenCalledOnce();expect(logout).not.toHaveBeenCalled();
});
