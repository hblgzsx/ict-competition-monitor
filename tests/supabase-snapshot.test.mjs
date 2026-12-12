import test from 'node:test';
import assert from 'node:assert/strict';
import {applyBoardChanges,applyHistoryChanges} from '../lib/supabase-snapshot.mjs';
import {serveMonitor} from '../supabase/functions/ict-monitor/server.mjs';
import {gzipSync} from 'node:zlib';
import operators from '../data/operators.json' with {type:'json'};

test('standby accepts only authorized complete samples, using live history writes and the shared lease',async()=>{
  const writes=[],leases=[];
  const handle=serveMonitor({projectUrl:'https://test.invalid',serviceKey:'service',standbyToken:'relay',
    fetcher:async (url,options)=>{
      const args=JSON.parse(options.body);
      if(url.endsWith('standby_state'))return Response.json({needed:true});
      if(url.endsWith('lease'))leases.push(args);
      if(url.endsWith('ingest'))writes.push(args);
      return Response.json(true);
    }});
  const send=(data,token='relay')=>handle(new Request('https://test.invalid/ict-monitor/internal/standby',{
    method:'POST',headers:{Authorization:'Bearer '+token},body:gzipSync(JSON.stringify(data)),
  }));
  const capturedAt=new Date().toISOString(),total=[{id:'t',score:10}];
  const input={capturedAt,total,operators:operators.map(meta=>({...meta,capturedAt,cases:[{}],rows:total}))};
  assert.equal((await send(input,'invalid')).status,401);
  assert.equal((await send({...input,operators:[]})).status,400);
  assert.equal((await send({...input,capturedAt:'2000-01-01'})).status,400);
  assert.equal(leases.length,0);
  assert.equal((await (await send(input)).json()).saved,11);
  assert.deepEqual(leases.map(entry=>entry.p_acquire),[true,false]);
  assert.ok(writes.every(entry=>entry.p_metadata.standby==='github'&&entry.p_token===leases[0].p_token));
});

test('incremental ranking updates preserve untouched parts and remove teams no longer ranked',()=>{
  const previous={contest:{title:'ICT'},total:[{id:'gone',rank:1},{id:'keep',rank:2}],operators:[{id:'op',rows:[{id:'team',rank:1}]}]};
  const packet={parts:{total:{metadata:{contest:{title:'ICT'}},rows:{gone:null,keep:{id:'keep',rank:1}}}},
    times:{op:'2026-12-08T15:00:00Z'},revision:'next',historyRevision:'history-1'};
  const next=applyBoardChanges(previous,packet);
  assert.deepEqual(next.total,[{id:'keep',rank:1}]);
  assert.equal(next.operators[0].rows,previous.operators[0].rows);
  assert.equal(next.operators[0].capturedAt,packet.times.op);
  assert.equal(next.historyRevision,'history-1');
});
test('history packets merge judging changes and collapse events whose timestamps use equivalent offsets',()=>{
  const first={operatorId:'op',caseId:'case',at:'2026-12-08T15:00:00Z',holders:[]};
  const replacement={...first,at:'2026-12-08T15:00:00+00:00',holders:[{name:'Team'}]};
  const archive=applyHistoryChanges({submissions:{one:{score:0},two:{score:1}},events:[first]},
    {delta:true,submissions:{one:{score:3}},events:[replacement]});
  assert.deepEqual(archive.submissions,{one:{score:3},two:{score:1}});
  assert.deepEqual(archive.events,[replacement]);
});
test('only the private cron token can trigger collection, and public status reads are allowed',async()=>{
  const calls=[];
  const handle=serveMonitor({projectUrl:'https://test.invalid',serviceKey:'service',cronSecret:'private',
    fetcher:async (url,options)=>{calls.push({url,options});return Response.json({boards:11,collection:{provider:'supabase'}})}});
  const invalid=await handle(new Request('https://test.invalid/functions/v1/ict-monitor/internal/sample',{method:'POST'}));
  assert.equal(invalid.status,401);
  assert.equal(calls.length,0);
  const status=await handle(new Request('https://test.invalid/ict-monitor/api/status'));
  assert.equal(status.status,200);
  assert.equal((await status.json()).collection.provider,'supabase');
  assert.deepEqual(JSON.parse(calls[0].options.body),{p_since:null,p_mode:'status'});
});
test('the history API streams every page as one archive, with an intact gzip response',async()=>{
  const cursors=[];
  const handle=serveMonitor({projectUrl:'https://test.invalid',serviceKey:'service',cronSecret:'private',
    fetcher:async (url,options)=>{
      const args=JSON.parse(options.body);
      if(!url.endsWith('history_page'))return Response.json({boards:11,events:[],historyRevision:'current',delta:true});
      cursors.push(args.p_after);
      return Response.json(args.p_after==='' ? {submissions:{one:{score:10}},cursor:'one'} :
        {submissions:{two:{score:20}},cursor:null});
    }});
  const result=await handle(new Request('https://test.invalid/ict-monitor/api/history?since=previous',{
    headers:{'Accept-Encoding':'gzip'}}));
  assert.equal(result.status,200);
  const stream=result.body.pipeThrough(new DecompressionStream('gzip'));
  const json=await new Response(stream).json();
  assert.deepEqual(json.submissions,{one:{score:10},two:{score:20}});
  assert.deepEqual(cursors,['','one']);
  assert.equal(json.historyRevision,'current');
});
