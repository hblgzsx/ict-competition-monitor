import test from 'node:test';
import assert from 'node:assert/strict';
import {applyBoardChanges,applyHistoryChanges} from '../lib/supabase-snapshot.mjs';
import {serveMonitor} from '../supabase/functions/ict-monitor/server.mjs';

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
