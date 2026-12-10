import {afterEach,expect,it,vi} from 'vitest';
import * as config from '../src/lib/config';
afterEach(()=>config.resetUpstreamForTest());
it('pins upstream and OAuth resource to the current provider even with stale region hints',async()=>{
 sessionStorage.setItem('hr.apiBase','https://retired-provider.test');
 const fetcher=vi.fn();expect(await config.resolveUpstream(fetcher)).toBe('https://api.arkolink.com');
 expect(config.oauthResource()).toBe('https://api.arkolink.com/open/v1');expect(fetcher).not.toHaveBeenCalled();
});
