import { beforeEach, expect, it, vi } from 'vitest';
import { setProvider, currentProvider } from '../src/lib/provider';
import { playProvider } from '../src/lib/play-context';
beforeEach(()=>{localStorage.clear();sessionStorage.clear();setProvider('arkolink');});
it('scopes play routing without changing the community identity',()=>{
 expect(playProvider('arkolink')).toBe('arkolink');
 expect(currentProvider()).toBe('arkolink');
 expect(playProvider(undefined)).toBe('arkolink');
 expect(()=>playProvider('unknown')).toThrow();
});
