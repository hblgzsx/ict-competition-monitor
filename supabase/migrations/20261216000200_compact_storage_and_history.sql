begin;
set local lock_timeout = '15s';

-- Trim trailing null/Hidden padding from per-case arrays while preserving exact 0-based indices for public cases.
create or replace function ict_monitor.trim_trailing_jsonb(arr jsonb, sentinel jsonb)
returns jsonb language sql immutable set search_path = '' as $$
  select case
    when arr is null or jsonb_typeof(arr) <> 'array' then arr
    else coalesce((
      with elems as (
        select value, ord from jsonb_array_elements(arr) with ordinality as t(value, ord)
      ), last_keep as (
        select coalesce(max(ord) filter (where value is distinct from sentinel), 0) as n from elems
      )
      select coalesce(jsonb_agg(e.value order by e.ord), '[]'::jsonb)
      from elems e, last_keep l
      where e.ord <= l.n
    ), '[]'::jsonb)
  end
$$;

create or replace function ict_monitor.compact_row(payload jsonb)
returns jsonb language sql immutable set search_path = '' as $$
  select case
    when payload is null then null
    when payload ? 'times' or payload ? 'statuses' then
      payload
        || case when payload ? 'times'
          then jsonb_build_object('times', ict_monitor.trim_trailing_jsonb(payload->'times', 'null'::jsonb))
          else '{}'::jsonb end
        || case when payload ? 'statuses'
          then jsonb_build_object('statuses', ict_monitor.trim_trailing_jsonb(payload->'statuses', '"Hidden"'::jsonb))
          else '{}'::jsonb end
    else payload
  end
$$;

-- Move ranking_history capture inside ict_monitor_ingest so unchanged operator boards skip redundant minute writes.
drop trigger if exists ict_capture_previous_ranking on ict_monitor.boards;

create or replace function public.ict_monitor_ingest(
  p_id text, p_at timestamptz, p_metadata jsonb, p_rows jsonb, p_error jsonb,
  p_token uuid default null
)
returns boolean language plpgsql security definer set search_path = '' as $$
declare
  before_board ict_monitor.boards%rowtype;
  next_version bigint;
  ranking_changed boolean := false;
  rows_storage_changed boolean := false;
  history_changed boolean := false;
  events_added integer := 0;
  slot timestamptz;
  bucket_interval interval;
  keep_window interval;
  prev_ranks jsonb;
begin
  -- Recording a board error does not advance revisions, so avoid locking ict_monitor.state.
  if p_error is not null then
    if p_token is not null and not exists (
      select 1 from ict_monitor.state where lease_token = p_token and lease_expires > now()
    ) then
      return false;
    end if;
    update ict_monitor.boards set error = p_error
      where id = p_id and (captured_at is null or captured_at <= p_at);
    return false;
  end if;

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
  if jsonb_typeof(p_rows) <> 'array' or coalesce(jsonb_array_length(p_rows), 0) = 0 then
    raise exception 'Cannot replace an intact board with an empty board';
  end if;

  -- Check whether actual ranking data changed (independent of trailing null/Hidden compaction).
  with incoming as (
    select ict_monitor.compact_row(value - 'observedAt') as payload, value->>'id' as team
    from jsonb_array_elements(p_rows)
  )
  select
    before_board.metadata is distinct from p_metadata
    or exists (
      select 1 from incoming i
      left join ict_monitor.rows r on r.board = p_id and r.team = i.team
      where r.payload is distinct from i.payload
        and ict_monitor.compact_row(r.payload) is distinct from i.payload
    )
    or exists (
      select 1 from ict_monitor.rows r
      where r.board = p_id and r.payload is not null
        and not exists (select 1 from incoming i where i.team = r.team)
    )
  into ranking_changed;

  -- Capture previous ranking snapshot atomically before updating rows.
  -- Total keeps 5-minute buckets for 30h; operators use 10-minute buckets (within +-7m baseline window)
  -- for 25h and skip transient per-minute writes when nothing changed.
  if before_board.captured_at is not null and p_at > before_board.captured_at then
    bucket_interval := case when p_id = 'total' then interval '5 minutes' else interval '10 minutes' end;
    keep_window := case when p_id = 'total' then interval '30 hours' else interval '25 hours' end;
    slot := date_bin(bucket_interval, before_board.captured_at, '2000-01-01 UTC'::timestamptz);
    if exists (select 1 from ict_monitor.ranking_history where board = p_id and bucket = slot) then
      slot := null;
    end if;

    if slot is not null or ranking_changed then
      select jsonb_object_agg(team, jsonb_build_array(payload->'rank', payload->'score'))
        into prev_ranks
        from ict_monitor.rows
        where board = p_id and payload is not null;

      if prev_ranks is not null then
        insert into ict_monitor.ranking_history (board, captured_at, bucket, ranks)
        values (p_id, before_board.captured_at, slot, prev_ranks)
        on conflict (board, captured_at) do nothing;
      end if;

      delete from ict_monitor.ranking_history where board = p_id and (
        (bucket is null and captured_at < p_at - interval '6 minutes')
        or captured_at < p_at - keep_window
      );
    end if;
  end if;

  insert into ict_monitor.boards (id, captured_at, metadata, version)
  values (p_id, p_at, p_metadata, next_version)
  on conflict (id) do update set captured_at = excluded.captured_at, error = null,
    metadata = excluded.metadata,
    version = case when ict_monitor.boards.metadata is distinct from excluded.metadata
      then excluded.version else ict_monitor.boards.version end;

  -- Store compacted rows and only upsert submissions when non-rank fields genuinely changed.
  with incoming as materialized (
    select ict_monitor.compact_row(value - 'observedAt') as payload, value->>'id' as team
    from jsonb_array_elements(p_rows)
  ), diff as materialized (
    select i.team, i.payload, r.payload as raw_old_payload, ict_monitor.compact_row(r.payload) as old_payload
    from incoming i
    left join ict_monitor.rows r on r.board = p_id and r.team = i.team
    where r.payload is distinct from i.payload
  ), removed as (
    select r.team, null::jsonb as payload
    from ict_monitor.rows r
    where r.board = p_id and r.payload is not null
      and not exists (select 1 from incoming i where i.team = r.team)
  ), updated as (
    insert into ict_monitor.rows (board, team, payload, version)
    select p_id, team, payload, next_version from diff
    union all
    select p_id, team, payload, next_version from removed
    on conflict (board, team) do update set payload = excluded.payload, version = excluded.version
    returning team
  ), submission_candidates as (
    select p_id || ':' || d.team || ':' || (d.payload->>'submissionId') as key,
      d.payload || jsonb_build_object('operatorId', p_id, 'operator', p_metadata->>'title') as payload
    from diff d
    where p_token is not null
      and p_id <> 'total'
      and coalesce(d.payload->>'submissionId', '') <> ''
      and (d.old_payload is null or (d.old_payload - 'rank') is distinct from (d.payload - 'rank'))
  ), submissions_changed as (
    insert into ict_monitor.submissions (key, payload, first_at, last_at, version)
    select key, payload, p_at, p_at, next_version from submission_candidates
    on conflict (key) do update set payload = excluded.payload, last_at = excluded.last_at, version = excluded.version
    where excluded.last_at >= ict_monitor.submissions.last_at
      and (ict_monitor.compact_row(ict_monitor.submissions.payload) - 'rank') is distinct from (excluded.payload - 'rank')
    returning key
  )
  select
    exists (select 1 from updated) or before_board.metadata is distinct from p_metadata,
    exists (select 1 from submissions_changed)
  into rows_storage_changed, history_changed;

  if p_token is not null and p_id <> 'total' then
    with cases as (
      select c.value as next, old.value as before
      from jsonb_array_elements(p_metadata->'cases') c
      left join jsonb_array_elements(before_board.metadata->'cases') old on old.value->>'id' = c.value->>'id'
      where (c.value->>'tbest')::numeric > 0
        and (old.value->>'tbest')::numeric is distinct from (c.value->>'tbest')::numeric
    )
    insert into ict_monitor.events(key, payload, version)
    select p_id || ':' || (next->>'id') || ':' || (extract(epoch from p_at)*1000)::bigint,
      jsonb_build_object('at', p_at, 'operatorId', p_id, 'operator', p_metadata->>'title',
        'caseId', next->>'id', 'index', next->'index', 'before', before->'tbest', 'after', next->'tbest',
        'kind', case when before->>'tbest' is null then '首次记录'
          when (next->>'tbest')::numeric < (before->>'tbest')::numeric then '提升' else '回退' end,
        'holders', coalesce((
          select jsonb_agg(jsonb_build_object('id', r.team, 'name', r.payload->>'name', 'submissionId', r.payload->>'submissionId'))
          from ict_monitor.rows r
          where r.board = p_id and r.payload is not null
            and abs((r.payload->'times'->>((next->>'index')::int - 1))::numeric - (next->>'tbest')::numeric) < 0.00000001
        ), '[]'::jsonb), 'attribution', '当前榜单耗时匹配，非官方归属证明'), next_version
    from cases on conflict (key) do nothing;
    get diagnostics events_added = row_count;
    history_changed := history_changed or events_added > 0;
  end if;

  update ict_monitor.state set
    revision = case when rows_storage_changed or history_changed then next_version else revision end,
    history_revision = case when history_changed then next_version else history_revision end,
    started_at = coalesce(started_at, p_at)
    where singleton = true;
  return true;
end
$$;

revoke execute on function public.ict_monitor_ingest(text, timestamptz, jsonb, jsonb, jsonb, uuid)
  from public, anon, authenticated;
grant execute on function public.ict_monitor_ingest(text, timestamptz, jsonb, jsonb, jsonb, uuid)
  to service_role;

notify pgrst, 'reload schema';
commit;
