begin;

-- Only return the requested teams and the score at the requested rank, in one consistent read.
create or replace function public.ict_monitor_total_trend(p_teams text[], p_target integer, p_since timestamptz)
returns jsonb language sql stable security definer set search_path = '' as $$
  with samples as (
    select captured_at,ranks from ict_monitor.ranking_history
    where board='total' and captured_at > coalesce(p_since,'-infinity'::timestamptz)
    union all
    select b.captured_at,jsonb_object_agg(r.team,jsonb_build_array(r.payload->'rank',r.payload->'score'))
    from ict_monitor.boards b join ict_monitor.rows r on r.board=b.id
    where b.id='total' and r.payload is not null and b.captured_at > coalesce(p_since,'-infinity'::timestamptz)
    group by b.captured_at
  )
  select coalesce(jsonb_agg(jsonb_build_object(
    'at',round(extract(epoch from captured_at)*1000)::bigint,
    'teams',(select jsonb_agg(ranks->id order by pos) from unnest(p_teams) with ordinality t(id,pos)),
    'cut',(select item->1 from jsonb_each(ranks) as entries(team_id,item)
           where (item->>0)::integer=p_target limit 1)
  ) order by captured_at),'[]'::jsonb) from samples
$$;
revoke execute on function public.ict_monitor_total_trend(text[],integer,timestamptz) from public,anon,authenticated;
grant execute on function public.ict_monitor_total_trend(text[],integer,timestamptz) to service_role;
notify pgrst,'reload schema';
commit;
