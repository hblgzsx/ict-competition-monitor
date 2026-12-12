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
