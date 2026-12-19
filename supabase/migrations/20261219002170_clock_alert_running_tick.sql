-- 3.11.2 – "השעון של התזכורות לא רץ" came once a day though the clock runs: the check is made from
-- inside the tick itself (health_alert), when the latest run in cron.job_run_details is the one still
-- running – no end time yet, read as "never ran". The check now looks at the latest run that ended, and a
-- run going on now counts as running. The false notices are taken away.
do $mig$
declare def text;
begin
  def := pg_get_functiondef('app.health_rows'::regproc);
  def := replace(def,
    $a$where j.jobname = 'mahan-notify-tick' order by d.start_time desc limit 1$q$ into last_end, last_status;$a$,
    $b$where j.jobname = 'mahan-notify-tick'
                  and (d.end_time is not null or d.start_time > now() - interval '35 minutes')  -- a run going on now (3.11.2)
                order by d.start_time desc limit 1$q$ into last_end, last_status;
    if last_end is null and last_status = 'running' then last_end := now(); last_status := 'succeeded'; end if;$b$);
  if position('3.11.2' in def) = 0 then raise exception 'health_rows: anchor not found'; end if;
  execute def;
end
$mig$;

delete from notifications where type = 'system_health' and payload ->> 'key' = 'clock' and payload ->> 'body' = 'לא רץ';

update app.spec_document set version = '3.11.2', updated_at = now() where id = 1;
