import {DurableObject} from 'cloudflare:workers';
import operators from '../data/operators.json';
import {collectOperator,collectTotal,operatorUpdate,nextDelay} from './sampler.mjs';
import {mapConcurrent} from '../lib/concurrency.mjs';
const site='https://hblgzsx.github.io/ict-competition-monitor';
const until=Date.parse('2027-03-04T16:05:00Z');
const headers={'Content-Type':'application/json; charset=utf-8','Access-Control-Allow-Origin':'*','Access-Control-Expose-Headers':'X-ICT-Source','Cache-Control':'no-store'};
const json=(value,status=200)=>new Response(JSON.stringify(value),{status,headers});
const stub=(env,key)=>env.SAMPLER.get(env.SAMPLER.idFromName(key));
export class MinuteSampler extends DurableObject{
 constructor(ctx,env){super(ctx,env);this.ctx=ctx;this.env=env;this.sql=ctx.storage.sql;this.running=false;this.sql.exec('CREATE TABLE IF NOT EXISTS state (key TEXT PRIMARY KEY,value TEXT NOT NULL)');this.sql.exec('CREATE TABLE IF NOT EXISTS submissions (key TEXT PRIMARY KEY,payload TEXT NOT NULL)');this.sql.exec('CREATE TABLE IF NOT EXISTS events (key TEXT PRIMARY KEY,payload TEXT NOT NULL)')}
 get(key){const r=this.sql.exec('SELECT value FROM state WHERE key=?',key).toArray()[0];return r?JSON.parse(r.value):null}
 put(key,value){this.sql.exec('INSERT INTO state(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value',key,JSON.stringify(value))}
 async ready(){return !!this.get('snapshot')}
 async start(){
  if(this.env.PAUSED==='true'||Date.now()>until)return;
  if(this.starting)return this.starting;
  if(Date.now()-(this.get('lastStartAttempt')??0)<60000)return;
  this.put('lastStartAttempt',Date.now());
  this.starting=(async()=>{await this.bootstrap();await this.importStandby();await this.ensure('total')})().finally(()=>{this.starting=null});return this.starting;
 }
 async ingestHistory(part){
  // Preserve both ledgers when returning from the standby collector.
  for(const [key,row] of Object.entries(part.submissions)){const old=this.sql.exec('SELECT payload FROM submissions WHERE key=?',key).toArray()[0];if(!old)this.sql.exec('INSERT INTO submissions VALUES(?,?)',key,JSON.stringify(row));else{const current=JSON.parse(old.payload);if(Date.parse(row.lastObservedAt)>Date.parse(current.lastObservedAt))this.sql.exec('UPDATE submissions SET payload=? WHERE key=?',JSON.stringify({...row,firstObservedAt:[row.firstObservedAt,current.firstObservedAt].filter(Boolean).sort()[0]}),key)}}
  for(const e of part.events)this.sql.exec('INSERT OR IGNORE INTO events VALUES(?,?)',e.at+':'+e.caseId,JSON.stringify(e));
 }
 async importStandby(){
  if(Date.now()-(this.get('standbyChecked')??0)<300000)return;this.put('standbyChecked',Date.now());
  try{const base='https://raw.githubusercontent.com/hblgzsx/ict-competition-monitor/live/data/',response=await fetch(base+'status.json?t='+Date.now());if(!response.ok)return;const status=await response.json();if(status.revision===this.get('standbyImported'))return;const archiveResponse=await fetch(base+'archive.json?t='+Date.now());if(!archiveResponse.ok)return;const archive=await archiveResponse.json();for(const op of operators)await stub(this.env,op.id).ingestHistory({submissions:Object.fromEntries(Object.entries(archive.submissions).filter(([,r])=>r.operatorId===op.id)),events:archive.events.filter(e=>e.operatorId===op.id)});this.put('standbyImported',status.revision)}catch(error){console.error('Standby history import failed: '+error.message)}
 }
 async bootstrap(){
  try{
   const keys=['total',...operators.map(o=>o.id)];
   const ready=await Promise.all(keys.map(key=>key==='total'?this.ready():stub(this.env,key).ready()));
   if(ready.every(Boolean))return;
   // Parsing and splitting the initial history belongs in a Durable Object,
   // whose CPU allowance supports a large archive, not in the cron handler.
   const response=await fetch(site+'/data/archive.json',{signal:AbortSignal.timeout(30000)});if(!response.ok)throw Error('初始归档读取失败 HTTP '+response.status);const archive=await response.json();
   await this.seed('total',archive);
   for(const meta of operators)await stub(this.env,meta.id).seed(meta.id,{startedAt:archive.startedAt,operators:archive.operators.filter(o=>o.id===meta.id),submissions:Object.fromEntries(Object.entries(archive.submissions).filter(([,r])=>r.operatorId===meta.id)),events:archive.events.filter(e=>e.operatorId===meta.id)});
   this.put('bootstrapError',null);
  }catch(error){this.put('bootstrapError',error.message);throw error}
 }
 async seed(key,archive){if(this.get('snapshot'))return;this.put('key',key);if(key==='total'){const {operators:ignored,submissions:ignored2,events:ignored3,...snapshot}=archive;this.put('snapshot',snapshot)}else{const op=archive.operators[0];this.put('snapshot',op);this.put('startedAt',archive.startedAt??op.capturedAt);for(const [k,r] of Object.entries(archive.submissions??{}))this.sql.exec('INSERT OR IGNORE INTO submissions VALUES(?,?)',k,JSON.stringify(r));for(const e of archive.events??[])this.sql.exec('INSERT OR IGNORE INTO events VALUES(?,?)',e.at+':'+e.caseId,JSON.stringify(e))}}
 async ensure(key,delay=0){if(this.env.PAUSED==='true'||Date.now()>until)return;this.put('key',key);const alarm=await this.ctx.storage.getAlarm();if(alarm===null||alarm<Date.now()-120000)await this.ctx.storage.setAlarm(Date.now()+delay+100)}
 async accept(current){
  const previous=this.get('snapshot'),update=operatorUpdate(previous?{operators:[previous],events:[],submissions:{}}:null,current),oldRows=new Map(previous?.rows.map(r=>[r.id,r])??[]),signature=r=>JSON.stringify([r.submissionId,r.score,r.status,r.submitter,r.submittedAt,r.times,r.statuses]);
  for(const row of current.rows){if(!row.submissionId||oldRows.has(row.id)&&signature(oldRows.get(row.id))===signature(row))continue;const k=current.id+':'+row.id+':'+row.submissionId,old=this.sql.exec('SELECT payload FROM submissions WHERE key=?',k).toArray()[0],value=JSON.parse(old?.payload??'null');this.sql.exec('INSERT INTO submissions VALUES(?,?) ON CONFLICT(key) DO UPDATE SET payload=excluded.payload',k,JSON.stringify({...row,operatorId:current.id,operator:current.title,firstObservedAt:value?.firstObservedAt??current.capturedAt,lastObservedAt:current.capturedAt}))}
  for(const e of update.events)this.sql.exec('INSERT OR IGNORE INTO events VALUES(?,?)',e.at+':'+e.caseId,JSON.stringify(e));this.put('snapshot',current);this.put('error',null);
 }
 async alarm(){
  // Old per-operator alarms expire without rescheduling. Only total performs I/O.
  if(this.get('key')!=='total')return;
  if(this.running||this.env.PAUSED==='true'||Date.now()>until)return;this.running=true;let failures=this.get('failures')??0,delay=60000;const started=Date.now();await this.ctx.storage.setAlarm(started+60000);
  try{this.put('snapshot',await collectTotal());const errors=[];
   await mapConcurrent(operators,3,async meta=>{try{await stub(this.env,meta.id).accept(await collectOperator(meta))}catch(error){errors.push({operator:meta.title,message:error.message})}});
   if(errors.length)throw Error(errors.map(e=>e.operator+': '+e.message).join('; '));this.put('failures',0);this.put('error',null)
  }catch(error){failures++;delay=nextDelay(failures,error.retryAfter);this.put('failures',failures);this.put('error',{at:new Date().toISOString(),message:error.message})}
  finally{this.running=false;if(Date.now()<until)await this.ctx.storage.setAlarm(Math.max(started+delay,Date.now()+1000))}
 }
 async snapshot(){const d=this.get('snapshot');return d?{...d,collectionError:this.get('error')}:null}
 async status(){const d=this.get('snapshot');return {capturedAt:d?.capturedAt??null,error:this.get('error'),bootstrapError:this.get('bootstrapError')}}
 async archive(){return {submissions:Object.fromEntries(this.sql.exec('SELECT key,payload FROM submissions').toArray().map(r=>[r.key,JSON.parse(r.payload)])),events:this.sql.exec('SELECT payload FROM events').toArray().map(r=>JSON.parse(r.payload)),startedAt:this.get('startedAt')}}
 async serve(path){
  try{const data=await current(this.env,this.get('snapshot'));if(path==='latest')return json(data);
   const parts=await Promise.all(operators.map(o=>stub(this.env,o.id).archive()));return json({...data,submissions:Object.assign({},...parts.map(p=>p.submissions)),events:parts.flatMap(p=>p.events).sort((a,b)=>a.at.localeCompare(b.at)),startedAt:parts.map(p=>p.startedAt).filter(Boolean).sort()[0]});
  }catch(error){return json({error:error.message},503)}
 }
}
async function current(env,total){const ops=await Promise.all(operators.map(o=>stub(env,o.id).snapshot()));if(!total||ops.some(o=>!o))throw Error('分钟采集器正在初始化，请使用本站备用快照');const times=[total.capturedAt,...ops.map(o=>o.capturedAt)],sorted=[...times].sort();return {...total,capturedAt:sorted[0],revision:times.join('|'),operators:ops,collection:{intervalSeconds:60,completedAt:sorted.at(-1),errors:[total.collectionError,...ops.map(o=>o.collectionError)].filter(Boolean)}}}
export default {
 async scheduled(controller,env,ctx){ctx.waitUntil((async()=>{
  if(env.PAUSED==='true'||Date.now()>until)return;
  await stub(env,'total').start();
 })())},
 async fetch(request,env,ctx){
  if(request.method==='OPTIONS')return new Response(null,{headers:{...headers,'Access-Control-Allow-Methods':'GET, OPTIONS'}});if(request.method!=='GET')return json({error:'只读接口'},405);
  try{const path=new URL(request.url).pathname;if(path==='/api/status'){const results=await Promise.all(['total',...operators.map(o=>o.id)].map(k=>stub(env,k).status()));if(results.some(r=>!r.capturedAt)){ctx.waitUntil(stub(env,'total').start());return json({error:'采集器初始化中',parts:results},503)}return json({revision:results.map(r=>r.capturedAt).join('|'),capturedAt:results.map(r=>r.capturedAt).sort()[0],intervalSeconds:60,errors:results.map(r=>r.error).filter(Boolean)})}
   if(path==='/api/latest'){const response=await stub(env,'total').serve('latest');if(!response.ok)throw Error('实时读取失败');return response}
   if(path==='/api/archive'){const response=await stub(env,'total').serve('archive');if(!response.ok)throw Error('实时归档读取失败');return response}
   return json({error:'Not found'},404);
  }catch(error){
   const name={'/api/status':'status.json','/api/latest':'latest.json','/api/archive':'archive.json'}[new URL(request.url).pathname];
   if(name)try{
    const base='https://raw.githubusercontent.com/hblgzsx/ict-competition-monitor/',statusResponse=await fetch(base+'live/data/status.json?t='+Date.now(),{signal:AbortSignal.timeout(20000)});if(!statusResponse.ok)throw Error('备用清单读取失败');const manifest=await statusResponse.json();
    if(name==='status.json')return new Response(JSON.stringify({...manifest,collection:{provider:'github',intervalSeconds:60}}),{headers:{...headers,'X-ICT-Source':'github'}});
    const requested=new URL(request.url).searchParams.get('snapshot'),ref=/^[a-f0-9]{40}$/.test(requested??'')?requested:/^[a-f0-9]{40}$/.test(manifest.snapshotCommit??'')?manifest.snapshotCommit:'live',response=await fetch(base+ref+'/data/'+name+'?t='+Date.now(),{signal:AbortSignal.timeout(20000)});if(response.ok)return new Response(response.body,{headers:{...headers,'X-ICT-Source':'github','X-ICT-Fallback-Reason':'Realtime service unavailable'}})
   }catch{}
   return json({error:error.message},503)
  }
 }
};
