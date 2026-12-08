export const cloudEndpoint='https://ict-d1-monitor.cann-ranking-monitor.workers.dev';
async function json(url,fetcher){const response=await fetcher(url,{cache:'no-store',signal:AbortSignal.timeout(20000)});if(!response.ok)throw Error('HTTP '+response.status);const value=await response.json();if(response.headers.get('X-ICT-Source')==='github')value.collection={...value.collection,provider:'github',intervalSeconds:60};return value}
export async function latestSnapshot(previous,{fetcher=fetch}={}){
 try{
  const status=await json(cloudEndpoint+'/api/status',fetcher);if(previous?.revision&&status.revision===previous.revision)return {...previous,connection:'live',collection:{...previous.collection,...status.collection,errors:status.collection?.errors??status.errors??[]}};
  const pinned=/^[a-f0-9]{40}$/.test(status.snapshotCommit??'')?'?snapshot='+status.snapshotCommit:'';
  const next=await json(cloudEndpoint+'/api/latest'+pinned,fetcher);if(next.schemaVersion!==1||next.operators?.length!==10)throw Error('分钟快照不完整');return {...next,connection:'live'};
 }catch(error){
  try{if(previous){const status=await json('./data/status.json?t='+Date.now(),fetcher);if(status.capturedAt===previous.capturedAt)return {...previous,connection:'backup',connectionError:error.message}}const next=await json('./data/latest.json?t='+Date.now(),fetcher);if(next.schemaVersion!==1||next.operators?.length!==10)throw Error('备用快照不完整');if(previous&&Date.parse(previous.capturedAt)>Date.parse(next.capturedAt))return {...previous,connection:'backup',connectionError:error.message};return {...next,connection:'backup',connectionError:error.message}}catch{if(previous)return {...previous,connection:'backup',connectionError:error.message};throw error}
 }
}
export async function historySnapshot({fetcher=fetch}={}){try{return await json(cloudEndpoint+'/api/archive',fetcher)}catch{return json('./data/archive.json?t='+Date.now(),fetcher)}}
