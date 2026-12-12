// Keep samples keyed by team identity, not by a chart's display order.
const packets=[];
const pending=new Set();
function matches(packet,ids,target){
  return packet.target===target&&ids.every(id=>packet.ids.includes(id));
}
export function project(packet,ids){
  const indices=ids.map(id=>packet.ids.indexOf(id));
  return packet.rows.map(p=>({...p,teams:indices.map(i=>p.teams[i]??null)}));
}
export function reuse(ids,target){
  const packet=packets.filter(p=>matches(p,ids,target)).sort((a,b)=>b.rows.at(-1).at-a.rows.at(-1).at)[0];
  return packet?project(packet,ids):[];
}
export function loadTrend(endpoint,ids,target,at,base=[]){
  const running=[...pending].find(p=>matches(p,ids,target));
  if(running)return running.promise.then(p=>project(p,ids));
  const packet={ids,target,rows:reuse(ids,target)};
  if((packet.rows.at(-1)?.at??0)<(base.at(-1)?.at??0))packet.rows=base;
  const end=packet.rows.at(-1)?.at;
  if(end>=at-1000)return Promise.resolve(packet.rows);
  const query=new URLSearchParams({target});
  for(const id of ids)query.append('team',id);
  if(end)query.set('since',new Date(end).toISOString());
  packet.promise=(async()=>{
    let last;
    for(let i=0;i<2;i++){
      try{
        const res=await fetch(endpoint+'/api/total-trend?'+query,{signal:AbortSignal.timeout(i?22000:15000),cache:'no-store'});
        if(!res.ok)throw Error('HTTP '+res.status);
        const {samples}=await res.json();
        if(!Array.isArray(samples)||!samples.length&&!end)throw Error('No samples');
        const map=new Map([...packet.rows,...samples].map(p=>[p.at,p]));
        const rows=[...map.values()].sort((a,b)=>a.at-b.at);
        packet.rows=rows.filter(p=>p.at>=rows.at(-1).at-108000000);
        packets.unshift(packet);
        if(packets.length>10)packets.pop();
        return packet;
      }catch(e){last=e;if(!i)await new Promise(r=>setTimeout(r,1200))}
    }
    throw last;
  })().finally(()=>pending.delete(packet));
  pending.add(packet);
  return packet.promise.then(p=>p.rows);
}