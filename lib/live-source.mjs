export const cloudEndpoint='https://ict-minute-collector.cann-ranking-monitor.workers.dev';
async function json(url,fetcher){const response=await fetcher(url,{cache:'no-store',signal:AbortSignal.timeout(20000)});if(!response.ok)throw Error('HTTP '+response.status);return response.json()}
export async function latestSnapshot(previous,{fetcher=fetch}={}){
 try{
  if(previous?.revision){const status=await json(cloudEndpoint+'/api/status',fetcher);if(status.revision===previous.revision)return {...previous,connection:'live',collection:{...previous.collection,errors:status.errors??[]}}}
  const next=await json(cloudEndpoint+'/api/latest',fetcher);if(next.schemaVersion!==1||next.operators?.length!==10)throw Error('分钟快照不完整');return {...next,connection:'live'};
 }catch(error){
  if(previous?.connection==='live')return {...previous,connection:'backup',connectionError:error.message};
  try{if(previous){const status=await json('./data/status.json?t='+Date.now(),fetcher);if(status.capturedAt===previous.capturedAt)return {...previous,connection:'backup',connectionError:error.message}}const next=await json('./data/latest.json?t='+Date.now(),fetcher);if(next.schemaVersion!==1||next.operators?.length!==10)throw Error('备用快照不完整');if(previous&&Date.parse(previous.capturedAt)>Date.parse(next.capturedAt))return {...previous,connection:'backup',connectionError:error.message};return {...next,connection:'backup',connectionError:error.message}}catch{if(previous)return {...previous,connection:'backup',connectionError:error.message};throw error}
 }
}
export async function historySnapshot({fetcher=fetch}={}){try{return await json(cloudEndpoint+'/api/archive',fetcher)}catch{return json('./data/archive.json?t='+Date.now(),fetcher)}}
