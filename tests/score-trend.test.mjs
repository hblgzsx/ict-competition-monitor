import test from 'node:test';
import assert from 'node:assert/strict';
import {chartAxes,scorePoints} from '../lib/score-trend.mjs';

test('historical score trend uses official submission times and preserves numeric zero',()=>{
  const now=Date.parse('2026-12-09T10:00:00Z');
  const row=(submissionId,submittedAt,score,status='Pass')=>({id:'team',operatorId:'op',submissionId,submittedAt,score,status});
  const rows=[
    row('current','2026-12-09T09:30:00Z',82),
    row('zero','2026-12-09T09:15:00Z',0,'Wrong Answer'),
    row('last-week','2026-12-03T11:00:00Z',91),
    row('other-case','2026-12-09T09:50:00Z',101),
    row('bad-time',null,99),
    row('no-score','2026-12-09T09:50:00Z',null),
    row('future','2026-12-09T10:30:00Z',100),
  ];
  rows[3].operatorId='other';
  assert.deepEqual(scorePoints(rows,'team','op',{now}).map(point=>point.value),[91,0,82]);
  assert.deepEqual(scorePoints(rows,'team','op',{now,period:'day'}).map(point=>point.value),[0,82]);
  assert.deepEqual(scorePoints(rows,'team','op',{now,period:'day',passed:true}).map(point=>point.value),[82]);
});

test('time series positions reflect unequal intervals and single zero scores stay visible',()=>{
  const axes=chartAxes([{timestamp:0,value:18},{timestamp:1,value:18},{timestamp:40,value:96}]);
  assert.equal(axes.x(1),0.025);
  assert.equal(axes.x(40),1);
  assert.ok(axes.y(96)<axes.y(18));
  const single=chartAxes([{timestamp:30,value:0}]);
  assert.equal(single.x(30),0.5);
  assert.ok(Number.isFinite(single.y(0)));
});
