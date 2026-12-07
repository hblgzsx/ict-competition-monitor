export const number=x=>typeof x==='number'&&Number.isFinite(x);
export const valid=x=>number(x)&&x>0;
export const identity=row=>String(row.team?._id??row.team_object_id??row.team?.team_id??row.team_id??row.user_id??row.submitter_id??'');
export const teamName=row=>String(row.team?.team_name??row.team?.name??row.user?.nickname??row.submitter?.nickname??identity(row));
export function totalRanking(rows){return rows.map(r=>({...r,id:identity(r),name:teamName(r)})).sort((a,b)=>(b.score??-Infinity)-(a.score??-Infinity)||(b.passCount??0)-(a.passCount??0)||(a.submissionCount??0)-(b.submissionCount??0)).map((r,i)=>({...r,rank:i+1}));}
export function normalizeOperator(meta,payload,at){
 if(!Array.isArray(payload.rows)||!Array.isArray(payload.testcases)||!Number.isInteger(payload.total)||payload.rows.length!==payload.total)throw Error(meta.title+' 榜单分页不完整');
 const cases=payload.testcases.map((c,i)=>({id:String(c._id??c.id),index:i+1,hidden:!!c.hidden,unavailable:!!c.unavailable,type:c.type??'default',tbest:!c.hidden&&valid(c.tbest)?c.tbest:null}));
 const ids=new Set();const rows=payload.rows.map(r=>{const id=identity(r);if(!id||ids.has(id))throw Error('队伍标识缺失或重复');ids.add(id);const points=new Map((r.result??[]).map(p=>[String(p.testcase_id),p]));return {id,name:teamName(r),rank:r.rank,score:number(r.score)?r.score:null,status:r.status??null,submissionId:String(r.submission_id??r.submission?._id??''),displayId:r.submission?.ID??null,submitter:r.submitter?.group_nickname||r.submitter?.nickname||r.user?.nickname||null,submittedAt:r.create_time??r.submission?.create_time??null,observedAt:at,times:cases.map(c=>{const p=points.get(c.id);return !c.hidden&&p?.testcase_status==='Pass'&&valid(p.time)?p.time:null}),statuses:cases.map(c=>c.hidden?'Hidden':points.get(c.id)?.testcase_status??'未公开')};});
 return {...meta,capturedAt:at,cases,rows};
}
export function mergeArchive(previous,current){
 const submissions={...(previous?.submissions??{})},events=[...(previous?.events??[])];
 for(const op of current.operators){
  const before=previous?.operators?.find(p=>p.id===op.id),oldCases=new Map(before?.cases.map(c=>[c.id,c])??[]);
  for(const c of op.cases){const old=oldCases.get(c.id);if(valid(c.tbest)&&old?.tbest!==c.tbest){const holders=op.rows.filter(r=>valid(r.times[c.index-1])&&Math.abs(r.times[c.index-1]-c.tbest)<1e-8).map(r=>({id:r.id,name:r.name,submissionId:r.submissionId}));events.push({at:op.capturedAt,operatorId:op.id,operator:op.title,caseId:c.id,index:c.index,before:old?.tbest??null,after:c.tbest,holders,kind:!valid(old?.tbest)?'首次记录':c.tbest<old.tbest?'提升':'回退',attribution:'当前榜单耗时匹配，非官方归属证明'})}}
  for(const r of op.rows){if(!r.submissionId)continue;const key=op.id+':'+r.id+':'+r.submissionId,old=submissions[key];submissions[key]={...r,operatorId:op.id,operator:op.title,firstObservedAt:old?.firstObservedAt??op.capturedAt,lastObservedAt:op.capturedAt};}
 }
 return {...current,submissions,events,startedAt:previous?.startedAt??current.capturedAt,sampleCount:(previous?.sampleCount??0)+1};
}
export function publicRows(op,caseId){const i=op.cases.findIndex(c=>c.id===caseId);if(i<0||op.cases[i].hidden)return [];return op.rows.filter(r=>valid(r.times[i])).sort((a,b)=>a.times[i]-b.times[i]).map((r,n)=>({...r,publicRank:n+1,time:r.times[i]}));}
export function csv(headers,rows){const quote=x=>'"'+String(x??'').replaceAll('"','""')+'"';return '\ufeff'+[headers,...rows].map(r=>r.map(quote).join(',')).join('\r\n');}
