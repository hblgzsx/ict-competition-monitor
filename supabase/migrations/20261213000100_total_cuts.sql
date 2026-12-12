begin;
set local lock_timeout='3s';
-- Store rank -> score once per total snapshot instead of expanding all teams on every chart read.
create table if not exists ict_monitor.total_cuts (
  board text not null check(board='total'),
  captured_at timestamptz primary key,
  scores jsonb not null,
  foreign key(board,captured_at) references ict_monitor.ranking_history(board,captured_at) on delete cascade
);
alter table ict_monitor.total_cuts enable row level security;
create or replace function ict_monitor.cut_scores(ranks jsonb) returns jsonb
language sql immutable set search_path='' as $$
  select coalesce(jsonb_object_agg(item->>0,item->1) filter(where (item->>0) is not null),'{}'::jsonb)
  from jsonb_each(ranks) x(id,item)
$$;
create or replace function ict_monitor.index_total_cut() returns trigger
language plpgsql set search_path='' as $$
begin
  insert into ict_monitor.total_cuts values ('total',new.captured_at,ict_monitor.cut_scores(new.ranks))
  on conflict do nothing;
  return new;
end
$$;
insert into ict_monitor.total_cuts
select board,captured_at,ict_monitor.cut_scores(ranks)
from ict_monitor.ranking_history where board='total' on conflict do nothing;
create trigger ict_index_total_cut after insert on ict_monitor.ranking_history
for each row when (new.board='total') execute function ict_monitor.index_total_cut();

create or replace function public.ict_monitor_total_trend(p_teams text[], p_target integer, p_since timestamptz)
returns jsonb language sql stable security definer set search_path = '' as $$
  with samples as (
    select h.captured_at,h.ranks,
      coalesce(c.scores,ict_monitor.cut_scores(h.ranks))->(p_target::text) as cut
    from ict_monitor.ranking_history h left join ict_monitor.total_cuts c using(captured_at)
    where h.board='total' and h.captured_at>coalesce(p_since,'-infinity'::timestamptz)
    union all
    select b.captured_at,
      jsonb_object_agg(r.team,jsonb_build_array(r.payload->'rank',r.payload->'score')) filter(where r.team=any(p_teams)),
      to_jsonb(max((r.payload->>'score')::numeric) filter(where r.payload->>'rank'=p_target::text))
    from ict_monitor.boards b join ict_monitor.rows r on r.board=b.id
    where b.id='total' and r.payload is not null and b.captured_at>coalesce(p_since,'-infinity'::timestamptz)
    group by b.captured_at
  )
  select coalesce(jsonb_agg(jsonb_build_object(
    'at',round(extract(epoch from captured_at)*1000)::bigint,
    'teams',(select jsonb_agg(ranks->id order by pos) from unnest(p_teams) with ordinality t(id,pos)),
    'cut',cut
  ) order by captured_at),'[]'::jsonb) from samples
$$;
revoke execute on function public.ict_monitor_total_trend(text[],integer,timestamptz) from public,anon,authenticated;
grant execute on function public.ict_monitor_total_trend(text[],integer,timestamptz) to service_role;
commit;
