import { describe, expect, it } from 'vitest';
import { groupWorks, playCopies } from '../src/lib/card-workspace';
import type { MyCard } from '../src/lib/api';
const card = (roleId:string, extra:Partial<MyCard>={}):MyCard => ({roleId,name:'Fixture',summary:'A sample',zone:'en',avatarUrl:null,visibility:'private',talkNum:0,registered:false,game:false,...extra} as MyCard);
describe('card workspace',()=>{
 it('groups mapped copies and keeps the original publication state regardless of provider order',()=>{
  const rows=groupWorks({arkolink:[card('copy',{workId:'work',sourceProvider:'retired',sourceRoleId:'original'})],retired:[card('original',{workId:'work',sourceProvider:'retired',sourceRoleId:'original',registered:true,status:'pending'})]});
  expect(rows).toHaveLength(1);expect(rows[0]).toMatchObject({roleId:'original',provider:'retired',registered:true,status:'pending',sourceAvailable:true});
 });
 it('never merges unrelated cards with equal upstream IDs',()=>{
  expect(groupWorks({arkolink:[card('1')],retired:[card('1')]})).toHaveLength(2);
 });
 it('marks a copy-only result unavailable for original publication actions',()=>{
  expect(groupWorks({arkolink:[card('copy',{sourceProvider:'retired',sourceRoleId:'original',workId:'work'})]})[0].sourceAvailable).toBe(false);
 });
 it('only offers linked accounts with an existing usable copy and preserves private originals',()=>{
  expect(playCopies('original','retired',[
   {provider:'arkolink',roleId:'copy',status:'synced'},
  ],['arkolink','retired'])).toEqual([{provider:'arkolink',roleId:'copy'}]);
  expect(playCopies('original','retired',[{provider:'arkolink',roleId:'stale',status:'failed'}],['arkolink'])).toEqual([]);
 });
});
