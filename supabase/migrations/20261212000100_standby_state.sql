begin;

create or replace function public.ict_monitor_standby_state()
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'needed', count(*) <> 11 or bool_or(
      metadata->>'standby' = 'github' or error is not null
      or captured_at is null or captured_at < now() - interval '150 seconds'
    ) is true,
    'allFailed', count(error) = 11,
    'active', coalesce(bool_or(metadata->>'standby' = 'github'),false),
    'oldest', min(captured_at)
  ) from ict_monitor.boards
$$;
revoke execute on function public.ict_monitor_standby_state() from public, anon, authenticated;
grant execute on function public.ict_monitor_standby_state() to service_role;

commit;
