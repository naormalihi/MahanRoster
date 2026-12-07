-- 3.6.1: "מצב המערכת" – a failed run that a later successful run of the same cycle followed is
-- resolved, not red. Red: only failures after the cycle's last good run (and runs stuck in the queue).
do $mig$
declare
  d text;
  open_failed constant text := $s$status = 'failed' and created_at > now() - interval '7 days' and coalesce(error, '') not like 'בוטל על ידי%'$s$;
  still_open constant text := $s$
     and not exists (select 1 from schedule_jobs ok_run where ok_run.cycle_id = schedule_jobs.cycle_id
                     and ok_run.status = 'done' and ok_run.created_at > schedule_jobs.created_at)$s$;
begin
  d := pg_get_functiondef('app.health_rows(text)'::regprocedure);
  -- the count
  d := replace(d, $s$  select count(*) into n from schedule_jobs where status = 'failed' and created_at > now() - interval '7 days'
     and coalesce(error, '') not like 'בוטל על ידי%';$s$,
     $s$  select count(*) into n from schedule_jobs where status = 'failed' and created_at > now() - interval '7 days'
     and coalesce(error, '') not like 'בוטל על ידי%'$s$ || still_open || ';');
  -- the details
  d := replace(d, $s$                         where (status = 'failed' and created_at > now() - interval '7 days' and coalesce(error, '') not like 'בוטל על ידי%')$s$,
                  $s$                         where (status = 'failed' and created_at > now() - interval '7 days' and coalesce(error, '') not like 'בוטל על ידי%'$s$
                  || still_open || ')');
  -- green: say when earlier failures were resolved
  d := replace(d, $s$    detail := 'אין הרצות שנכשלו ב-7 הימים האחרונים, ואין בקשות שתקועות בתור.';$s$,
     $s$    select count(*) into m from schedule_jobs where status = 'failed' and created_at > now() - interval '7 days'
       and coalesce(error, '') not like 'בוטל על ידי%';
    detail := case when m > 0 then m || ' הרצות נכשלו השבוע, וכל אחת נפתרה בהרצה מוצלחת שאחריה. '
                   else 'אין הרצות שנכשלו ב-7 הימים האחרונים. ' end || 'אין בקשות שתקועות בתור.';
    m := 0;$s$);
  if (length(d) - length(replace(d, 'ok_run.status = ''done''', ''))) / length('ok_run.status = ''done''') <> 2
     or position('נפתרה בהרצה מוצלחת' in d) = 0 then
    raise exception 'health_rows: a replacement did not apply';
  end if;
  -- egress: the link below the row goes to the usage page
  d := replace(d, $s$רואים אותה רק בלוח של Supabase: Settings › Usage.$s$, $s$רואים אותה רק בדף השימוש של Supabase – בקישור.$s$);
  execute d;
end $mig$;
