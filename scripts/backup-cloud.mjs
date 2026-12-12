import {readFile,writeFile,rename} from 'node:fs/promises';
import {cloudEndpoint} from '../lib/live-source.mjs';
const previous=JSON.parse(await readFile('data/latest.json','utf8'));
function checkFreshness(snapshot){
  const at=Date.parse(snapshot.boardTimes?.total??snapshot.times?.total??snapshot.capturedAt);
  const last=Date.parse(previous.boardTimes?.total??previous.capturedAt);
  if(!Number.isFinite(at)||at<last||Date.now()-at>15*60000||snapshot.collection?.errors?.length){
    throw Error('云端采集延迟或榜单异常，改用赛场直接采集');
  }
}
const status=await fetch(cloudEndpoint+'/api/status',{signal:AbortSignal.timeout(10000)});
if(!status.ok)throw Error('采集状态读取失败 HTTP '+status.status);
checkFreshness(await status.json());
const response=await fetch(cloudEndpoint+'/api/archive',{signal:AbortSignal.timeout(120000)});if(!response.ok)throw Error('云端归档读取失败 HTTP '+response.status);const archive=await response.json();
if(archive.schemaVersion!==1||archive.operators?.length!==10||!archive.total?.length||!archive.submissions||!Array.isArray(archive.events))throw Error('云端归档不完整');
checkFreshness(archive);
const {submissions,events,startedAt,...latest}=archive;
for(const [name,value] of [['archive.json',archive],['latest.json',latest],['status.json',{capturedAt:latest.capturedAt,revision:latest.revision,teams:latest.total.length,operators:latest.operators.length}]]){await writeFile('data/'+name+'.tmp',JSON.stringify(value));await rename('data/'+name+'.tmp','data/'+name)}
console.log('已备份分钟采集账本',archive.capturedAt,Object.keys(submissions).length+' 份提交');
