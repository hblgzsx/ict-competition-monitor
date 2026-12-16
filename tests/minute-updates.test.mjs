import test from 'node:test';import assert from 'node:assert/strict';
import {pageWindow} from '../lib/pagination.mjs';
import {latestSnapshot,cloudEndpoint} from '../lib/live-source.mjs';
import {collectOperator,nextDelay} from '../cloudflare/sampler.mjs';
import {mapConcurrent} from '../lib/concurrency.mjs';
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
test('unchanged D1 heads retain the latest collection errors from status',async()=>{
 const errors=[{operator:'op',message:'分页改变'}],result=await latestSnapshot({revision:'same',operators:[]},{fetcher:async()=>Response.json({revision:'same',collection:{provider:'cloudflare-d1',errors}})});assert.deepEqual(result.collection.errors,errors);assert.equal(result.collection.provider,'cloudflare-d1');
});
test('cloud errors keep an already newer snapshot instead of rolling it back to an old website backup',async()=>{
 const previous={capturedAt:'2026-12-07T00:00:00Z',revision:'1',operators:[],connection:'live'};
 const result=await latestSnapshot(previous,{fetcher:async()=>{throw Error('offline')}});assert.equal(result.capturedAt,previous.capturedAt);assert.equal(result.connection,'backup');
});
test('quota failure immediately upgrades the page from a newer same-origin snapshot',async()=>{
 const previous={capturedAt:'2026-12-07T00:00:00Z',revision:'old',operators:[],connection:'live'},updated={schemaVersion:1,capturedAt:'2026-12-08T10:00:00Z',operators:Array(10).fill({})};
 const result=await latestSnapshot(previous,{fetcher:async url=>{if(url.startsWith(cloudEndpoint))return Response.json({error:'Exceeded allowed duration'},{status:503});if(url.includes('status.json'))return Response.json({capturedAt:updated.capturedAt});return Response.json(updated)}});
 assert.equal(result.capturedAt,updated.capturedAt);assert.equal(result.connection,'backup');
});
test('standby live snapshots carry their actual provider and are checked with lightweight manifests',async()=>{
 const updated={schemaVersion:1,capturedAt:'2026-12-08T10:00:00Z',revision:'fallback:new',operators:Array(10).fill({})};
 const result=await latestSnapshot(null,{fetcher:async()=>Response.json(updated,{headers:{'X-ICT-Source':'github'}})});assert.equal(result.collection.provider,'github');
});
test('concurrent collection never exceeds its request pool and preserves operator order',async()=>{
 let active=0,maximum=0;const result=await mapConcurrent([1,2,3,4,5,6],3,async n=>{active++;maximum=Math.max(maximum,active);await new Promise(r=>setTimeout(r,2));active--;return n*2});assert.deepEqual(result,[2,4,6,8,10,12]);assert.equal(maximum,3);
});
test('minute collection rejects mid-page metadata changes and never publishes incomplete operator rows',async()=>{
 const first={pages:2,total:2,testcases:[{_id:'a',tbest:2}],rows:[{team:{_id:'t'},rank:1,result:[]}]};
 await assert.rejects(collectOperator({id:'op'},{fetcher:async u=>Response.json(u.includes('page=1')?first:{...first,total:3})}),/改变/);
 await assert.rejects(collectOperator({id:'op'},{fetcher:async()=>Response.json({...first,pages:1})}),/分页不完整/);
 assert.equal(nextDelay(0),60000);assert.equal(nextDelay(2),240000);assert.equal(nextDelay(1,300),300000);
});

test('a stale but successful live response cannot replace newer published or cached standings',async()=>{
  const current={schemaVersion:1,operators:Array(10).fill({}),capturedAt:'2026-12-12T06:25:00Z',revision:'new'};
  const stale={...current,capturedAt:'2026-12-12T06:21:00Z',revision:'old'};
  const fetcher=async url=>Response.json(url.startsWith(cloudEndpoint)?stale:current);
  const first=await latestSnapshot(null,{fetcher,publishedAt:current.capturedAt});
  assert.equal(first.revision,'new');
  assert.equal(first.connection,'backup');
  const again=await latestSnapshot(first,{fetcher});
  assert.equal(again.revision,'new');
});

test('collectOperator fetches remaining pages concurrently in order and exposes HTTP status for rate-limit handling',async()=>{
  let active=0,maxActive=0;
  const pagePayload=(p)=>({
    pages:5,total:5,testcases:[{_id:'c1',tbest:2}],
    rows:[{team:{_id:'t'+p,team_name:'T'+p},rank:p,score:100-p,status:'Pass',submission_id:'s'+p,result:[{testcase_id:'c1',testcase_status:'Pass',time:2+p}]}],
  });
  const board=await collectOperator({id:'op',title:'Op'},{pageConcurrency:3,fetcher:async url=>{
    const page=Number(new URL(url).searchParams.get('page'));
    active++;maxActive=Math.max(maxActive,active);
    await new Promise(r=>setTimeout(r,8));
    active--;
    return Response.json(pagePayload(page));
  }});
  assert.deepEqual(board.rows.map(r=>r.id),['t1','t2','t3','t4','t5']);
  assert.ok(maxActive>=2&&maxActive<=3);
  await assert.rejects(
    collectOperator({id:'op',title:'Op'},{fetcher:async()=>new Response('rate limited',{status:429,headers:{'Retry-After':'12'}})}),
    error=>error.status===429&&error.retryAfter===12
  );
});
