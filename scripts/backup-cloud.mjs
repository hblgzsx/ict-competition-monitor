import {readFile,writeFile,rename} from 'node:fs/promises';
import {cloudEndpoint} from '../lib/live-source.mjs';
import {applyHistoryChanges,compactRow} from '../lib/supabase-snapshot.mjs';

const previous=JSON.parse(await readFile('data/latest.json','utf8'));
let previousArchive=null;
try{previousArchive=JSON.parse(await readFile('data/archive.json','utf8'))}catch{}

function checkFreshness(snapshot){
  const totalAt=Date.parse(snapshot.boardTimes?.total??snapshot.times?.total??snapshot.capturedAt);
  const oldestAt=Date.parse(snapshot.capturedAt);
  const last=Date.parse(previous.boardTimes?.total??previous.capturedAt);
  if(!Number.isFinite(totalAt)||!Number.isFinite(oldestAt)||totalAt<last||
      Date.now()-totalAt>15*60000||Date.now()-oldestAt>15*60000){
    throw Error('云端采集延迟或榜单异常，改用赛场直接采集');
  }
}

async function fetchJson(path,timeout){
  const response=await fetch(cloudEndpoint+path,{signal:AbortSignal.timeout(timeout)});
  if(!response.ok)throw Error(path+' 读取失败 HTTP '+response.status);
  return response.json();
}

const status=await fetchJson('/api/status',15000);
checkFreshness(status);

let archive;
const prevHistoryRev=previousArchive?.historyRevision??previousArchive?.historyBaseRevision;
if(prevHistoryRev&&previousArchive?.submissions&&Array.isArray(previousArchive?.events)){
  try{
    const [latest,history]=await Promise.all([
      fetchJson('/api/latest',45000),
      fetchJson('/api/history?since='+encodeURIComponent(prevHistoryRev),60000),
    ]);
    if(latest.schemaVersion===1&&latest.operators?.length===10&&latest.total?.length&&
        history.submissions&&Array.isArray(history.events)){
      const merged=applyHistoryChanges(previousArchive,history);
      archive={
        ...latest,
        historyRevision:merged.historyRevision??latest.historyRevision,
        startedAt:merged.startedAt??latest.startedAt??previousArchive.startedAt,
        submissions:merged.submissions,
        events:merged.events,
      };
    }
  }catch(error){
    console.warn('增量备份失败，回退完整云端归档：',error.message);
  }
}

if(!archive){
  archive=await fetchJson('/api/archive',120000);
}

if(archive.schemaVersion!==1||archive.operators?.length!==10||!archive.total?.length||!archive.submissions||!Array.isArray(archive.events)){
  throw Error('云端归档不完整');
}
checkFreshness(archive);
archive={
  ...archive,
  operators:archive.operators.map(op=>({...op,rows:op.rows.map(compactRow)})),
  submissions:Object.fromEntries(Object.entries(archive.submissions).map(([k,v])=>[k,compactRow(v)])),
};
const {submissions,events,startedAt,...latest}=archive;
for(const [name,value] of [['archive.json',archive],['latest.json',latest],['status.json',{capturedAt:latest.capturedAt,revision:latest.revision,teams:latest.total.length,operators:latest.operators.length}]]){
  await writeFile('data/'+name+'.tmp',JSON.stringify(value));
  await rename('data/'+name+'.tmp','data/'+name);
}
console.log('已备份采集账本',archive.capturedAt,Object.keys(submissions).length+' 份提交');
