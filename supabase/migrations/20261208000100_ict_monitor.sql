create schema if not exists ict_monitor;
revoke all on schema ict_monitor from public, anon, authenticated;

create table if not exists ict_monitor.state (
  singleton boolean primary key default true check (singleton),
  epoch uuid not null default gen_random_uuid(),
  revision bigint not null default 0,
  history_revision bigint not null default 0,
  started_at timestamptz,
  lease_token uuid,
  lease_expires timestamptz
);
insert into ict_monitor.state (singleton) values (true) on conflict do nothing;

create table if not exists ict_monitor.boards (
  id text primary key,
  captured_at timestamptz,
  metadata jsonb,
  version bigint not null default 0,
  error jsonb
);
create table if not exists ict_monitor.rows (
  board text not null references ict_monitor.boards(id),
  team text not null,
  payload jsonb,
  version bigint not null,
  primary key (board, team)
);
create index if not exists ict_rows_version on ict_monitor.rows (version);
create table if not exists ict_monitor.submissions (
  key text primary key,
  payload jsonb not null,
  first_at timestamptz not null,
  last_at timestamptz not null,
  version bigint not null
);
create index if not exists ict_submissions_version on ict_monitor.submissions (version);
create table if not exists ict_monitor.events (
  key text primary key,
  payload jsonb not null,
  version bigint not null
);
create index if not exists ict_events_version on ict_monitor.events (version);
alter table ict_monitor.state enable row level security;
alter table ict_monitor.boards enable row level security;
alter table ict_monitor.rows enable row level security;
alter table ict_monitor.submissions enable row level security;
alter table ict_monitor.events enable row level security;

create or replace function public.ict_monitor_lease(p_token uuid, p_acquire boolean)
returns boolean language plpgsql security definer set search_path = '' as $$
begin
  if p_acquire then
    update ict_monitor.state set lease_token = p_token, lease_expires = now() + interval '3 minutes'
      where lease_expires is null or lease_expires <= now();
  else
    update ict_monitor.state set lease_token = null, lease_expires = null where lease_token = p_token;
  end if;
  return found;
end
$$;

create or replace function public.ict_monitor_ingest(
  p_id text, p_at timestamptz, p_metadata jsonb, p_rows jsonb, p_error jsonb,
  p_token uuid default null
)
returns boolean language plpgsql security definer set search_path = '' as $$
declare
  before_board ict_monitor.boards%rowtype;
  next_version bigint;
  ranking_changed boolean;
  history_changed boolean;
  events_added integer;
begin
  select revision + 1 into next_version from ict_monitor.state for update;
  if p_token is not null and not exists (
    select 1 from ict_monitor.state where lease_token = p_token and lease_expires > now()
  ) then
    return false;
  end if;
  select * into before_board from ict_monitor.boards where id = p_id;
  if before_board.captured_at > p_at then
    return false;
  end if;
  if p_error is not null then
    update ict_monitor.boards set error = p_error where id = p_id;
    return false;
  end if;
  if jsonb_typeof(p_rows) <> 'array' or coalesce(jsonb_array_length(p_rows), 0) = 0 then
    raise exception 'Cannot replace an intact board with an empty board';
  end if;

  insert into ict_monitor.boards (id, captured_at, metadata, version)
  values (p_id, p_at, p_metadata, next_version)
  on conflict (id) do update set captured_at = excluded.captured_at, error = null,
    metadata = excluded.metadata,
    version = case when ict_monitor.boards.metadata is distinct from excluded.metadata
      then excluded.version else ict_monitor.boards.version end;

  with incoming as materialized (
    select value - 'observedAt' as payload, value->>'id' as team
    from jsonb_array_elements(p_rows)
  ), changed as (
    select i.team, i.payload from incoming i
    left join ict_monitor.rows r on r.board = p_id and r.team = i.team
    where r.payload is distinct from i.payload
    union all
    select r.team, null::jsonb from ict_monitor.rows r
    where r.board = p_id and r.payload is not null
      and not exists (select 1 from incoming i where i.team = r.team)
  ), updated as (
    insert into ict_monitor.rows (board, team, payload, version)
    select p_id, team, payload, next_version from changed
    on conflict (board, team) do update set payload = excluded.payload, version = excluded.version
    returning team
  )
  select exists (select 1 from updated) or before_board.metadata is distinct from p_metadata
    into ranking_changed;

  with candidates as (
    select p_id || ':' || team || ':' || (payload->>'submissionId') as key,
      payload || jsonb_build_object('operatorId',p_id,'operator',p_metadata->>'title') as payload
    from ict_monitor.rows
    where p_token is not null and board = p_id and version = next_version and payload->>'submissionId' <> ''
  ), changed as (
    insert into ict_monitor.submissions (key,payload,first_at,last_at,version)
    select key,payload,p_at,p_at,next_version from candidates
    on conflict (key) do update set payload = excluded.payload, last_at = excluded.last_at, version = excluded.version
    where excluded.last_at >= ict_monitor.submissions.last_at
      and ict_monitor.submissions.payload - 'rank' is distinct from excluded.payload - 'rank'
    returning key
  )
  select exists (select 1 from changed) into history_changed;

  -- A seed already includes its original events. Generate new events on live collections.
  if p_token is not null and p_id <> 'total' then
    with cases as (
      select c.value as next, old.value as before
      from jsonb_array_elements(p_metadata->'cases') c
      left join jsonb_array_elements(before_board.metadata->'cases') old on old.value->>'id' = c.value->>'id'
      where (c.value->>'tbest')::numeric > 0
        and (old.value->>'tbest')::numeric is distinct from (c.value->>'tbest')::numeric
    )
    insert into ict_monitor.events(key,payload,version)
    select p_id || ':' || (next->>'id') || ':' || (extract(epoch from p_at)*1000)::bigint,
      jsonb_build_object('at',p_at,'operatorId',p_id,'operator',p_metadata->>'title',
        'caseId',next->>'id','index',next->'index','before',before->'tbest','after',next->'tbest',
        'kind',case when before->>'tbest' is null then '首次记录'
          when (next->>'tbest')::numeric < (before->>'tbest')::numeric then '提升' else '回退' end,
        'holders',coalesce((
          select jsonb_agg(jsonb_build_object('id',r.team,'name',r.payload->>'name','submissionId',r.payload->>'submissionId'))
          from ict_monitor.rows r where r.board=p_id
            and abs((r.payload->'times'->>((next->>'index')::int - 1))::numeric - (next->>'tbest')::numeric) < 0.00000001
        ), '[]'::jsonb), 'attribution','当前榜单耗时匹配，非官方归属证明'), next_version
    from cases on conflict (key) do nothing;
    get diagnostics events_added = row_count;
    history_changed := history_changed or events_added > 0;
  end if;

  update ict_monitor.state set revision = case when ranking_changed or history_changed then next_version else revision end,
    history_revision = case when history_changed then next_version else history_revision end,
    started_at = coalesce(started_at,p_at)
    where singleton = true;
  return true;
end
$$;

create or replace function public.ict_monitor_import(p_submissions jsonb, p_events jsonb, p_started timestamptz)
returns void language plpgsql security definer set search_path = '' as $$
declare
  next_version bigint;
  changed_submissions integer;
  changed_events integer;
begin
  select revision + 1 into next_version from ict_monitor.state for update;
  insert into ict_monitor.submissions (key,payload,first_at,last_at,version)
  select key, value - 'firstObservedAt' - 'lastObservedAt' - 'observedAt',
    coalesce((value->>'firstObservedAt')::timestamptz,(value->>'observedAt')::timestamptz,p_started),
    coalesce((value->>'lastObservedAt')::timestamptz,(value->>'observedAt')::timestamptz,p_started),next_version
  from jsonb_each(p_submissions)
  on conflict (key) do update set
    payload = case when excluded.last_at > ict_monitor.submissions.last_at then excluded.payload else ict_monitor.submissions.payload end,
    first_at = least(excluded.first_at,ict_monitor.submissions.first_at),
    last_at = greatest(excluded.last_at,ict_monitor.submissions.last_at),version = excluded.version
  where excluded.first_at < ict_monitor.submissions.first_at or excluded.last_at > ict_monitor.submissions.last_at;
  get diagnostics changed_submissions = row_count;
  insert into ict_monitor.events(key,payload,version)
  select (value->>'operatorId') || ':' || (value->>'caseId') || ':' ||
    (extract(epoch from (value->>'at')::timestamptz)*1000)::bigint, value,next_version
  from jsonb_array_elements(p_events) on conflict (key) do nothing;
  get diagnostics changed_events = row_count;
  update ict_monitor.state set started_at = least(started_at,p_started),
    revision = case when changed_submissions + changed_events > 0 then next_version else revision end,
    history_revision = case when changed_submissions + changed_events > 0 then next_version else history_revision end
    where singleton = true;
end
$$;

create or replace function public.ict_monitor_read(p_since text default null, p_mode text default 'status')
returns jsonb language sql stable security definer set search_path = '' as $$
  with s as (select *,
    case when p_since ~ ('^'||epoch::text||':[0-9]{1,15}$')
      then least(split_part(p_since,':',2)::bigint,revision) end as since
    from ict_monitor.state),
  meta as (
    select count(*)::int as boards, min(captured_at) as captured_at,
      coalesce(jsonb_object_agg(id,captured_at),'{}'::jsonb) as times,
      coalesce(jsonb_agg(error || jsonb_build_object('operator',coalesce(metadata->>'title','总榜')))
        filter (where error is not null),'[]'::jsonb) as errors
    from ict_monitor.boards
  )
  select jsonb_build_object('boards',boards,'capturedAt',captured_at,'times',times,
    'revision',epoch::text||':'||revision,'historyRevision',epoch::text||':'||history_revision,
    'collection',jsonb_build_object('provider','supabase','intervalSeconds',60,'errors',errors),
    'startedAt',started_at)
  || case when p_mode in ('latest','archive-meta') then jsonb_build_object(
    'delta',s.since is not null,
    'parts',coalesce((
      select jsonb_object_agg(b.id,jsonb_build_object('metadata',b.metadata,
        'rows',coalesce((select jsonb_object_agg(r.team,r.payload) from ict_monitor.rows r
          where r.board=b.id and (s.since is not null and r.version>s.since or s.since is null and r.payload is not null)), '{}'::jsonb)))
      from ict_monitor.boards b
      where s.since is null or b.version>s.since
         or exists (select 1 from ict_monitor.rows r where r.board=b.id and r.version>s.since)
    ),'{}'::jsonb)) else '{}'::jsonb end
  || case when p_mode in ('archive-meta','history') then jsonb_build_object(
    'delta',s.since is not null,
    'events',coalesce((select jsonb_agg(e.payload order by (e.payload->>'at')::timestamptz,e.key)
      from ict_monitor.events e where s.since is null or e.version>s.since),'[]'::jsonb))
    else '{}'::jsonb end
  from s cross join meta;
$$;

create or replace function public.ict_monitor_history_page(p_since text, p_after text)
returns jsonb language sql stable security definer set search_path = '' as $$
  with s as (select case when p_since ~ ('^'||epoch::text||':[0-9]{1,15}$')
    then least(split_part(p_since,':',2)::bigint,revision) else 0 end since
    from ict_monitor.state),
  page as materialized (
    select k.key,k.payload,k.first_at,k.last_at from ict_monitor.submissions k cross join s
    where k.key > p_after and k.version > s.since order by k.key limit 900
  )
  select jsonb_build_object('submissions',coalesce(jsonb_object_agg(key,payload ||
    jsonb_build_object('firstObservedAt',first_at,'lastObservedAt',last_at)),'{}'::jsonb),
    'cursor',case when count(*)=900 then max(key) end) from page;
$$;

revoke execute on function public.ict_monitor_lease(uuid,boolean),
  public.ict_monitor_ingest(text,timestamptz,jsonb,jsonb,jsonb,uuid),
  public.ict_monitor_import(jsonb,jsonb,timestamptz), public.ict_monitor_read(text,text),
  public.ict_monitor_history_page(text,text)
  from public, anon, authenticated;
grant execute on function public.ict_monitor_lease(uuid,boolean),
  public.ict_monitor_ingest(text,timestamptz,jsonb,jsonb,jsonb,uuid),
  public.ict_monitor_import(jsonb,jsonb,timestamptz), public.ict_monitor_read(text,text),
  public.ict_monitor_history_page(text,text)
  to service_role;
notify pgrst, 'reload schema';
