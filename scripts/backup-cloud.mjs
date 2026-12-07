import {writeFile,rename} from 'node:fs/promises';
import {cloudEndpoint} from '../lib/live-source.mjs';
const response=await fetch(cloudEndpoint+'/api/archive',{signal:AbortSignal.timeout(120000)});if(!response.ok)throw Error('云端归档读取失败 HTTP '+response.status);const archive=await response.json();
if(archive.schemaVersion!==1||archive.operators?.length!==10||!archive.total?.length||!archive.submissions||!Array.isArray(archive.events))throw Error('云端归档不完整');
const {submissions,events,startedAt,...latest}=archive;
for(const [name,value] of [['archive.json',archive],['latest.json',latest],['status.json',{capturedAt:latest.capturedAt,revision:latest.revision,teams:latest.total.length,operators:latest.operators.length}]]){await writeFile('data/'+name+'.tmp',JSON.stringify(value));await rename('data/'+name+'.tmp','data/'+name)}
console.log('已备份分钟采集账本',archive.capturedAt,Object.keys(submissions).length+' 份提交');
