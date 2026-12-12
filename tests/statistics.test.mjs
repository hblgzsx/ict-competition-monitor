import assert from 'node:assert/strict';
import test from 'node:test';
import {distribution,breakdown} from '../lib/statistics.mjs';
import {latestSnapshot} from '../lib/live-source.mjs';

test('distribution covers score boundaries exactly once and counts zero but not null',()=>{
  const {bins,median}=distribution([100,0,null,100.01,200].map(score=>({score})),100);
  assert.deepEqual(bins.map(b=>b.rows.length),[1,1,2]);
  assert.ok(Math.abs(median-100.005)<1e-8);
});
test('operator differences keep rank awards separate and missing values unknown',()=>{
  const a={id:'a',rank:1,status:'Pass',score:91.12};
  const b={id:'b',rank:2,status:'Pass',score:90.01};
  const rows=breakdown([{difficulty:2,rows:[a,b]},{difficulty:1,rows:[a]}],a,b);
  assert.equal(rows[0].diff,2.22);
  assert.equal(rows[0].award,20);
  assert.equal(rows[1].diff,null);
});
test('transient 503 is retried once before falling back to Pages',async()=>{
  let calls=0;
  const snapshot=await latestSnapshot(null,{fetcher:async()=>++calls===1?
    new Response('',{status:503}):Response.json({schemaVersion:1,operators:Array(10).fill({}),capturedAt:'2026-12-12T15:30:00Z'})});
  assert.equal(calls,2);
  assert.equal(snapshot.connection,'live');
});

import {raceChanges,raceTeams} from '../lib/replay.mjs';
test('race follows distinct peers and excludes gaps from rank changes',()=>{
  const teams=Array.from({length:20},(_,i)=>({rank:i+1,id:i+1}));
  assert.deepEqual(raceTeams(teams,teams[8],teams[9],10).map(t=>t.rank),[9,10,11,8,12]);
  const sample=(at,rank)=>({at,teams:[[rank,500]]});
  assert.deepEqual(raceChanges([sample(0,5),sample(60000,3),sample(960000,8),sample(1020000,8)]),[1]);
});

import {project} from '../lib/history-pool.mjs';
test('chart cache selects and reorders submissions by team ID',()=>{
  const rows=[{at:123,cut:87,teams:[[1,98],null,[2,94]]}];
  assert.deepEqual(project({ids:['t','u','v'],rows},['v','t']),[{at:123,cut:87,teams:[[2,94],[1,98]]}]);
});
