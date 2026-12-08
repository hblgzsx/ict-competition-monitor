import operators from '../data/operators.json';
import {totalRanking} from '../lib/model.mjs';
import {changesInTBest} from '../lib/native-page.mjs';
import {archiveDeltaSQL} from './native-sql.mjs';
const source='https://cannjudge.cn',contestId='6a9e2d04bf41025d60f21804',until=Date.parse('2027-03-04T16:05:00Z');
async function get(path){const r=await fetch(source+path,{signal:AbortSignal.timeout(18000),headers:{Accept:'application/json','User-Agent':'ICT-Monitor-D1/2.0'}});if(!r.ok)throw Error('官方 HTTP '+r.status);return r.json()}
async function collect(env,id){
 const db=env.DB,at=new Date().toISOString();
 if(id==='total'){
  const [raw,contest]=await Promise.all([get('/api/submissions/contest/'+contestId+'/stats'),get('/api/contests/'+contestId)]);
  if(!Array.isArray(raw)||!raw.length)throw Error('总榜空白，保留快照');
  const total=totalRanking(raw).map(({id,name,rank,score,passCount,attemptCount,submissionCount})=>({id,name,rank,score,passCount,attemptCount,submissionCount}));
  await db.prepare(`INSERT INTO native_head VALUES('total',?1,?2,NULL) ON CONFLICT(id) DO UPDATE SET at=excluded.at,payload=excluded.payload,error=NULL WHERE excluded.at>=native_head.at`).bind(at,JSON.stringify({schemaVersion:1,capturedAt:at,total,contest:{id:contestId,title:contest.title,endTime:contest.end_time,rule:contest.scoring_rule}})).run();return;
 }
 const meta=operators.find(o=>o.id===id);if(!meta)throw Error('未知算子');
 const before=await db.prepare('SELECT json_extract(payload,\'$.cases\') cases FROM native_head WHERE id=?').bind(id).first('cases');
 const chunks=[],deltas=[],ids=new Set(),holders=new Map();let first;
 for(let page=1;page<=(first?.pages??1);page+=2){
  const r=await fetch(env.PAGE_URL+'/'+id+'?page='+page,{headers:{Authorization:'Bearer '+env.ADMIN_TOKEN},signal:AbortSignal.timeout(45000)}),body=await r.text();if(!r.ok)throw Error(body.slice(0,200));
  const a=body.indexOf('\n'),b=body.indexOf('\n',a+1);if(a<0||b<0)throw Error('分页处理响应不完整');
  const info=JSON.parse(body.slice(0,a));first??=info;
  if(info.total!==first.total||info.pages!==first.pages||info.signature!==first.signature)throw Error('分页期间队伍数或基准改变');
  for(const id of info.ids){if(ids.has(id))throw Error('分页重复队伍');ids.add(id)}
  for(const h of info.holders)holders.set(h.caseId,[...(holders.get(h.caseId)??[]),...h.teams]);
  chunks.push(body.slice(a+2,b-1));const delta=body.slice(b+2,-1);if(delta)deltas.push(delta);
 }
 if(ids.size!==first.total)throw Error('分页不完整，保留有效快照');
 const rows='['+chunks.filter(Boolean).join(',')+']',changes='['+deltas.join(',')+']',events=changesInTBest(id,meta.title,at,first.cases,before?JSON.parse(before):[],holders);
 await db.batch([
  db.prepare(archiveDeltaSQL).bind(id,changes,meta.title,at),
  db.prepare(`INSERT OR IGNORE INTO native_events(key,payload) SELECT ?1||':'||?2||':'||json_extract(value,'$.caseId'),value FROM json_each(?3) WHERE ?2>=coalesce((SELECT at FROM native_head WHERE id=?1),'')`).bind(id,at,JSON.stringify(events)),
  db.prepare(`INSERT INTO native_head VALUES(?1,?2,json_set(?3,'$.capturedAt',?2,'$.cases',json(?4),'$.rows',json(?5)),NULL) ON CONFLICT(id) DO UPDATE SET at=excluded.at,payload=excluded.payload,error=NULL WHERE excluded.at>=native_head.at`).bind(id,at,JSON.stringify(meta),JSON.stringify(first.cases),rows)
 ]);
}
export default {async fetch(request,env){
 if(!env.ADMIN_TOKEN||request.headers.get('Authorization')!=='Bearer '+env.ADMIN_TOKEN)return new Response('Unauthorized',{status:401});
 const id=new URL(request.url).pathname.slice(1);if(Date.now()>until)return new Response('赛事已结束',{status:410});
 try{await collect(env,id);return Response.json({ok:true,id})}catch(error){await env.DB.prepare('UPDATE native_head SET error=? WHERE id=?').bind(JSON.stringify({at:new Date().toISOString(),message:error.message}),id).run();return Response.json({error:error.message,id},{status:503})}
}};
