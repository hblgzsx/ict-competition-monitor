import operators from '../data/operators.json';
import {mapConcurrent} from '../lib/concurrency.mjs';
const ids=['total',...operators.map(o=>o.id)],until=Date.parse('2027-03-04T16:05:00Z');
const headers={'Content-Type':'application/json; charset=utf-8','Access-Control-Allow-Origin':'*','Access-Control-Allow-Methods':'GET, OPTIONS','Access-Control-Expose-Headers':'X-ICT-Source','X-ICT-Source':'cloudflare-d1','Cache-Control':'no-store'};
const json=(d,status=200)=>new Response(JSON.stringify(d),{status,headers});
async function state(env){const {results}=await env.DB.prepare('SELECT id,at,error FROM native_head ORDER BY id').all(),lookup=new Map(results.map(r=>[r.id,r]));if(ids.some(id=>!lookup.has(id)))throw Error('D1迁移初始化未完成');const ordered=ids.map(id=>lookup.get(id));return {capturedAt:ordered.map(r=>r.at).sort()[0],revision:'d1:'+ordered.map(r=>r.at).join('|'),collection:{provider:'cloudflare-d1',intervalSeconds:60,errors:ordered.filter(r=>r.error).map(r=>({operator:operators.find(o=>o.id===r.id)?.title??'总榜',...JSON.parse(r.error)}))}}}
function streamData(env,metadata,archive=false){
 const encoder=new TextEncoder();return new ReadableStream({async start(controller){const emit=s=>controller.enqueue(encoder.encode(s));try{
  const total=await env.DB.prepare("SELECT payload FROM native_head WHERE id='total'").first('payload');emit(total.slice(0,-1)+',"capturedAt":'+JSON.stringify(metadata.capturedAt)+',"revision":'+JSON.stringify(metadata.revision)+',"collection":'+JSON.stringify(metadata.collection)+',"operators":[');
  for(let i=0;i<operators.length;i++){const op=await env.DB.prepare('SELECT payload FROM native_head WHERE id=?').bind(operators[i].id).first('payload');emit((i?',':'')+op)}emit(']');
  if(archive){emit(',"submissions":{');let cursor='',first=true;while(true){const {results}=await env.DB.prepare('SELECT key,payload,first_at,last_at FROM native_submissions WHERE key>? ORDER BY key LIMIT 2000').bind(cursor).all();if(!results.length)break;for(const r of results){emit((first?'':',')+JSON.stringify(r.key)+':'+r.payload.slice(0,-1)+',"firstObservedAt":'+JSON.stringify(r.first_at)+',"lastObservedAt":'+JSON.stringify(r.last_at)+'}');first=false}cursor=results.at(-1).key}emit('},"events":[');cursor='';first=true;while(true){const {results}=await env.DB.prepare('SELECT key,payload FROM native_events WHERE key>? ORDER BY key LIMIT 1000').bind(cursor).all();if(!results.length)break;for(const r of results){emit((first?'':',')+r.payload);first=false}cursor=results.at(-1).key}emit('],"startedAt":'+JSON.stringify(await env.DB.prepare("SELECT value FROM native_meta WHERE key='startedAt'").first('value')))}emit('}');controller.close();
 }catch(error){controller.error(error)}}});
}
async function sample(env){
 if(Date.now()>until||env.PAUSED==='true')return;
 const now=Date.now(),at=new Date(now).toISOString(),lease=String(now+600000),lock=await env.DB.prepare(`INSERT INTO native_meta VALUES('samplingLease',?1) ON CONFLICT(key) DO UPDATE SET value=excluded.value WHERE CAST(native_meta.value AS INTEGER)<?2`).bind(lease,now).run();
 if(!lock.meta.changes)return [{skipped:'previous-cycle-running'}];
 try{
  const results=await mapConcurrent(ids,3,async id=>{
   let result;
   try{const r=await fetch(env.COLLECTOR_URL+'/'+id,{headers:{Authorization:'Bearer '+env.ADMIN_TOKEN},signal:AbortSignal.timeout(150000)}),body=await r.text();result={id,status:r.status,...(!r.ok?{error:body.slice(0,400)}:{})}}catch(error){result={id,status:503,error:error.message}}
   if(result.status!==200)try{await env.DB.prepare('UPDATE native_head SET error=? WHERE id=? AND at<=?').bind(JSON.stringify({at,message:result.error}),id,at).run()}catch(error){console.error('采集状态保存失败',error.message)}
   return result;
  });
  console.log(JSON.stringify({kind:'native-d1-sample',at:new Date().toISOString(),seconds:(Date.now()-now)/1000,results}));return results;
 }finally{await env.DB.prepare("DELETE FROM native_meta WHERE key='samplingLease' AND value=?").bind(lease).run()}
}
export default {
 async scheduled(event,env,ctx){ctx.waitUntil(sample(env))},
 async fetch(request,env,ctx){if(request.method==='OPTIONS')return new Response(null,{headers});const path=new URL(request.url).pathname;
  if(path==='/internal/sample'&&request.method==='POST'&&env.ADMIN_TOKEN&&request.headers.get('Authorization')==='Bearer '+env.ADMIN_TOKEN){const results=await sample(env);return json({results})}
  if(request.method!=='GET')return json({error:'只读接口'},405);
  try{const metadata=await state(env);if(path==='/api/status')return json(metadata);if(path==='/api/latest'||path==='/api/archive')return new Response(streamData(env,metadata,path==='/api/archive'),{headers});return json({error:'Not found'},404)}catch(error){return json({error:error.message,provider:'cloudflare-d1'},503)}
 }
};
