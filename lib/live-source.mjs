import {supabaseEndpoint} from './supabase-config.mjs';
import {applyBoardChanges,applyHistoryChanges} from './supabase-snapshot.mjs?v=20261209-ranking';
export const cloudEndpoint=supabaseEndpoint||'https://ict-d1-monitor.cann-ranking-monitor.workers.dev';
async function json(url,fetcher,timeout=20000){const response=await fetcher(url,{cache:'no-store',signal:AbortSignal.timeout(timeout)});if(!response.ok)throw Error('HTTP '+response.status);const value=await response.json();if(response.headers.get('X-ICT-Source')==='github')value.collection={...value.collection,provider:'github',intervalSeconds:60};return value}
export async function latestSnapshot(previous,{fetcher=fetch}={}){
 try{
  const status=await json(cloudEndpoint+'/api/status',fetcher),isSupabase=status.collection?.provider==='supabase';
  if(previous?.revision&&status.revision===previous.revision){const next=isSupabase?applyBoardChanges(previous,{...status,parts:{}}):previous;return {...next,connection:'live',collection:{...previous.collection,...status.collection,errors:status.collection?.errors??status.errors??[]}}}
  const pinned=isSupabase&&previous?.collection?.provider==='supabase'&&previous.revision?'?since='+encodeURIComponent(previous.revision):/^[a-f0-9]{40}$/.test(status.snapshotCommit??'')?'?snapshot='+status.snapshotCommit:'';
  const packet=await json(cloudEndpoint+'/api/latest'+pinned,fetcher),next=packet.delta?applyBoardChanges(previous,packet):packet;
  if(next.schemaVersion!==1||next.operators?.length!==10)throw Error('分钟快照不完整');return {...next,connection:'live'};
 }catch(error){
  try{if(previous){const status=await json('./data/status.json?t='+Date.now(),fetcher);if(status.capturedAt===previous.capturedAt)return {...previous,connection:'backup',connectionError:error.message}}const next=await json('./data/latest.json?t='+Date.now(),fetcher);if(next.schemaVersion!==1||next.operators?.length!==10)throw Error('备用快照不完整');if(previous&&Date.parse(previous.capturedAt)>Date.parse(next.capturedAt))return {...previous,connection:'backup',connectionError:error.message};return {...next,connection:'backup',connectionError:error.message}}catch{if(previous)return {...previous,connection:'backup',connectionError:error.message};throw error}
 }
}
export async function historySnapshot({fetcher=fetch,previous}={}){
 try{
  if(!supabaseEndpoint)return await json(cloudEndpoint+'/api/archive',fetcher);
  const since=previous?.historyRevision?'?since='+encodeURIComponent(previous.historyRevision):'';
  const packet=await json(cloudEndpoint+'/api/history'+since,fetcher,60000);
  return applyHistoryChanges(previous,packet);
 }catch(error){
  if(previous?.historyRevision)return previous;
  return json('./data/archive.json?t='+Date.now(),fetcher);
 }
}
