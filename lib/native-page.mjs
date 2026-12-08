import {normalizeOperator,valid} from './model.mjs';
const fields=['id','name','score','status','submissionId','displayId','submitter','submittedAt'];
const same=(a,b,visible)=>b&&fields.every(k=>(a[k]??null)===(b[k]??null))&&a.times.length===b.times?.length&&a.statuses.length===b.statuses?.length&&visible.every(i=>a.times[i]===b.times[i]&&a.statuses[i]===b.statuses[i]);
export function normalizePages(meta,pages,previous){
 return comparePages(pages.map(page=>({...page,...normalizeOperator(meta,{...page,total:page.rows?.length},'')})),previous);
}
export function comparePages(pages,previous){
 const first=pages[0],signature=JSON.stringify(first.testcases),old=new Map((previous?.rows??[]).map(r=>[r.id,r])),rows=[],changes=[],ids=new Set();let cases;
 for(const page of pages){
  if(page.total!==first.total||page.pages!==first.pages||JSON.stringify(page.testcases)!==signature)throw Error('分页期间队伍数或基准改变');
  cases=page.cases;
  const visible=cases.flatMap((c,i)=>c.hidden?[]:[i]),schemaChanged=previous?.cases&&cases.some((c,i)=>c.id!==previous.cases[i]?.id||c.hidden!==previous.cases[i]?.hidden);
  for(const {observedAt,...row} of page.rows){if(!row.id||ids.has(row.id))throw Error('分页重复队伍或标识缺失');ids.add(row.id);rows.push(row);if(row.submissionId&&(schemaChanged||!same(row,old.get(row.id),visible)))changes.push(row)}
 }
 const holders=cases.filter(c=>valid(c.tbest)).map(c=>({caseId:c.id,teams:rows.filter(r=>valid(r.times[c.index-1])&&Math.abs(r.times[c.index-1]-c.tbest)<1e-8).map(r=>({id:r.id,name:r.name,submissionId:r.submissionId}))}));
 return {meta:{total:first.total,pages:first.pages,signature,cases,ids:[...ids],holders},rows,changes};
}
export function changesInTBest(id,title,at,cases,before,holders){
 const old=new Map((before??[]).map(c=>[c.id,c]));return cases.flatMap(c=>{const previous=old.get(c.id)?.tbest;if(!valid(c.tbest)||previous===c.tbest)return [];return [{at,operatorId:id,operator:title,caseId:c.id,index:c.index,before:previous??null,after:c.tbest,kind:!valid(previous)?'首次记录':c.tbest<previous?'提升':'回退',holders:holders.get(c.id)??[],attribution:'当前榜单耗时匹配，非官方归属证明'}]});
}
