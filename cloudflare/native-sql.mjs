// Only changed submissions reach SQL; hidden-result expansion is not run in D1.
export function normalizationSQL(cases){
 const q=s=>"'"+String(s).replaceAll("'","''")+"'",publicCases=cases.flatMap((c,i)=>c.hidden?[]:[{id:String(c._id??c.id),i}]);
 const slots=[0,1,2,3],points=slots.flatMap(s=>publicCases.map(({id,i},n)=>`CASE WHEN json_extract(r${s},'$.result[${i}].testcase_id')=${q(id)} THEN jsonb_extract(r${s},'$.result[${i}]') ELSE (SELECT jsonb(value) FROM json_each(r${s},'$.result') WHERE json_extract(value,'$.testcase_id')=${q(id)} LIMIT 1) END p${s}_${n}`));
 const objects=slots.map(s=>{
  const r='r'+s,time=cases.map((c,i)=>{if(c.hidden)return 'NULL';const p='p'+s+'_'+publicCases.findIndex(p=>p.i===i);return `CASE WHEN json_extract(${p},'$.testcase_status')='Pass' AND json_type(${p},'$.time') IN ('real','integer') AND json_extract(${p},'$.time')>0 THEN json_extract(${p},'$.time') ELSE NULL END`}),statuses=cases.map((c,i)=>c.hidden?"'Hidden'":`coalesce(json_extract(p${s}_${publicCases.findIndex(p=>p.i===i)},'$.testcase_status'),'未公开')`);
  return `CASE WHEN ${r} IS NULL THEN NULL ELSE json_object(
 'id',CAST(coalesce(json_extract(${r},'$.team._id'),json_extract(${r},'$.team_object_id'),json_extract(${r},'$.user_id')) AS TEXT),
 'name',coalesce(json_extract(${r},'$.team.team_name'),json_extract(${r},'$.team.name'),json_extract(${r},'$.user.nickname'),json_extract(${r},'$.submitter.nickname')),
 'rank',json_extract(${r},'$.rank'),'score',json_extract(${r},'$.score'),'status',json_extract(${r},'$.status'),
 'submissionId',coalesce(json_extract(${r},'$.submission_id'),json_extract(${r},'$.submission._id'),''),'displayId',json_extract(${r},'$.submission.ID'),
 'submitter',coalesce(nullif(json_extract(${r},'$.submitter.group_nickname'),''),json_extract(${r},'$.submitter.nickname'),json_extract(${r},'$.user.nickname')),
 'submittedAt',coalesce(json_extract(${r},'$.create_time'),json_extract(${r},'$.submission.create_time')),
 'times',json_array(${time.join(',')}),'statuses',json_array(${statuses.join(',')})) END`;
 });
 return `WITH input(doc) AS MATERIALIZED (SELECT jsonb(?1)),positions(i) AS (VALUES ${Array.from({length:25},(_,i)=>'('+i+')').join(',')}),source AS (SELECT ${slots.map(s=>`jsonb_extract(doc,'$.rows['||(i*4+${s})||']') r${s}`).join(',')} FROM input CROSS JOIN positions),points AS (SELECT source.*${points.length?','+points.join(','):''} FROM source)
 SELECT json_extract(?1,'$.total') total,json_extract(?1,'$.pages') pages,json_extract(?1,'$.testcases') testcases,json_group_array(json_array(${objects.join(',')})) rows FROM points`;
}
export const archiveDeltaSQL=`INSERT INTO native_submissions(key,payload,first_at,last_at)
 SELECT ?1||':'||json_extract(value,'$.id')||':'||json_extract(value,'$.submissionId'),json_set(value,'$.operatorId',?1,'$.operator',?3),?4,?4 FROM json_each(?2) WHERE json_extract(value,'$.submissionId')!=''
 ON CONFLICT(key) DO UPDATE SET payload=excluded.payload,last_at=excluded.last_at WHERE excluded.last_at>=native_submissions.last_at AND json_remove(native_submissions.payload,'$.firstObservedAt','$.lastObservedAt','$.observedAt','$.rank')!=json_remove(excluded.payload,'$.rank')`;
