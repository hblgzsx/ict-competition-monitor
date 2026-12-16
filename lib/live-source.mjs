import {supabaseEndpoint} from './supabase-config.mjs';
import {applyBoardChanges,applyHistoryChanges} from './supabase-snapshot.mjs?v=20261216-history2';
import {readHistory,cacheHistory} from './board-cache.mjs?v=20261216-history2';
export const cloudEndpoint=supabaseEndpoint||'https://ict-d1-monitor.cann-ranking-monitor.workers.dev';
async function readLive(url,fetcher,timeout){
  const signal=AbortSignal.timeout(timeout);
  const get=()=>fetcher(url,{cache:'no-store',signal});
  const response=await get();
  if(![502,503,504].includes(response.status)||!url.startsWith(cloudEndpoint))return response;
  await response.body?.cancel();
  await new Promise(resolve=>setTimeout(resolve,700));
  return get();
}
async function json(url,fetcher,timeout=20000){const response=await readLive(url,fetcher,timeout);if(!response.ok)throw Error('HTTP '+response.status);const value=await response.json();if(response.headers.get('X-ICT-Source')==='github')value.collection={...value.collection,provider:'github',intervalSeconds:60};return value}
function checked(snapshot){
  if(snapshot.schemaVersion!==1||snapshot.operators?.length!==10)throw Error('分钟快照不完整');
  return snapshot;
}
function revisionBehind(baseRev,targetRev){
  if(!baseRev||!targetRev)return 0;
  const [e1,n1]=String(baseRev).split(':'),[e2,n2]=String(targetRev).split(':');
  if(e1!==e2)return Infinity;
  const diff=Number(n2)-Number(n1);
  return Number.isFinite(diff)?Math.max(0,diff):Infinity;
}

export async function latestSnapshot(previous,{fetcher=fetch,onPreview,publishedAt}={}){
  let backup,previewTimer,finished=false,preview;
  const time=snapshot=>Date.parse(snapshot?.boardTimes?.total??snapshot?.times?.total??snapshot?.capturedAt);
  const fallback=snapshot=>({...snapshot,connection:'backup'});
  const choose=async live=>{
    const latest=[live,previous,preview].filter(Boolean).sort((a,b)=>time(b)-time(a))[0];
    let backupAt=Date.parse(publishedAt);
    if(live.collection?.errors?.length||latest!==live){
      try{
        const manifest=await json('./data/status.json?t='+Date.now(),fetcher,3500);
        backupAt=Math.max(backupAt||0,time(manifest)||0);
      }catch{ /* The published page also carries a snapshot time. */ }
    }
    if(backupAt>time(latest)){
      try{
        const saved=await readBackup();
        if(time(saved)>time(latest))return fallback(saved);
      }catch{ /* Keep the newest verified response. */ }
    }
    return latest===live?{...live,connection:'live'}:fallback(latest);
  };
  const readBackup=()=>backup??=json('./data/latest.json?t='+Date.now(),fetcher).then(checked);
  try{
    if(!previous && supabaseEndpoint){
      // On a slow first visit, let the same-origin backup paint while live data is in flight.
      if(onPreview)previewTimer=setTimeout(async()=>{
        try{
          const snapshot=await readBackup();
          if(!finished&&!(time(snapshot)<Date.parse(publishedAt))){
            preview=snapshot;
            onPreview({...snapshot,connection:'cached'});
          }
        }catch{ /* The live request may still succeed. */ }
      },1000);
      const snapshot=checked(await json(cloudEndpoint+'/api/latest',fetcher));
      finished=true;
      return await choose(snapshot);
    }
    const status=await json(cloudEndpoint+'/api/status',fetcher);
    if(previous&&time(status)<time(previous))throw Error('实时快照暂时落后');
    const isSupabase=status.collection?.provider==='supabase';
    if(previous?.revision&&status.revision===previous.revision){
      const next=isSupabase?applyBoardChanges(previous,{...status,parts:{}}):previous;
      const collection={...previous.collection,...status.collection,errors:status.collection?.errors??status.errors??[]};
      return await choose({...next,collection});
    }
    let query='';
    if(isSupabase&&previous?.collection?.provider==='supabase'&&previous.revision){
      query='?since='+encodeURIComponent(previous.revision);
    }else if(/^[a-f0-9]{40}$/.test(status.snapshotCommit??'')){
      query='?snapshot='+status.snapshotCommit;
    }
    const packet=await json(cloudEndpoint+'/api/latest'+query,fetcher);
    const next=checked(packet.delta?applyBoardChanges(previous,packet):packet);
    return await choose(next);
  }catch(error){
    const fallback=snapshot=>({...snapshot,connection:'backup',connectionError:error.message});
    try{
      if(previous){
        const status=await json('./data/status.json?t='+Date.now(),fetcher);
        if(time(status)<=time(previous))return fallback(previous);
      }
      const next=await readBackup();
      if(previous&&time(previous)>time(next))return fallback(previous);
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
export async function historySnapshot({fetcher=fetch,previous,targetRevision,onPreview}={}){
 let backup;
 try{
  if(!supabaseEndpoint)return await json(cloudEndpoint+'/api/archive',fetcher);
  const url=cloudEndpoint+'/api/history';
  // Prefer local IndexedDB history when reasonably fresh; ignore stale caches that are thousands of revisions behind.
  if(!previous){
    const local=await readHistory();
    if(local?.historyRevision&&revisionBehind(local.historyRevision,targetRevision)<=2500){
      previous=local;
      onPreview?.({...local,cached:true});
    }
  }
  if(!previous && globalThis.caches){
    const base=await readHistoryBase(url);
    if(base?.historyRevision&&revisionBehind(base.historyRevision,targetRevision)<=2500){
      previous=base;
      onPreview?.({...base,cached:true});
    }
  }
  // Pages serves a compressed full snapshot. Bootstrap from it so the first live
  // request only reads changes, instead of streaming every submitted case again.
  if(!previous?.historyRevision){
    try{
      const base=await fetcher('./data/archive.json',{signal:AbortSignal.timeout(60000)});
      if(base.ok){
        const {historyBaseRevision,historyRevision=historyBaseRevision,startedAt,submissions,events}=await base.json();
        if(submissions&&Array.isArray(events)){
          backup={historyRevision,startedAt,submissions,events};
          if(historyRevision){
            previous=backup;
            onPreview?.({...backup,cached:true});
          }
        }
      }
    }catch{ /* The complete stream remains available if Pages is unreachable. */ }
  }
  const since=previous?.historyRevision?'?since='+encodeURIComponent(previous.historyRevision):'';
  const response=await readLive(url+since,fetcher,since?35000:120000);
  if(!response.ok)throw Error('HTTP '+response.status);
  const copy=!since&&globalThis.caches?response.clone():null;
  const packet=await response.json();
  if(!packet.submissions||!Array.isArray(packet.events))throw Error('历史数据不完整');
  if(copy&&packet.historyRevision&&!packet.delta){
    caches.open('ict-monitor-history-v1').then(cache=>cache.put(url,copy)).catch(()=>{});
  }
  const merged=applyHistoryChanges(previous,packet);
  if(merged.historyRevision)cacheHistory(merged);
  return merged;
 }catch(error){
  if(previous?.historyRevision||backup)return {...(previous??backup),offline:true};
  return {...await json('./data/archive.json?t='+Date.now(),fetcher,60000),offline:true};
 }
}

async function readHistoryBase(url){
  try{
    const cache=await caches.open('ict-monitor-history-v1');
    const response=await cache.match(url);
    if(response)return await response.json();
  }catch{ /* Storage can be unavailable in private browsing. */ }
}
