import {readFile,writeFile,mkdir,rename} from 'node:fs/promises';
import {normalizeOperator,totalRanking,mergeArchive} from '../lib/model.mjs';
import {mapConcurrent} from '../lib/concurrency.mjs';
import {stableOperator} from '../lib/collect-resilience.mjs';
import {compactRow} from '../lib/supabase-snapshot.mjs';
const root=new URL('../',import.meta.url),operators=JSON.parse(await readFile(new URL('data/operators.json',root))),contestId='6a9e2d04bf41025d60f21804',origin='https://cannjudge.cn';
async function json(path){let error;for(let attempt=0;attempt<3;attempt++){try{const r=await fetch(origin+path,{headers:{Accept:'application/json','User-Agent':'ICT-Monitor/1.0 public ranking observer'},signal:AbortSignal.timeout(30000)});if(!r.ok){const e=Error('HTTP '+r.status+' '+path);e.status=r.status;throw e}return await r.json()}catch(e){error=e;if(e.status===401||e.status===403||e.status===429)throw e;if(attempt<2)await new Promise(r=>setTimeout(r,1000*(attempt+1)))}}throw error}
const capturedAt=new Date().toISOString();let previous=null;try{previous=JSON.parse(await readFile(new URL('data/archive.json',root)))}catch{}
const [contest,total]=await Promise.all([json('/api/contests/'+contestId),json('/api/submissions/contest/'+contestId+'/stats')]);if(!Array.isArray(total)||!total.length)throw Error('总榜空白或封榜，保留已有数据');
const results=await mapConcurrent(operators,3,meta=>stableOperator(meta,async meta=>{
 const path='/api/problems/'+meta.id+'/ranking',first=await json(path+'?page=1&size=100'),rows=[...(first.rows??[])];if(!Number.isInteger(first.pages)||first.pages<1||first.pages>100||!first.total)throw Error('异常分页');
 if(first.pages>1){
  const casesSignature=JSON.stringify(first.testcases);
  const pages=Array.from({length:first.pages-1},(_,index)=>index+2);
  const rest=await mapConcurrent(pages,4,async page=>{
   const next=await json(path+'?page='+page+'&size=100');
   if(next.total!==first.total||JSON.stringify(next.testcases)!==casesSignature)throw Error(meta.title+' 采集过程中榜单或基准变化，请下轮重试');
   return next.rows??[];
  });
  for(const pageRows of rest)rows.push(...pageRows);
 }
 console.log(meta.title,rows.length+' 队',first.pages+' 页');return normalizeOperator(meta,{...first,rows},new Date().toISOString());
},previous?.operators.find(o=>o.id===meta.id),{attempts:3,delayMs:300,onRetry:(error,attempt)=>console.warn(meta.title+' 第'+attempt+'次完整分页失败：'+error.message)}));
const errors=results.filter(o=>o.collectionError).map(o=>({operator:o.title,...o.collectionError}));
const compactOperators=results.map(op=>({...op,rows:op.rows.map(compactRow)}));
const current={schemaVersion:1,capturedAt:capturedAt,revision:'fallback:'+new Date().toISOString(),captureStartedAt:capturedAt,collection:{provider:'github',intervalSeconds:60,errors},contest:{id:contestId,title:contest.title,endTime:contest.end_time,rule:contest.scoring_rule,visibleTestcaseCount:contest.visible_testcase_count},total:totalRanking(total),operators:compactOperators},rawArchive=mergeArchive(previous,current);
const archive={...rawArchive,submissions:Object.fromEntries(Object.entries(rawArchive.submissions).map(([k,v])=>[k,compactRow(v)]))};
// Preserve the last complete cloud cursor without labeling this fallback as a cloud snapshot.
archive.historyBaseRevision=previous?.historyRevision??previous?.historyBaseRevision;
await mkdir(new URL('data/',root),{recursive:true});
for(const [name,value] of [['archive.json',archive],['latest.json',current],['status.json',{capturedAt:current.capturedAt,revision:current.revision,provider:'github',teams:current.total.length,operators:results.length}]]){const file=new URL('data/'+name,root),temp=new URL(file.href+'.tmp');await writeFile(temp,JSON.stringify(value));await rename(temp,file)}
console.log('完整采集完成',current.total.length+' 队',Object.keys(archive.submissions).length+' 份已观测提交');
