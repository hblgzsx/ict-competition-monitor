import test from 'node:test';
import assert from 'node:assert/strict';
import {mergeSamples,trendStats,trendValue} from '../lib/total-trend.mjs';
import {scoreDrops} from '../lib/score-drops.mjs';

test('total history aligns target gaps by time and skips jumps over missing observations',()=>{
  const sample=(at,score,rank,cut)=>({at,teams:[[rank,score],null],cut});
  const first=sample(0,0,10,1);
  const second=sample(60000,2,8,1.5);
  const last=sample(3600000,17,4,null);
  const points=mergeSamples([first,second],[last,second]);
  assert.deepEqual(points,[first,second,last]);
  assert.equal(trendValue(first,0,'score'),0);
  assert.equal(trendValue(second,0,'gap'),0.5);
  assert.equal(trendValue(last,0,'gap'),null);
  assert.equal(trendValue(last,1,'rank'),null);
  assert.deepEqual(trendStats(points),{delta:17,rankDelta:6,gain:{change:2,at:60000},loss:undefined});
});

test('drop ranking separates latest failures and awards from weighted score declines',()=>{
  const row={id:'A',operatorId:'op',rank:1,status:'Pass',score:70,submissionId:'latest',submittedAt:'2026-12-12T12:00:00Z'};
  const op={id:'op',difficulty:3,capturedAt:'2026-12-12T13:00:00Z',cases:[],rows:[row]};
  const data={total:[{id:'A',rank:1,score:240}],operators:[op]};
  const best={...row,submissionId:'best',submittedAt:'2026-12-12T10:00:00Z',score:80};
  const rows=[best,{...best,score:99,submissionId:'latest'},
    {...best,score:100,submissionId:'too-old',submittedAt:'2026-12-08T10:00:00Z'},
    {...best,score:100,submissionId:'future',submittedAt:'2026-12-12T12:01:00Z'}];
  const [team]=scoreDrops(data,rows);
  assert.equal(team.drop,30);
  assert.equal(team.award,30);
  assert.equal(team.inSync,true);
  assert.equal(scoreDrops(data,rows,{repeat:true}).length,0);
  rows.push({...best,submissionId:'another'});
  assert.equal(scoreDrops(data,rows,{repeat:true})[0].drop,30);
  op.rows=[{...row,status:'Wrong Answer',score:0}];
  assert.equal(scoreDrops(data,rows).length,0);
  assert.equal(scoreDrops(data,rows,{failMode:true})[0].drop,240);
});
