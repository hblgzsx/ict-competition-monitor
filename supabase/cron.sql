do $$
declare
  existing_id bigint;
begin
  if not exists (select 1 from pg_extension where extname = 'pg_cron') then
    create extension pg_cron;
  end if;
  if not exists (select 1 from pg_extension where extname = 'pg_net') then
    create extension pg_net;
  end if;
  for existing_id in
    select jobid from cron.job where jobname in ('ict-monitor-every-minute', 'ict-monitor-every-30s', 'ict-monitor-prune-cron-logs')
  loop
    perform cron.unschedule(existing_id);
  end loop;
end
$$;

select cron.schedule('ict-monitor-every-minute', '* * * * *', $job$
  select net.http_post(
    url := (select decrypted_secret from vault.decrypted_secrets where name = 'ict_monitor_url') || '/internal/sample',
    headers := jsonb_build_object('Authorization','Bearer ' ||
      (select decrypted_secret from vault.decrypted_secrets where name = 'ict_monitor_cron_secret')),
    timeout_milliseconds := 95000
  ) where now() < '2027-03-04T16:05:00Z'::timestamptz;
$job$);

select cron.schedule('ict-monitor-prune-cron-logs', '23 3 * * *', $job$
  delete from cron.job_run_details
  where jobid in (select jobid from cron.job where jobname in ('ict-monitor-every-minute', 'ict-monitor-every-30s', 'ict-monitor-prune-cron-logs'))
    and end_time < now() - interval '7 days';
$job$);
