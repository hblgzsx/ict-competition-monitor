import test from 'node:test';import assert from 'node:assert/strict';
import {pageWindow} from '../lib/pagination.mjs';
import {latestSnapshot,cloudEndpoint} from '../lib/live-source.mjs';
import {collectOperator,nextDelay} from '../cloudflare/sampler.mjs';
test('page sizes, direct page changes, filtered bounds and show-all preserve every row',()=>{
 assert.deepEqual(pageWindow(912,100,9),{size:100,page:9,pages:10,start:900,end:912});
 assert.deepEqual(pageWindow(912,0,12),{size:0,page:0,pages:1,start:0,end:912});
 assert.equal(pageWindow(3,50,20).page,0);assert.equal(pageWindow(0,50).pages,1);assert.equal(pageWindow(500,123).size,50);
});
test('unchanged live revision checks tiny metadata instead of downloading full tables',async()=>{
 const previous={capturedAt:'2026-12-07T00:00:00Z',revision:'1',operators:[],connection:'live'},calls=[];
 const result=await latestSnapshot(previous,{fetcher:async u=>{calls.push(u);return Response.json({revision:'1'})}});
 assert.deepEqual(calls,[cloudEndpoint+'/api/status']);assert.strictEqual(result.operators,previous.operators);
});
test('cloud errors keep an already newer snapshot instead of rolling it back to an old website backup',async()=>{
 const previous={capturedAt:'2026-12-07T00:00:00Z',revision:'1',operators:[],connection:'live'};
 const result=await latestSnapshot(previous,{fetcher:async()=>{throw Error('offline')}});assert.equal(result.capturedAt,previous.capturedAt);assert.equal(result.connection,'backup');
});
test('minute collection rejects mid-page metadata changes and never publishes incomplete operator rows',async()=>{
 const first={pages:2,total:2,testcases:[{_id:'a',tbest:2}],rows:[{team:{_id:'t'},rank:1,result:[]}]};
 await assert.rejects(collectOperator({id:'op'},{fetcher:async u=>Response.json(u.includes('page=1')?first:{...first,total:3})}),/改变/);
 await assert.rejects(collectOperator({id:'op'},{fetcher:async()=>Response.json({...first,pages:1})}),/分页不完整/);
 assert.equal(nextDelay(0),60000);assert.equal(nextDelay(2),240000);assert.equal(nextDelay(1,300),300000);
});
