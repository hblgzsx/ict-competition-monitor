import test from 'node:test';
import assert from 'node:assert/strict';
import {chartAxes,mergeLiveSubmissions,scorePoints} from '../lib/score-trend.mjs';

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

test('mergeLiveSubmissions overlays current operator boards without duplicating or regressing newer archive rows',()=>{
  const archive={
    'op1:t1:s1':{id:'t1',operatorId:'op1',operator:'Op1',submissionId:'s1',score:0,status:'Running',submittedAt:'2026-12-16T10:00:00Z',firstObservedAt:'2026-12-16T10:00:10Z',lastObservedAt:'2026-12-16T10:00:10Z'},
    'op1:t1:s0':{id:'t1',operatorId:'op1',operator:'Op1',submissionId:'s0',score:75,status:'Pass',submittedAt:'2026-12-16T09:00:00Z',firstObservedAt:'2026-12-16T09:01:00Z',lastObservedAt:'2026-12-16T09:01:00Z'},
    'op2:t1:s2':{id:'t1',operatorId:'op2',operator:'Op2',submissionId:'s2',score:98,status:'Pass',submittedAt:'2026-12-16T11:00:00Z',firstObservedAt:'2026-12-16T11:00:05Z',lastObservedAt:'2026-12-16T11:05:00Z'},
  };
  const operators=[
    {id:'op1',title:'Op1',capturedAt:'2026-12-16T10:01:00Z',rows:[
      {id:'t1',submissionId:'s1',score:92.5,status:'Pass',submittedAt:'2026-12-16T10:00:00Z'},
      {id:'t2',submissionId:'s3',score:88,status:'Pass',submittedAt:'2026-12-16T10:00:50Z'},
    ]},
    {id:'op2',title:'Op2',capturedAt:'2026-12-16T11:01:00Z',rows:[
      {id:'t1',submissionId:'s2',score:50,status:'Running',submittedAt:'2026-12-16T11:00:00Z'},
    ]},
  ];
  const merged=mergeLiveSubmissions(archive,operators);
  assert.equal(Object.keys(merged).length,4);
  assert.equal(merged['op1:t1:s1'].score,92.5);
  assert.equal(merged['op1:t1:s1'].status,'Pass');
  assert.equal(merged['op1:t1:s1'].firstObservedAt,'2026-12-16T10:00:10Z');
  assert.equal(merged['op1:t1:s1'].lastObservedAt,'2026-12-16T10:01:00Z');
  assert.equal(merged['op1:t2:s3'].operator,'Op1');
  assert.equal(merged['op2:t1:s2'].score,98);
  const cold=mergeLiveSubmissions(null,operators);
  assert.equal(Object.keys(cold).length,3);
  assert.equal(cold['op1:t1:s1'].score,92.5);
});
