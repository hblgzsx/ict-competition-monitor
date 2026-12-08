import test from 'node:test';import assert from 'node:assert/strict';import {needsRelay} from '../lib/relay.mjs';
test('standby hands off while primary is unavailable, but stops on recovery or contest deadline',()=>{
 assert.equal(needsRelay({mainHealthy:false,now:100,deadline:200}),true);
 assert.equal(needsRelay({mainHealthy:true,now:100,deadline:200}),false);
 assert.equal(needsRelay({mainHealthy:false,now:200,deadline:200}),false);
});
