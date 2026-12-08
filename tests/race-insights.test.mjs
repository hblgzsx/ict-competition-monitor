import test from 'node:test';
import assert from 'node:assert/strict';
import {HOUR_MS,activeTeams,submissionActivity,teamCaseGaps,topScores} from '../lib/race-insights.mjs';

test('submission activity groups observed rows by actual submission hour and excludes unavailable times',()=>{
  const now=Date.parse('2026-12-09T04:34:00Z');
  const hour=Date.parse('2026-12-09T04:00:00Z');
  const row=(at,id='a')=>({id,name:id,submittedAt:at===null?null:new Date(at).toISOString(),firstObservedAt:new Date(now).toISOString()});
  const first=row(hour-23*HOUR_MS);
  const entries=[first,row(hour-23*HOUR_MS-1),row(hour-1,'b'),row(now),row(now+1),row(null)];
  const hours=submissionActivity(entries,now);
  assert.equal(hours.length,24);
  assert.deepEqual(hours[0].rows,[first]);
  assert.deepEqual(activeTeams(hours.flatMap(bucket=>bucket.rows)).map(team=>[team.id,team.count]),[['a',2],['b',1]]);
  assert.equal(hours.at(-1).rows[0].submittedAt,new Date(now).toISOString());
});

test('gap rankings compare only valid public points and score highlights include the selected team once',()=>{
  const board={id:'op',rows:[{id:'mine',times:[24,7,10,100,19,120]}],cases:[
    {index:1,tbest:12},{index:2,tbest:7},{index:3,tbest:null},{index:4,tbest:10,hidden:true},
    {index:5,tbest:1,unavailable:true},{index:6,tbest:20},
  ]};
  assert.deepEqual(teamCaseGaps([board],'mine').map(({point,ratio})=>[point.index,ratio]),[[6,6],[1,2]]);
  const rows=[{id:'first',score:5},{id:'missing',score:null},{id:'mine',score:0}];
  assert.deepEqual(topScores(rows,'mine',1),[rows[0],rows[2]]);
  assert.deepEqual(topScores(rows,'mine',5),[rows[0],rows[2]]);
});
