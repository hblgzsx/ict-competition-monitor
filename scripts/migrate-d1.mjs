import {readFile,writeFile,mkdir} from 'node:fs/promises';
const archive=JSON.parse(await readFile(process.argv[2]??'data/archive.json','utf8')),quote=s=>"'"+String(s??'').replaceAll("'","''")+"'",root='.state/native-d1';await mkdir(root,{recursive:true});
const lines=[await readFile('cloudflare/native-schema.sql','utf8')],{operators,submissions,events,startedAt,...total}=archive;
lines.push(`INSERT OR IGNORE INTO native_meta VALUES('startedAt',${quote(startedAt??archive.capturedAt)});`);
if(!process.argv.includes('--history-only'))for(const [id,value] of [['total',total],...operators.map(o=>[o.id,o])])lines.push(`INSERT OR IGNORE INTO native_head VALUES(${quote(id)},${quote(value.capturedAt)},${quote(JSON.stringify(value))},NULL);`);
for(const [key,value] of Object.entries(submissions)){const {firstObservedAt,lastObservedAt,observedAt,...payload}=value;lines.push(`INSERT INTO native_submissions VALUES(${quote(key)},${quote(JSON.stringify(payload))},${quote(firstObservedAt??observedAt)},${quote(lastObservedAt??observedAt)}) ON CONFLICT(key) DO UPDATE SET payload=excluded.payload,last_at=excluded.last_at WHERE excluded.last_at>native_submissions.last_at;`)}
for(const e of events)lines.push(`INSERT OR IGNORE INTO native_events VALUES(${quote(e.at+':'+e.operatorId+':'+e.caseId)},${quote(JSON.stringify(e))});`);
// Every imported statement stays below D1's SQL statement-size limit.
for(const line of lines)if(Buffer.byteLength(line)>95000&&line.startsWith('INSERT OR IGNORE INTO native_head')){
 const match=line.match(/^INSERT OR IGNORE INTO native_head VALUES\('([^']+)'/),id=match[1],value=id==='total'?total:operators.find(o=>o.id===id);const text=Array.from(JSON.stringify(value));let index=lines.indexOf(line);lines[index]=`INSERT OR IGNORE INTO native_head VALUES(${quote(id)},${quote(value.capturedAt)},'',NULL);`;let offset=0;while(offset<text.length){lines.splice(++index,0,`UPDATE native_head SET payload=payload||${quote(text.slice(offset,offset+20000).join(''))} WHERE id=${quote(id)} AND length(payload)= ${offset};`);offset+=20000}
}
await writeFile(root+'/seed.sql',lines.join('\n'));console.log(JSON.stringify({teams:total.total.length,operators:operators.length,submissions:Object.keys(submissions).length,events:events.length,bytes:Buffer.byteLength(lines.join('\n'))}));

