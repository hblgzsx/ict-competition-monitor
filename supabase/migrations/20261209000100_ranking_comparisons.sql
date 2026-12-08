begin;

create table if not exists ict_monitor.ranking_history (
  board text not null references ict_monitor.boards(id),
  captured_at timestamptz not null,
  bucket timestamptz,
  ranks jsonb not null,
  primary key (board,captured_at),
  unique (board,bucket)
);
alter table ict_monitor.ranking_history enable row level security;

-- The board timestamp is advanced before its rows change. Capture the matching
-- old rows within that same transaction so readers never see mixed rankings.
create or replace function ict_monitor.capture_previous_ranking()
returns trigger language plpgsql set search_path = '' as $$
declare
  slot timestamptz;
  results jsonb;
begin
  if old.captured_at is null or new.captured_at <= old.captured_at then
    return new;
  end if;
  slot := date_bin('5 minutes',old.captured_at,'2000-01-01 UTC'::timestamptz);
  if exists (select 1 from ict_monitor.ranking_history where board = old.id and bucket = slot) then
    slot := null;
  end if;
  select jsonb_object_agg(team,jsonb_build_array(payload->'rank',payload->'score')) into results
  from ict_monitor.rows where board = old.id and payload is not null;

  if results is not null then
    insert into ict_monitor.ranking_history (board,captured_at,bucket,ranks)
    values (old.id,old.captured_at,slot,results)
    on conflict (board,captured_at) do nothing;
  end if;
  delete from ict_monitor.ranking_history where board=old.id and (
    (bucket is null and captured_at < new.captured_at - interval '6 minutes')
    or captured_at < new.captured_at - interval '30 hours'
  );
  return new;
end
$$;

drop trigger if exists ict_capture_previous_ranking on ict_monitor.boards;
create trigger ict_capture_previous_ranking before update of captured_at on ict_monitor.boards
  for each row execute function ict_monitor.capture_previous_ranking();

create or replace function public.ict_monitor_rank_baseline(p_board text,p_at timestamptz,p_period text)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  target timestamptz;
  saved ict_monitor.ranking_history%rowtype;
begin
  if p_at is null or not exists (
    select 1 from ict_monitor.boards where id=p_board and captured_at=p_at
    union all
    select 1 from ict_monitor.ranking_history where board=p_board and captured_at=p_at
  ) then
    return jsonb_build_object('currentAt',p_at,'reason','snapshot-unavailable');
  end if;
  if p_period = 'previous' then
    select * into saved from ict_monitor.ranking_history
      where board=p_board and captured_at<p_at order by captured_at desc limit 1;
  elsif p_period in ('hour','yesterday') then
    target := p_at - case when p_period='hour' then interval '1 hour' else interval '24 hours' end;
    select * into saved from ict_monitor.ranking_history
      where board=p_board and captured_at between target-interval '7 minutes' and target+interval '7 minutes'
      order by abs(extract(epoch from captured_at-target)),captured_at desc limit 1;
  end if;
  if saved.captured_at is null then
    return jsonb_build_object('currentAt',p_at,'reason','history-pending');
  end if;
  return jsonb_build_object('currentAt',p_at,'baselineAt',saved.captured_at,'ranks',saved.ranks);
end
$$;

revoke execute on function public.ict_monitor_rank_baseline(text,timestamptz,text) from public,anon,authenticated;
grant execute on function public.ict_monitor_rank_baseline(text,timestamptz,text) to service_role;
notify pgrst,'reload schema';
commit;
