import {env} from 'cloudflare:test';
import {expect,it} from 'vitest';
import {BADGE_SHELVES,BADGE_VOLUMES,badgeShelf} from '../shared/community-badges';
import zhHant from '../web/src/locales/zh-Hant.json';
import zhHans from '../web/src/locales/zh-Hans.json';
import en from '../web/src/locales/en.json';
import ja from '../web/src/locales/ja.json';
import ko from '../web/src/locales/ko.json';

// 成就頁按卷、按系列排（2026-12-01）：目錄裡每一枚都要落在某個系列，新增徽章時忘了歸類就會在這裡紅。
it('puts every catalog badge on a named shelf',async()=>{
 const rows=(await env.DB.prepare('SELECT key,category FROM community_badge_definitions').all<{key:string;category:string}>()).results;
 expect(rows.length).toBeGreaterThan(100);
 const loose=rows.filter(r=>badgeShelf(r).series==='').map(r=>r.key);
 expect(loose).toEqual([]);
 const locales:Record<string,Record<string,string>>={'zh-Hant':zhHant,'zh-Hans':zhHans,en,ja,ko};
 const series=[...new Set([...BADGE_SHELVES.map(s=>s.series),'events'])];
 for(const [name,strings] of Object.entries(locales)){
  for(const v of BADGE_VOLUMES)for(const part of ['title','note'])expect(strings[`badgeWall.volume.${v}.${part}`],`${name} volume ${v} ${part}`).toBeTruthy();
  for(const s of series)expect(strings[`badgeWall.series.${s}.title`],`${name} series ${s}`).toBeTruthy();
 }
 expect(badgeShelf({key:'event_x',category:'event'})).toEqual({volume:'community',series:'events'});
});
