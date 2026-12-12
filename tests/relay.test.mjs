import test from 'node:test';import assert from 'node:assert/strict';import {needsRelay} from '../lib/relay.mjs';
test('standby hands off while primary is unavailable, keeps monitoring after recovery and stops at the contest deadline',()=>{
 assert.equal(needsRelay({mainHealthy:false,now:100,deadline:200}),true);
 assert.equal(needsRelay({mainHealthy:true,now:100,deadline:200}),true);
 assert.equal(needsRelay({mainHealthy:false,now:200,deadline:200}),false);
});
