import {beforeEach,expect,it} from 'vitest';
import {setProvider} from '@/lib/provider';
import {persist,restorePersisted,forgetSession} from '@/lib/oauth';
beforeEach(()=>{localStorage.clear();sessionStorage.clear();setProvider('arkolink')});
it('retains Arkolink credentials across tabs with stale Luna selection, and clears them on logout',()=>{
 persist({accessToken:'saved-access',expiresAt:Date.now()+60000});
 localStorage.setItem('hearthroom.provider','retired');
 localStorage.setItem('hearthroom.oauth.access',JSON.stringify({accessToken:'old-luna',expiresAt:Date.now()+60000}));
 setProvider('arkolink');expect(restorePersisted()?.accessToken).toBe('saved-access');
 forgetSession('arkolink');expect(restorePersisted()).toBeNull();
});
