// JSON transformation runs in D1, keeping large source responses off the JS CPU path.
export const normalizePageSQL=`
WITH source AS (SELECT jsonb(value) r FROM json_each(?1,'$.rows')),
records AS MATERIALIZED (SELECT r,(SELECT jsonb_group_object(json_extract(value,'$.testcase_id'),jsonb(value)) FROM json_each(r,'$.result')) points FROM source)
SELECT json_group_array(json_object(
 'id',CAST(coalesce(json_extract(r,'$.team._id'),json_extract(r,'$.team_object_id'),json_extract(r,'$.user_id')) AS TEXT),
 'name',coalesce(json_extract(r,'$.team.team_name'),json_extract(r,'$.team.name'),json_extract(r,'$.user.nickname'),json_extract(r,'$.submitter.nickname')),
 'rank',json_extract(r,'$.rank'),'score',json_extract(r,'$.score'),'status',json_extract(r,'$.status'),
 'submissionId',coalesce(json_extract(r,'$.submission_id'),json_extract(r,'$.submission._id'),''),'displayId',json_extract(r,'$.submission.ID'),
 'submitter',coalesce(nullif(json_extract(r,'$.submitter.group_nickname'),''),json_extract(r,'$.submitter.nickname'),json_extract(r,'$.user.nickname')),
 'submittedAt',coalesce(json_extract(r,'$.create_time'),json_extract(r,'$.submission.create_time')),
 'times',json((SELECT json_group_array(CASE WHEN NOT coalesce(json_extract(c.value,'$.hidden'),0)
  AND json_extract(points,'$.'||coalesce(json_extract(c.value,'$._id'),json_extract(c.value,'$.id'))||'.testcase_status')='Pass'
  AND json_type(points,'$.'||coalesce(json_extract(c.value,'$._id'),json_extract(c.value,'$.id'))||'.time') IN ('real','integer')
  AND json_extract(points,'$.'||coalesce(json_extract(c.value,'$._id'),json_extract(c.value,'$.id'))||'.time')>0
 THEN json_extract(points,'$.'||coalesce(json_extract(c.value,'$._id'),json_extract(c.value,'$.id'))||'.time') ELSE NULL END) FROM json_each(?2) c)),
 'statuses',json((SELECT json_group_array(CASE WHEN json_extract(c.value,'$.hidden') THEN 'Hidden' ELSE coalesce(json_extract(points,'$.'||coalesce(json_extract(c.value,'$._id'),json_extract(c.value,'$.id'))||'.testcase_status'),'未公开') END) FROM json_each(?2) c))
)) rows FROM records`;
export const casesSQL=`SELECT json_group_array(json_object('id',coalesce(json_extract(value,'$._id'),json_extract(value,'$.id')),'index',CAST(key AS INTEGER)+1,'hidden',json(CASE WHEN json_extract(value,'$.hidden') THEN 'true' ELSE 'false' END),'unavailable',json(CASE WHEN json_extract(value,'$.unavailable') THEN 'true' ELSE 'false' END),'type',coalesce(json_extract(value,'$.type'),'default'),'tbest',CASE WHEN NOT coalesce(json_extract(value,'$.hidden'),0) AND json_extract(value,'$.tbest')>0 THEN json_extract(value,'$.tbest') ELSE NULL END)) cases FROM json_each(?1,'$.testcases')`;
export const validateSQL=`SELECT count(*) n,count(DISTINCT json_extract(r.value,'$.id')) unique_n,sum(CASE WHEN json_extract(r.value,'$.id') IS NULL OR json_extract(r.value,'$.id')='' THEN 1 ELSE 0 END) missing FROM json_each(?1) r`;
export const eventsSQL=`INSERT INTO native_events(key,payload)
 SELECT ?1||':'||?2||':'||json_extract(c.value,'$.id'),json_object(
 'at',?2,'operatorId',?1,'operator',?3,'caseId',json_extract(c.value,'$.id'),'index',json_extract(c.value,'$.index'),
 'before',json_extract(old.value,'$.tbest'),'after',json_extract(c.value,'$.tbest'),
 'kind',CASE WHEN old.value IS NULL OR json_extract(old.value,'$.tbest') IS NULL THEN '首次记录' WHEN json_extract(c.value,'$.tbest')<json_extract(old.value,'$.tbest') THEN '提升' ELSE '回退' END,
 'holders',json((SELECT json_group_array(json_object('id',json_extract(r.value,'$.id'),'name',json_extract(r.value,'$.name'),'submissionId',json_extract(r.value,'$.submissionId'))) FROM json_each(?5) r WHERE abs(json_extract(r.value,'$.times['||(json_extract(c.value,'$.index')-1)||']')-json_extract(c.value,'$.tbest'))<0.00000001)),
 'attribution','当前榜单耗时匹配，非官方归属证明')
 FROM json_each(?4) c LEFT JOIN json_each(coalesce((SELECT json_extract(payload,'$.cases') FROM native_head WHERE id=?1),'[]')) old ON json_extract(old.value,'$.id')=json_extract(c.value,'$.id')
 WHERE json_extract(c.value,'$.tbest')>0 AND (json_extract(old.value,'$.tbest') IS NULL OR json_extract(c.value,'$.tbest')!=json_extract(old.value,'$.tbest'))`;
export const rowsSQL=`SELECT json_group_array(json(r.value)) rows FROM native_page p,json_each(p.payload) r WHERE p.operator=?1 AND p.generation=?2 ORDER BY p.page`;
export const archiveSQL=`WITH old AS MATERIALIZED (SELECT jsonb_group_object(json_extract(value,'$.id'),jsonb_remove(value,'$.observedAt','$.rank')) map FROM native_head h,json_each(h.payload,'$.rows') WHERE h.id=?1)
 INSERT INTO native_submissions(key,payload,first_at,last_at)
 SELECT ?1||':'||json_extract(r.value,'$.id')||':'||json_extract(r.value,'$.submissionId'),json_set(r.value,'$.operatorId',?1,'$.operator',?3),?4,?4 FROM json_each(?2) r,old
 WHERE json_extract(r.value,'$.submissionId')!='' AND coalesce(json(jsonb_extract(old.map,'$."'||json_extract(r.value,'$.id')||'"')),'')!=json_remove(r.value,'$.rank')
 ON CONFLICT(key) DO UPDATE SET payload=excluded.payload,last_at=excluded.last_at WHERE json_remove(native_submissions.payload,'$.firstObservedAt','$.lastObservedAt','$.observedAt','$.rank')!=json_remove(excluded.payload,'$.rank')`;
