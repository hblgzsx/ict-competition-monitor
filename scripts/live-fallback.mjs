import {gzipSync} from 'node:zlib';
import {setTimeout as wait} from 'node:timers/promises';
import {appendFile} from 'node:fs/promises';
import {collectTotal,collectOperator} from '../cloudflare/sampler.mjs';
import {mapConcurrent} from '../lib/concurrency.mjs';
import {stableOperator} from '../lib/collect-resilience.mjs';
import {needsRelay} from '../lib/relay.mjs';
import {cloudEndpoint} from '../lib/live-source.mjs';
import operators from '../data/operators.json' with {type:'json'};

const minutes=Number(process.env.DURATION_MINUTES??45);
if(!Number.isInteger(minutes)||minutes<1||minutes>45)throw Error('单轮时长必须为 1 至 45 分钟');
const token=process.env.ICT_STANDBY_TOKEN;
if(!token)throw Error('缺少备用采集配置');
const stop=Date.now()+minutes*60000;
const deadline=Date.parse('2027-03-04T16:05:00Z');
const intervalMs=60000;


async function standby(body){
  const response=await fetch(cloudEndpoint+'/internal/standby',{
    method:body?'POST':'GET',body,redirect:'error',
    headers:{Authorization:'Bearer '+token,'Content-Type':'application/octet-stream'},
    signal:AbortSignal.timeout(40000),
  });
  if(response.status===409)return {busy:true};
  if(!response.ok)throw Error('Supabase standby HTTP '+response.status);
  return response.json();
}

async function collect(){
  const boards=await mapConcurrent(operators,3,meta=>stableOperator(meta,collectOperator,null,{attempts:3,delayMs:300}));
  const {capturedAt,contest,total}=await stableOperator({id:'total'},()=>collectTotal(),null,{attempts:2,delayMs:250});
  const rows=total.map(({id,name,score,rank,passCount,attemptCount,submissionCount})=>
    ({id,name,score,rank,passCount,attemptCount,submissionCount}));
  return gzipSync(JSON.stringify({capturedAt,contest,total:rows,operators:boards}));
}

async function checkOnce(){
  const state=await standby();
  if(state.stopped||!state.needed){
    console.log('Primary collector is current. Standby idle.');
    return;
  }
  const body=await collect();
  let result=await standby(body);
  for(let attempt=0;result.busy&&attempt<6;attempt++){
    await wait(5000);
    result=await standby(body);
  }
  if(result.needed===false)return;
  if(result.busy)throw Error('Primary collector still holds the writer lease');
  console.log(new Date().toISOString(),'Standby boards saved:',result.saved,'of 11');
}

while(Date.now()<stop&&Date.now()<deadline){
  const start=Date.now();
  try{
    await checkOnce();
  }catch(error){
    console.error(new Date().toISOString(),error.message);
  }
  const delay=Math.max(0,intervalMs-(Date.now()-start));
  if(Date.now()+delay>=Math.min(stop,deadline))break;
  await wait(delay);
}
if(process.env.GITHUB_OUTPUT){
  await appendFile(process.env.GITHUB_OUTPUT,'relay='+needsRelay({deadline})+'\n');
}
