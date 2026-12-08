import test from 'node:test';
import assert from 'node:assert/strict';
import {compareRanking,meetsChangeFilter,rankingTarget,rivalCircle,rankBand} from '../lib/ranking-insights.mjs';

test('ranking changes keep rank movement independent of score and recognize new entries',()=>{
  const rows=[{id:'a',rank:2,score:90},{id:'b',rank:3,score:0},{id:'new',rank:4,score:null}];
  const changes=compareRanking(rows,{a:[5,95],b:[1,0]});
  assert.deepEqual(changes.get('a'),{rankDelta:3,scoreDelta:-5,newEntry:false});
  assert.ok(meetsChangeFilter(changes.get('a'),'up'));
  assert.ok(meetsChangeFilter(changes.get('a'),'loss'));
  assert.ok(meetsChangeFilter(changes.get('b'),'down'));
  assert.ok(meetsChangeFilter(changes.get('new'),'new'));
  assert.equal(compareRanking(rows,null).size,0);
});

test('target tracks real rank even in a score tie and rivals do not duplicate nearby teams',()=>{
  const rows=[
    {id:'a',rank:1,score:90},{id:'b',rank:2,score:90},{id:'c',rank:3,score:80},
    {id:'d',rank:4,score:75},{id:'e',rank:5,score:65},
  ];
  assert.deepEqual(rankingTarget(rows,rows[1],1),{target:rows[0],ranks:1,points:0,reached:false});
  assert.equal(rankingTarget(rows,rows[1],3).reached,true);
  assert.deepEqual(rivalCircle(rows,'b',['c','e','missing'],1).map(row=>row.id),['a','c','e','missing']);
  assert.equal(rankBand(10,100),'top');
  assert.equal(rankBand(11,100),'upper');
  assert.equal(rankBand(null,100),'');
});
