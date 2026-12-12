import {supabaseEndpoint} from './supabase-config.mjs';
import {applyBoardChanges,applyHistoryChanges} from './supabase-snapshot.mjs?v=20261209-ranking';
export const cloudEndpoint=supabaseEndpoint||'https://ict-d1-monitor.cann-ranking-monitor.workers.dev';
async function json(url,fetcher,timeout=20000){const response=await fetcher(url,{cache:'no-store',signal:AbortSignal.timeout(timeout)});if(!response.ok)throw Error('HTTP '+response.status);const value=await response.json();if(response.headers.get('X-ICT-Source')==='github')value.collection={...value.collection,provider:'github',intervalSeconds:60};return value}
function checked(snapshot){
  if(snapshot.schemaVersion!==1||snapshot.operators?.length!==10)throw Error('分钟快照不完整');
  return snapshot;
}

export async function latestSnapshot(previous,{fetcher=fetch,onPreview}={}){
  let backup,previewTimer,finished=false;
  const readBackup=()=>backup??=json('./data/latest.json?t='+Date.now(),fetcher).then(checked);
  try{
    if(!previous && supabaseEndpoint){
      // On a slow first visit, let the same-origin backup paint while live data is in flight.
      if(onPreview)previewTimer=setTimeout(async()=>{
        try{
          const snapshot=await readBackup();
          if(!finished)onPreview({...snapshot,connection:'cached'});
        }catch{ /* The live request may still succeed. */ }
      },3000);
      const snapshot=checked(await json(cloudEndpoint+'/api/latest',fetcher));
      return {...snapshot,connection:'live'};
    }
    const status=await json(cloudEndpoint+'/api/status',fetcher);
    const isSupabase=status.collection?.provider==='supabase';
    if(previous?.revision&&status.revision===previous.revision){
      const next=isSupabase?applyBoardChanges(previous,{...status,parts:{}}):previous;
      const collection={...previous.collection,...status.collection,errors:status.collection?.errors??status.errors??[]};
      return {...next,connection:'live',collection};
    }
    let query='';
    if(isSupabase&&previous?.collection?.provider==='supabase'&&previous.revision){
      query='?since='+encodeURIComponent(previous.revision);
    }else if(/^[a-f0-9]{40}$/.test(status.snapshotCommit??'')){
      query='?snapshot='+status.snapshotCommit;
    }
    const packet=await json(cloudEndpoint+'/api/latest'+query,fetcher);
    const next=checked(packet.delta?applyBoardChanges(previous,packet):packet);
    return {...next,connection:'live'};
  }catch(error){
    const fallback=snapshot=>({...snapshot,connection:'backup',connectionError:error.message});
    try{
      if(previous){
        const status=await json('./data/status.json?t='+Date.now(),fetcher);
        if(Date.parse(status.capturedAt)<=Date.parse(previous.capturedAt))return fallback(previous);
      }
      const next=await readBackup();
      if(previous&&Date.parse(previous.capturedAt)>Date.parse(next.capturedAt))return fallback(previous);
      return fallback(next);
    }catch{
      if(previous)return fallback(previous);
      throw error;
    }
  }finally{
    finished=true;
    clearTimeout(previewTimer);
  }
}
export async function historySnapshot({fetcher=fetch,previous}={}){
 try{
  if(!supabaseEndpoint)return await json(cloudEndpoint+'/api/archive',fetcher);
  const url=cloudEndpoint+'/api/history';
  // Keep one streamed base response. Subsequent visits only need the changes since that base.
  if(!previous && globalThis.caches){
    const base=await readHistoryBase(url);
    if(base?.historyRevision)previous=base;
  }
  const since=previous?.historyRevision?'?since='+encodeURIComponent(previous.historyRevision):'';
  const response=await fetcher(url+since,{cache:'no-store',signal:AbortSignal.timeout(60000)});
  if(!response.ok)throw Error('HTTP '+response.status);
  const copy=!since&&globalThis.caches?response.clone():null;
  const packet=await response.json();
  if(!packet.submissions||!Array.isArray(packet.events))throw Error('历史数据不完整');
  if(copy&&packet.historyRevision&&!packet.delta){
    caches.open('ict-monitor-history-v1').then(cache=>cache.put(url,copy)).catch(()=>{});
  }
  return applyHistoryChanges(previous,packet);
 }catch(error){
  if(previous?.historyRevision)return {...previous,offline:true};
  return {...await json('./data/archive.json?t='+Date.now(),fetcher),offline:true};
 }
}

async function readHistoryBase(url){
  try{
    const cache=await caches.open('ict-monitor-history-v1');
    const response=await cache.match(url);
    if(response)return await response.json();
  }catch{ /* Storage can be unavailable in private browsing. */ }
}
