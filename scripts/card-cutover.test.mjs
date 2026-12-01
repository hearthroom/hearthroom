import { test } from 'node:test';
import assert from 'node:assert/strict';
import { requireNumericCardSchema } from './card-cutover.mjs';
test('blocks a legacy database before the current Worker can deploy',()=>{
  assert.throws(()=>requireNumericCardSchema([{success:true,results:[{type:'TEXT'}]}]),/legacy-compatible cutover/);
  assert.doesNotThrow(()=>requireNumericCardSchema([{success:true,results:[{type:'INTEGER'}]}]));
  for(const value of [[],[{success:false,results:[]}],[{success:true,results:[]}],[{success:true,results:[{type:'BLOB'}]}]])
    assert.throws(()=>requireNumericCardSchema(value),/schema/);
});
