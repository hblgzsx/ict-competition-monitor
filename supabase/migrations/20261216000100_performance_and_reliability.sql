begin;
set local lock_timeout = '15s';

-- Shorten crash-recovery lease TTL to 90s so a stalled worker never blocks collection for 3 minutes.
create or replace function public.ict_monitor_lease(p_token uuid, p_acquire boolean)
returns boolean language plpgsql security definer set search_path = '' as $$
begin
  if p_acquire then
    update ict_monitor.state set lease_token = p_token, lease_expires = now() + interval '90 seconds'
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
  history_changed boolean := false;
  events_added integer := 0;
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

  insert into ict_monitor.boards (id, captured_at, metadata, version)
  values (p_id, p_at, p_metadata, next_version)
  on conflict (id) do update set captured_at = excluded.captured_at, error = null,
    metadata = excluded.metadata,
    version = case when ict_monitor.boards.metadata is distinct from excluded.metadata
      then excluded.version else ict_monitor.boards.version end;

  -- Compute diffs once and only touch ict_monitor.submissions when non-rank fields changed.
  with incoming as materialized (
    select value - 'observedAt' as payload, value->>'id' as team
    from jsonb_array_elements(p_rows)
  ), diff as materialized (
    select i.team, i.payload, r.payload as old_payload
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
      and (ict_monitor.submissions.payload - 'rank') is distinct from (excluded.payload - 'rank')
    returning key
  )
  select
    exists (select 1 from updated) or before_board.metadata is distinct from p_metadata,
    exists (select 1 from submissions_changed)
  into ranking_changed, history_changed;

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
    revision = case when ranking_changed or history_changed then next_version else revision end,
    history_revision = case when history_changed then next_version else history_revision end,
    started_at = coalesce(started_at, p_at)
    where singleton = true;
  return true;
end
$$;

-- Support optional p_board for small per-board full reads so cold snapshot assembly never hits statement_timeout.
drop function if exists public.ict_monitor_read(text, text);
create or replace function public.ict_monitor_read(
  p_since text default null,
  p_mode text default 'status',
  p_board text default null
)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_epoch uuid;
  v_revision bigint;
  v_history_revision bigint;
  v_started_at timestamptz;
  v_since bigint;
  v_boards integer;
  v_captured_at timestamptz;
  v_times jsonb;
  v_errors jsonb;
  v_result jsonb;
  v_parts jsonb;
  v_events jsonb;
begin
  select epoch, revision, history_revision, started_at
    into v_epoch, v_revision, v_history_revision, v_started_at
    from ict_monitor.state;

  if p_since is not null and p_since ~ ('^' || v_epoch::text || ':[0-9]{1,15}$') then
    v_since := least(split_part(p_since, ':', 2)::bigint, v_revision);
  end if;

  select count(*)::int, min(captured_at),
    coalesce(jsonb_object_agg(id, captured_at), '{}'::jsonb),
    coalesce(jsonb_agg(error || jsonb_build_object('operator', coalesce(metadata->>'title', '总榜')))
      filter (where error is not null), '[]'::jsonb)
    into v_boards, v_captured_at, v_times, v_errors
    from ict_monitor.boards;

  v_result := jsonb_build_object(
    'boards', v_boards,
    'capturedAt', v_captured_at,
    'times', v_times,
    'revision', v_epoch::text || ':' || v_revision,
    'historyRevision', v_epoch::text || ':' || v_history_revision,
    'collection', jsonb_build_object('provider', 'supabase', 'intervalSeconds', 60, 'errors', v_errors),
    'startedAt', v_started_at
  );

  if p_mode in ('latest', 'archive-meta') then
    if p_board is not null then
      select coalesce(jsonb_object_agg(b.id, jsonb_build_object(
        'metadata', b.metadata,
        'rows', coalesce((
          select jsonb_object_agg(r.team, r.payload)
          from ict_monitor.rows r
          where r.board = b.id and r.payload is not null
        ), '{}'::jsonb)
      )), '{}'::jsonb)
        into v_parts
        from ict_monitor.boards b
        where b.id = p_board;
    elsif v_since is not null then
      if v_since >= v_revision then
        v_parts := '{}'::jsonb;
      else
        with changed_rows as (
          select r.board, jsonb_object_agg(r.team, r.payload) as rows
          from ict_monitor.rows r
          where r.version > v_since
          group by r.board
        )
        select coalesce(jsonb_object_agg(b.id, jsonb_build_object(
          'metadata', b.metadata,
          'rows', coalesce(c.rows, '{}'::jsonb)
        )), '{}'::jsonb)
          into v_parts
          from ict_monitor.boards b
          left join changed_rows c on c.board = b.id
          where b.version > v_since or c.board is not null;
      end if;
    else
      with all_rows as (
        select r.board, jsonb_object_agg(r.team, r.payload) as rows
        from ict_monitor.rows r
        where r.payload is not null
        group by r.board
      )
      select coalesce(jsonb_object_agg(b.id, jsonb_build_object(
        'metadata', b.metadata,
        'rows', coalesce(a.rows, '{}'::jsonb)
      )), '{}'::jsonb)
        into v_parts
        from ict_monitor.boards b
        left join all_rows a on a.board = b.id;
    end if;

    v_result := v_result || jsonb_build_object('delta', p_board is null and v_since is not null, 'parts', v_parts);
  end if;

  if p_mode in ('archive-meta', 'history') then
    if v_since is not null then
      if v_since >= v_history_revision then
        v_events := '[]'::jsonb;
      else
        select coalesce(jsonb_agg(e.payload order by (e.payload->>'at')::timestamptz, e.key), '[]'::jsonb)
          into v_events
          from ict_monitor.events e
          where e.version > v_since;
      end if;
    else
      select coalesce(jsonb_agg(e.payload order by (e.payload->>'at')::timestamptz, e.key), '[]'::jsonb)
        into v_events
        from ict_monitor.events e;
    end if;

    v_result := v_result || jsonb_build_object('delta', v_since is not null, 'events', v_events);
  end if;

  return v_result;
end
$$;

-- Use existing ict_submissions_version index cleanly for delta pages and PK (key) for full scans.
create or replace function public.ict_monitor_history_page(p_since text, p_after text)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_epoch uuid;
  v_revision bigint;
  v_history_revision bigint;
  v_since bigint := 0;
  v_after text := coalesce(p_after, '');
  v_after_ver bigint;
  v_after_key text;
  v_rest text;
  v_sep integer;
  v_result jsonb;
begin
  select epoch, revision, history_revision
    into v_epoch, v_revision, v_history_revision
    from ict_monitor.state;

  if p_since is not null and p_since ~ ('^' || v_epoch::text || ':[0-9]{1,15}$') then
    v_since := least(split_part(p_since, ':', 2)::bigint, v_revision);
  end if;

  if v_since > 0 then
    if v_since >= v_history_revision then
      return jsonb_build_object('submissions', '{}'::jsonb, 'cursor', null);
    end if;

    if left(v_after, 2) = 'v:' and strpos(substr(v_after, 3), ':') > 1 then
      v_rest := substr(v_after, 3);
      v_sep := strpos(v_rest, ':');
      v_after_ver := left(v_rest, v_sep - 1)::bigint;
      v_after_key := substr(v_rest, v_sep + 1);

      with page as materialized (
        select k.version, k.key, k.payload, k.first_at, k.last_at
        from ict_monitor.submissions k
        where k.version >= v_after_ver
          and (k.version > v_after_ver or k.key > v_after_key)
        order by k.version, k.key
        limit 900
      ), last_row as (
        select version, key from page order by version desc, key desc limit 1
      )
      select jsonb_build_object(
        'submissions', coalesce(jsonb_object_agg(p.key, p.payload ||
          jsonb_build_object('firstObservedAt', p.first_at, 'lastObservedAt', p.last_at)), '{}'::jsonb),
        'cursor', case when count(*) = 900 then (select 'v:' || version::text || ':' || key from last_row) end
      ) into v_result from page p;
    else
      with page as materialized (
        select k.version, k.key, k.payload, k.first_at, k.last_at
        from ict_monitor.submissions k
        where k.version > v_since
        order by k.version, k.key
        limit 900
      ), last_row as (
        select version, key from page order by version desc, key desc limit 1
      )
      select jsonb_build_object(
        'submissions', coalesce(jsonb_object_agg(p.key, p.payload ||
          jsonb_build_object('firstObservedAt', p.first_at, 'lastObservedAt', p.last_at)), '{}'::jsonb),
        'cursor', case when count(*) = 900 then (select 'v:' || version::text || ':' || key from last_row) end
      ) into v_result from page p;
    end if;

    return v_result;
  end if;

  with page as materialized (
    select k.key, k.payload, k.first_at, k.last_at
    from ict_monitor.submissions k
    where k.key > v_after
    order by k.key
    limit 900
  )
  select jsonb_build_object(
    'submissions', coalesce(jsonb_object_agg(key, payload ||
      jsonb_build_object('firstObservedAt', first_at, 'lastObservedAt', last_at)), '{}'::jsonb),
    'cursor', case when count(*) = 900 then max(key) end
  ) into v_result from page;

  return v_result;
end
$$;

revoke execute on function public.ict_monitor_lease(uuid, boolean),
  public.ict_monitor_ingest(text, timestamptz, jsonb, jsonb, jsonb, uuid),
  public.ict_monitor_read(text, text, text),
  public.ict_monitor_history_page(text, text)
  from public, anon, authenticated;
grant execute on function public.ict_monitor_lease(uuid, boolean),
  public.ict_monitor_ingest(text, timestamptz, jsonb, jsonb, jsonb, uuid),
  public.ict_monitor_read(text, text, text),
  public.ict_monitor_history_page(text, text)
  to service_role;

notify pgrst, 'reload schema';
commit;
