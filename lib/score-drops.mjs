import {number,valid} from './model.mjs';

const cents=value=>Math.round(value*100);
const pass=row=>row.status==='Pass'&&number(row.score);
const failures=new Set(['Compile Error','Wrong Answer','Runtime Error','Time Limit Exceeded','Fail']);

// Compare different submissions only. A re-score of one ID can reflect changes to the field.
export function scoreDrops(data,submissions,{hours=24,minimum=5,failMode=false,repeat=false,operatorId=''}={}){
  const history=new Map();
  for(const row of submissions){
    if(!pass(row)||!row.submissionId||!row.submittedAt)continue;
    if(operatorId&&row.operatorId!==operatorId)continue;
    const key=row.operatorId+':'+row.id;
    if(!history.has(key))history.set(key,[]);
    history.get(key).push(row);
  }
  const teams=new Map(data.total.map(team=>[team.id,{...team,items:[],drop:0,award:0,weighted:0}]));
  for(const op of data.operators){
    const weight=Number(op.difficulty);
    if(![1,2,3].includes(weight))continue;
    for(const current of op.rows){
      const team=teams.get(current.id);
      if(!team)continue;
      if(number(current.score))team.weighted+=cents(current.score)*weight;
      if(current.rank===1&&pass(current))team.award+=10*weight;
      if(operatorId&&operatorId!==op.id)continue;
      if(!current.submissionId||!number(current.score))continue;
      if(failMode?!failures.has(current.status):!pass(current))continue;
      const latest=Date.parse(current.submittedAt);
      const at=Date.parse(op.capturedAt);
      if(!Number.isFinite(latest)||!Number.isFinite(at))continue;
      const cutoff=hours?at-hours*3600000:-Infinity;
      let best=null;
      const higher=new Set();
      for(const prior of history.get(op.id+':'+team.id)??[]){
        const when=Date.parse(prior.submittedAt);
        if(prior.submissionId===current.submissionId||!(when<latest&&when>=cutoff))continue;
        if(cents(prior.score)-cents(current.score)<cents(minimum))continue;
        higher.add(prior.submissionId);
        if(!best||prior.score>best.score||prior.score===best.score&&when>Date.parse(best.submittedAt))best=prior;
      }
      if(!best||(repeat&&higher.size<2))continue;
      const difference=(cents(best.score)-cents(current.score))*weight;
      const comparable=op.cases.filter(c=>!c.hidden&&!c.unavailable&&
        valid(best.times?.[c.index-1])&&valid(current.times?.[c.index-1]));
      const slower=comparable.filter(c=>current.times[c.index-1]>best.times[c.index-1]).length;
      team.items.push({op,current,best,weight,difference:difference/100,count:higher.size,slower,visible:comparable.length});
      team.drop+=difference;
    }
  }
  const result=[...teams.values()].filter(team=>team.items.length);
  for(const team of result){
    team.items.sort((a,b)=>b.difference-a.difference);
    team.drop/=100;
    team.weighted/=100;
    team.inSync=number(team.score)&&cents(team.weighted+team.award)===cents(team.score);
  }
  result.sort((a,b)=>b.drop-a.drop||a.rank-b.rank);
  result.forEach((team,i)=>{
    team.dropRank=i&&team.drop===result[i-1].drop?result[i-1].dropRank:i+1;
  });
  return result;
}
