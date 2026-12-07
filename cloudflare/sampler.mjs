import {normalizeOperator,totalRanking,mergeArchive} from '../lib/model.mjs';
export const origin='https://cannjudge.cn',contestId='6a9e2d04bf41025d60f21804';
export async function sourceJSON(path,fetcher=fetch){
 const response=await fetcher(origin+path,{headers:{Accept:'application/json','User-Agent':'ICT-Monitor/2.0 public ranking observer'},signal:AbortSignal.timeout(20000)});
 if(!response.ok){const error=Error('官方接口 HTTP '+response.status);error.retryAfter=Number(response.headers.get('Retry-After'));throw error}
 return response.json();
}
export async function collectOperator(meta,{fetcher=fetch,now=()=>new Date().toISOString()}={}){
 const path='/api/problems/'+meta.id+'/ranking',first=await sourceJSON(path+'?page=1&size=100',fetcher),rows=[...(first.rows??[])];
 if(!Number.isInteger(first.pages)||first.pages<1||first.pages>40||!first.total)throw Error('榜单为空或分页异常');
 for(let page=2;page<=first.pages;page++){const next=await sourceJSON(path+'?page='+page+'&size=100',fetcher);if(next.total!==first.total||JSON.stringify(next.testcases)!==JSON.stringify(first.testcases))throw Error('采集期间基准或队伍数改变，保留有效快照');rows.push(...next.rows)}
 return normalizeOperator(meta,{...first,rows},now());
}
export async function collectTotal({fetcher=fetch,now=()=>new Date().toISOString()}={}){
 const contest=await sourceJSON('/api/contests/'+contestId,fetcher),rows=await sourceJSON('/api/submissions/contest/'+contestId+'/stats',fetcher);
 if(!Array.isArray(rows)||!rows.length)throw Error('总榜为空或封榜，保留已有数据');
 return {schemaVersion:1,capturedAt:now(),contest:{id:contestId,title:contest.title,endTime:contest.end_time,rule:contest.scoring_rule,visibleTestcaseCount:contest.visible_testcase_count},total:totalRanking(rows)};
}
export function operatorUpdate(previous,current){return mergeArchive(previous,{capturedAt:current.capturedAt,operators:[current],total:[]})}
export const nextDelay=(failures,retryAfter=0)=>Math.max(60000,Math.min(900000,60000*2**Math.min(failures,4)),Math.min(retryAfter*1000,3600000));
