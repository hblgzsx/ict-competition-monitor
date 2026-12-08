import operators from '../data/operators.json';
import {normalizePageSQL,casesSQL,validateSQL,eventsSQL,archiveSQL} from './native-sql.mjs';
const source='https://cannjudge.cn',contestId='6a9e2d04bf41025d60f21804',until=Date.parse('2027-03-04T16:05:00Z');
async function text(path){const r=await fetch(source+path,{signal:AbortSignal.timeout(18000),headers:{Accept:'application/json','User-Agent':'ICT-Monitor-D1/1.0'}});if(!r.ok)throw Error('官方 HTTP '+r.status);return r.text()}
async function collect(env,id){
 const db=env.DB,at=new Date().toISOString();
 if(id==='total'){
  const body=await text('/api/submissions/contest/'+contestId+'/stats');
  const result=await db.prepare(`WITH ranked AS (SELECT value,row_number() OVER(ORDER BY json_extract(value,'$.score') DESC,json_extract(value,'$.passCount') DESC,json_extract(value,'$.submissionCount')) rank FROM json_each(?1)) SELECT json_group_array(json_set(value,'$.id',coalesce(json_extract(value,'$.team._id'),json_extract(value,'$.team_object_id'),json_extract(value,'$.user_id')),'$.name',coalesce(json_extract(value,'$.team.team_name'),json_extract(value,'$.user.nickname')),'$.rank',rank)) rows,count(*) n FROM ranked`).bind(body).first();
  if(!result?.n)throw Error('总榜空白，保留快照');
  const contest=await text('/api/contests/'+contestId);
  await db.prepare(`INSERT INTO native_head VALUES('total',?1,json_object('schemaVersion',1,'capturedAt',?1,'total',json(?2),'contest',json_object('id',?3,'title',json_extract(?4,'$.title'),'endTime',json_extract(?4,'$.end_time'),'rule',json_extract(?4,'$.scoring_rule'))),NULL) ON CONFLICT(id) DO UPDATE SET at=excluded.at,payload=excluded.payload,error=NULL`).bind(at,result.rows,contestId,contest).run();return;
 }
 const meta=operators.find(o=>o.id===id);if(!meta)throw Error('未知算子');
 const chunks=[],path='/api/problems/'+id+'/ranking',first=await text(path+'?page=1&size=100');
 const info=await db.prepare(`SELECT json_extract(?1,'$.total') total,json_extract(?1,'$.pages') pages,json_extract(?1,'$.testcases') cases`).bind(first).first();
 if(!Number.isInteger(info.pages)||info.pages<1||info.pages>30||!info.total||!info.cases)throw Error('分页空白或异常');
 const normalize=async body=>{const normalized=await db.prepare(normalizePageSQL).bind(body,info.cases).first('rows');chunks.push(normalized.slice(1,-1))};
 await normalize(first,1);
 for(let page=2;page<=info.pages;page++){
  const body=await text(path+'?page='+page+'&size=100'),check=await db.prepare(`SELECT json_extract(?1,'$.total') total,json_extract(?1,'$.testcases') cases`).bind(body).first();
  if(check.total!==info.total||check.cases!==info.cases)throw Error('分页期间队伍数或基准改变');await normalize(body,page);
 }
 const rows='['+chunks.filter(Boolean).join(',')+']';
 const check=await db.prepare(validateSQL).bind(rows).first();if(check.n!==info.total||check.unique_n!==info.total||check.missing)throw Error('分页重复或不完整，保留有效快照');
 const cases=await db.prepare(casesSQL).bind(first).first('cases');
 // One atomic batch: ledger and visible head move together only after full validation.
 await db.batch([
  db.prepare(archiveSQL).bind(id,rows,meta.title,at),
  db.prepare(eventsSQL).bind(id,at,meta.title,cases,rows),
  db.prepare(`INSERT INTO native_head VALUES(?1,?2,json_set(?3,'$.capturedAt',?2,'$.cases',json(?4),'$.rows',json(?5)),NULL) ON CONFLICT(id) DO UPDATE SET at=excluded.at,payload=excluded.payload,error=NULL`).bind(id,at,JSON.stringify(meta),cases,rows)
 ]);
}
export default {async fetch(request,env){const id=new URL(request.url).pathname.slice(1);if(Date.now()>until)return new Response('赛事已结束',{status:410});try{await collect(env,id);return Response.json({ok:true,id})}catch(error){await env.DB.prepare('UPDATE native_head SET error=? WHERE id=?').bind(JSON.stringify({at:new Date().toISOString(),message:error.message}),id).run();await env.DB.prepare('DELETE FROM native_page WHERE operator=?').bind(id).run();return Response.json({error:error.message,id},{status:503})}}};
