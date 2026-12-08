import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';

const inputPaths = process.argv.slice(2);
if (!inputPaths.length) throw Error('Pass one or more ICT archive JSON files');
const archives = await Promise.all(inputPaths.map(async path => JSON.parse(await readFile(path,'utf8'))));
for (const archive of archives) {
  if (archive.schemaVersion !== 1 || archive.operators?.length !== 10 ||
      !archive.total?.length || !archive.submissions || !Array.isArray(archive.events)) {
    throw Error('Expected a complete ICT archive');
  }
}
const literal = value => {
  const marker = '$ict_' + randomUUID().replaceAll('-','') + '$';
  return marker + value + marker;
};
const j = value => literal(JSON.stringify(value))+'::jsonb';
const timestamps = s => literal(new Date(s).toISOString())+'::timestamptz';
const statements = [];

const latest = archives.reduce((a,b)=>Date.parse(a.capturedAt)>=Date.parse(b.capturedAt)?a:b);
const total = latest.total.map(({id,name,score,rank,passCount,attemptCount,submissionCount})=>({
  id,name,score,rank,passCount,attemptCount,submissionCount,
}));
statements.push("select public.ict_monitor_ingest('total',"+timestamps(latest.capturedAt)+
  ','+j({contest:latest.contest})+','+j(total)+',null);');
for (const op of latest.operators) {
  const candidates = archives.map(a=>a.operators.find(o=>o.id===op.id)).filter(Boolean);
  const {rows,capturedAt,collectionError,...metadata} = candidates.reduce((a,b)=>
    Date.parse(a.capturedAt)>=Date.parse(b.capturedAt)?a:b);
  statements.push('select public.ict_monitor_ingest('+literal(op.id)+','+timestamps(capturedAt)+
    ','+j(metadata)+','+j(rows)+',null);');
}
const submissions = new Map();
const events = new Map();
for (const archive of archives) {
  for (const [key, value] of Object.entries(archive.submissions)) {
    const first = value.firstObservedAt ?? value.observedAt ?? archive.capturedAt;
    const last = value.lastObservedAt ?? value.observedAt ?? archive.capturedAt;
    const saved = submissions.get(key);
    const newer = !saved || Date.parse(last) > Date.parse(saved.lastObservedAt);
    submissions.set(key, {
      ...(newer ? value : saved),
      firstObservedAt: saved && Date.parse(saved.firstObservedAt) < Date.parse(first) ? saved.firstObservedAt : first,
      lastObservedAt: newer ? last : saved.lastObservedAt,
    });
  }
  for (const event of archive.events) {
    const key = JSON.stringify([event.operatorId,event.caseId,Date.parse(event.at)]);
    if (!events.has(key) || event.holders?.length > events.get(key).holders?.length) events.set(key,event);
  }
}
const entries = [...submissions];
const start = timestamps(Math.min(...archives.map(archive => Date.parse(archive.startedAt ?? archive.capturedAt))));
for (let index=0; index<entries.length; index+=300) {
  const batch = Object.fromEntries(entries.slice(index,index+300));
  statements.push('select public.ict_monitor_import('+j(batch)+",'[]'::jsonb,"+start+');');
}
statements.push("select public.ict_monitor_import('{}'::jsonb,"+j([...events.values()])+','+start+');');
const output = '.state/supabase-seed';
await mkdir(output,{recursive:true});
const files=[];
for (const [index,statement] of statements.entries()) {
  const path = output+'/'+String(index+1).padStart(4,'0')+'.sql';
  await writeFile(path,statement+'\n');
  files.push(path);
}
await writeFile(output+'/manifest.json',JSON.stringify(files));
console.log(JSON.stringify({boards:11,archives:archives.length,submissions:submissions.size,events:events.size,batches:files.length,directory:output}));
