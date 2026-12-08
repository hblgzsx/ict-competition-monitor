import {readFile,writeFile,mkdir,copyFile} from 'node:fs/promises';
import {execFileSync,spawnSync} from 'node:child_process';
import {needsRelay} from '../lib/relay.mjs';
import {cloudEndpoint} from '../lib/live-source.mjs';
const minutes=Number(process.env.DURATION_MINUTES??45);if(!Number.isInteger(minutes)||minutes<1||minutes>45)throw Error('单轮时长必须为1至45分钟');
const live='.state/live',files=['archive.json','latest.json','status.json'],duration=minutes*60000,stop=Date.now()+duration,deadline=Date.parse('2027-03-04T16:05:00Z');
let mainHealthy=false;
const git=args=>execFileSync('git',['-C',live,...args],{stdio:'inherit'});
await mkdir(live+'/data',{recursive:true});
// The repository's live branch retains all submissions, separately from source deployments.
try{const remote=JSON.parse(await readFile(live+'/data/archive.json')),local=JSON.parse(await readFile('data/archive.json'));if(Date.parse(remote.capturedAt)>Date.parse(local.capturedAt))for(const file of files)await copyFile(live+'/data/'+file,'data/'+file)}catch{}
while(Date.now()<stop&&Date.now()<deadline){
 const start=Date.now();
 try{
  const r=await fetch(cloudEndpoint+'/api/status',{signal:AbortSignal.timeout(15000)});
  const status=r.ok?await r.json():null;
  if(r.ok&&r.headers.get('X-ICT-Source')!=='github'&&status?.capturedAt&&Date.now()-Date.parse(status.capturedAt)<180000){mainHealthy=true;console.log('Cloudflare sampler healthy; standby collector is idle.');break}
 }catch{}
 try{
  const result=spawnSync(process.execPath,['scripts/collect.mjs'],{stdio:'inherit',timeout:240000});if(result.status!==0)throw Error('完整采集未成功，保留有效快照');
  for(const file of files)await copyFile('data/'+file,live+'/data/'+file);
  git(['add','data']);git(['-c','user.name=github-actions[bot]','-c','user.email=41898282+github-actions[bot]@users.noreply.github.com','commit','-m','Publish complete standby minute snapshot']);
  const snapshotCommit=execFileSync('git',['-C',live,'rev-parse','HEAD'],{encoding:'utf8'}).trim(),manifest=JSON.parse(await readFile(live+'/data/status.json'));manifest.snapshotCommit=snapshotCommit;await writeFile(live+'/data/status.json',JSON.stringify(manifest));
  git(['add','data/status.json']);git(['-c','user.name=github-actions[bot]','-c','user.email=41898282+github-actions[bot]@users.noreply.github.com','commit','-m','Pin standby manifest to immutable snapshot']);git(['push','origin','HEAD:live']);
 }catch(error){console.error(error.message)}
 const wait=Math.max(0,60000-(Date.now()-start));if(Date.now()+wait>=stop)break;await new Promise(resolve=>setTimeout(resolve,wait));
}
if(process.env.GITHUB_OUTPUT)await writeFile(process.env.GITHUB_OUTPUT,'relay='+String(needsRelay({mainHealthy,deadline}))+'\n',{flag:'a'});
