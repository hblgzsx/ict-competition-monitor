create extension if not exists pg_cron;
create extension if not exists pg_net;

select cron.schedule('ict-monitor-every-minute', '* * * * *', $job$
  select net.http_post(
    url := (select decrypted_secret from vault.decrypted_secrets where name = 'ict_monitor_url') || '/internal/sample',
    headers := jsonb_build_object('Authorization','Bearer ' ||
      (select decrypted_secret from vault.decrypted_secrets where name = 'ict_monitor_cron_secret')),
    timeout_milliseconds := 115000
  ) where now() < '2027-03-04T16:05:00Z'::timestamptz;
$job$);

select cron.schedule('ict-monitor-prune-cron-logs', '23 3 * * *', $job$
  delete from cron.job_run_details
  where jobid in (select jobid from cron.job where jobname in ('ict-monitor-every-minute','ict-monitor-prune-cron-logs'))
    and end_time < now() - interval '7 days';
$job$);
