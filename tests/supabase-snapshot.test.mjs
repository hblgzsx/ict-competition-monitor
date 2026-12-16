import test from 'node:test';
import assert from 'node:assert/strict';
import {applyBoardChanges,applyHistoryChanges,compactRow} from '../lib/supabase-snapshot.mjs';
import {publicRows} from '../lib/model.mjs';
import {teamCaseGaps} from '../lib/race-insights.mjs';
import {scoreDrops} from '../lib/score-drops.mjs';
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

test('history endpoint short-circuits when client revision already matches, and delta preserves startedAt',async()=>{
  const calls=[];
  const handle=serveMonitor({projectUrl:'https://test.invalid',serviceKey:'service',cronSecret:'private',
    fetcher:async (url)=>{
      calls.push(url);
      return Response.json({boards:11,events:[],historyRevision:'epoch:42',delta:true,startedAt:'2026-12-07T00:00:00Z'});
    }});
  const res=await handle(new Request('https://test.invalid/ict-monitor/api/history?since=epoch:42'));
  assert.equal(res.status,200);
  const body=await res.json();
  assert.deepEqual(body.submissions,{});
  assert.equal(calls.length,1);
  assert.ok(calls[0].endsWith('read'));
  const merged=applyHistoryChanges(
    {startedAt:'2026-12-07T00:00:00Z',submissions:{a:{score:1}},events:[]},
    {delta:true,historyRevision:'epoch:43',submissions:{b:{score:2}},events:[]}
  );
  assert.equal(merged.startedAt,'2026-12-07T00:00:00Z');
});

test('primary sample retries transient operator pagination churn and serializes database ingests',async()=>{
  let activeIngests=0,maxActiveIngests=0,flakyAttempts=0;
  const flakyId=operators[0].id;
  const handle=serveMonitor({projectUrl:'https://test.invalid',serviceKey:'service',cronSecret:'private',
    fetcher:async (url,options)=>{
      if(url.startsWith('https://cannjudge.cn/api/contests/'))return Response.json({title:'ICT',end_time:'2027-03-04T16:00:00Z'});
      if(url.startsWith('https://cannjudge.cn/api/submissions/contest/'))return Response.json([{team:{_id:'t1',team_name:'T1'},score:100,passCount:1,attemptCount:1,submissionCount:1}]);
      if(url.startsWith('https://cannjudge.cn/api/problems/')){
        const opId=url.split('/api/problems/')[1].split('/')[0];
        const page=Number(new URL(url).searchParams.get('page'));
        if(opId===flakyId&&page===1)flakyAttempts++;
        const mismatch=opId===flakyId&&flakyAttempts===1&&page===2;
        return Response.json({
          pages:2,total:mismatch?3:2,testcases:[{_id:'c1',tbest:2}],
          rows:[{team:{_id:'t'+page,team_name:'T'+page},rank:page,score:90,status:'Pass',submission_id:'sub'+page,result:[{testcase_id:'c1',testcase_status:'Pass',time:2}]}],
        });
      }
      if(url.endsWith('standby_state'))return Response.json({allFailed:false,active:false});
      if(url.endsWith('lease'))return Response.json(true);
      if(url.endsWith('ingest')){
        activeIngests++;maxActiveIngests=Math.max(maxActiveIngests,activeIngests);
        await new Promise(r=>setTimeout(r,5));
        activeIngests--;
        return Response.json(true);
      }
      throw Error('Unexpected URL '+url);
    }});
  const response=await handle(new Request('https://test.invalid/ict-monitor/internal/sample',{
    method:'POST',headers:{Authorization:'Bearer private'},
  }));
  const payload=await response.json();
  assert.equal(response.status,200);
  assert.equal(payload.results.length,11);
  assert.ok(payload.results.every(item=>item.ok));
  assert.equal(flakyAttempts,2);
  assert.equal(maxActiveIngests,1);
});

test('cold /api/latest assembles per-board small reads and caches subsequent reads by revision',async()=>{
  const readCalls=[];
  let revision='epoch:10';
  const handle=serveMonitor({projectUrl:'https://test.invalid',serviceKey:'service',cronSecret:'private',
    fetcher:async (url,options)=>{
      const args=JSON.parse(options.body);
      readCalls.push(args);
      const times=Object.fromEntries(['total',...operators.map(o=>o.id)].map(id=>[id,'2026-12-16T14:00:00Z']));
      const base={boards:11,capturedAt:'2026-12-16T14:00:00Z',times,revision,historyRevision:revision,collection:{provider:'supabase',intervalSeconds:60,errors:[]}};
      if(args.p_mode==='status')return Response.json(base);
      if(args.p_board){
        const meta=args.p_board==='total'?{contest:{title:'ICT'}}:{...operators.find(o=>o.id===args.p_board),cases:[]};
        return Response.json({...base,delta:false,parts:{[args.p_board]:{metadata:meta,rows:{t1:{id:'t1',rank:1,score:100}}}}});
      }
      return Response.json({...base,delta:true,parts:{total:{metadata:{contest:{title:'ICT'}},rows:{t1:{id:'t1',rank:1,score:105}}}}});
    }});
  const first=await (await handle(new Request('https://test.invalid/ict-monitor/api/latest'))).json();
  assert.equal(first.schemaVersion,1);
  assert.equal(first.operators.length,10);
  assert.equal(first.total[0].score,100);
  const coldReads=readCalls.length;
  assert.equal(coldReads,12); // 1 status + 11 per-board reads
  const second=await (await handle(new Request('https://test.invalid/ict-monitor/api/latest'))).json();
  assert.equal(second.total[0].score,100);
  assert.equal(readCalls.length,coldReads); // Served directly from Edge status + snapshot cache
});

test('compactRow trims trailing null/Hidden padding while preserving public case indices and downstream analytics',()=>{
  const row={
    id:'t1',rank:1,score:80,status:'Pass',submissionId:'s2',submittedAt:'2026-12-16T12:00:00Z',
    times:[4.2,null,5.1,null,null,null],
    statuses:['Pass','Wrong Answer','Pass','Hidden','Hidden','Hidden'],
  };
  const compacted=compactRow(row);
  assert.deepEqual(compacted.times,[4.2,null,5.1]);
  assert.deepEqual(compacted.statuses,['Pass','Wrong Answer','Pass']);
  const failed=compactRow({...row,times:[null,null,null],statuses:['Wrong Answer','Hidden','Hidden']});
  assert.deepEqual(failed.times,[]);
  assert.deepEqual(failed.statuses,['Wrong Answer']);
  const op={
    id:'op',title:'Op',difficulty:2,capturedAt:'2026-12-16T12:05:00Z',
    cases:[
      {id:'c1',index:1,hidden:false,tbest:2.1},
      {id:'c2',index:2,hidden:false,tbest:3.0},
      {id:'c3',index:3,hidden:false,tbest:5.0},
      {id:'c4',index:4,hidden:true,tbest:null},
      {id:'c5',index:5,hidden:true,tbest:null},
    ],
    rows:[compacted],
  };
  assert.equal(publicRows(op,'c1')[0].time,4.2);
  assert.equal(publicRows(op,'c3')[0].time,5.1);
  assert.deepEqual(publicRows(op,'c4'),[]);
  assert.deepEqual(teamCaseGaps([op],'t1').map(g=>g.point.index),[1,3]);
  const prior=compactRow({...row,operatorId:'op',submissionId:'s1',score:90,submittedAt:'2026-12-16T11:00:00Z',times:[2.1,null,5.0,null,null]});
  const [drop]=scoreDrops({total:[{id:'t1',rank:1,score:180}],operators:[op]},[prior]);
  assert.equal(drop.items[0].slower,2);
  assert.equal(drop.items[0].visible,2);
});
