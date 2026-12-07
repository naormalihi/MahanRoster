-- 3.6.0: "מצב המערכת" – one screen for the duty coordinator (and deputy) and the unit commander that says whether what runs
-- unseen is working: the nightly backup, the reminder clock, push to phones, the scheduling engine,
-- errors in the app, and that the site and the database are on the same version – and how near the
-- free plan's limits are: database size (500 MB, with the pace it grows), file storage (1 GB), monthly
-- active users (50,000), and the pause after a week without use. When something turns red the
-- coordinators get a notification – once a day for each kind. State: ok / warn / bad / unknown.

-- What a job outside the database reports (the backup workflow, at its end).
create table if not exists public.system_events (
  id     bigint generated always as identity primary key,
  kind   text not null,
  ok     boolean not null,
  detail text,
  at     timestamptz not null default now()
);
create index if not exists system_events_kind_at on public.system_events (kind, at desc);
alter table public.system_events enable row level security;
revoke all on public.system_events from anon, authenticated;

-- An error in the app: the screen, the role and the version – no name and nothing typed.
create table if not exists public.client_errors (
  id      bigint generated always as identity primary key,
  at      timestamptz not null default now(),
  message text not null,
  page    text,
  role    text,
  version text
);
create index if not exists client_errors_at on public.client_errors (at desc);
alter table public.client_errors enable row level security;
revoke all on public.client_errors from anon, authenticated;

create or replace function public.report_client_error(p_message text, p_page text, p_role text, p_version text)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
begin
  -- a flood (a loop of errors) is not kept past 300 an hour
  if (select count(*) from client_errors where at > now() - interval '1 hour') >= 300 then return; end if;
  insert into client_errors (message, page, role, version)
  values (left(coalesce(p_message, '?'), 300), left(p_page, 120), left(p_role, 40), left(p_version, 20));
end $$;
revoke all on function public.report_client_error(text, text, text, text) from public;
grant execute on function public.report_client_error(text, text, text, text) to anon, authenticated;

-- The rows of the screen: key, state (ok / bad / unknown), a short value and the details.
create or replace function app.health_rows(p_version text default null)
returns table (key text, state text, value text, detail text)
language plpgsql stable security definer set search_path = public, pg_temp as $$
#variable_conflict use_column
declare
  e system_events;
  n int;
  m int;
  last_end timestamptz;
  last_status text;
  ver text;
  lines text;
begin
  -- the nightly backup (it reports at its end)
  select * into e from system_events where kind = 'backup' order by at desc limit 1;
  key := 'backup';
  if not found then
    state := 'unknown'; value := 'עוד לא דווח'; detail := 'הגיבוי מדווח בסיום כל ריצה – הדיווח הראשון יגיע אחרי הגיבוי הלילי הבא.';
  elsif e.ok and e.at > now() - interval '26 hours' then
    state := 'ok'; value := 'הצליח ' || to_char(e.at at time zone app.tz(), 'DD.MM HH24:MI'); detail := coalesce(e.detail, '');
  elsif not e.ok then
    state := 'bad'; value := 'נכשל ' || to_char(e.at at time zone app.tz(), 'DD.MM HH24:MI'); detail := coalesce(e.detail, 'הגיבוי נכשל – פרטים ב-GitHub Actions, backup.');
  else
    state := 'bad'; value := 'אין גיבוי מאז ' || to_char(e.at at time zone app.tz(), 'DD.MM HH24:MI');
    detail := 'הגיבוי הלילי לא רץ יותר מ-26 שעות.';
  end if;
  return next;

  -- the reminder clock (pg_cron, every 15 minutes)
  key := 'clock';
  if to_regclass('cron.job_run_details') is null then
    state := 'unknown'; value := 'אין נתון'; detail := 'השעון לא זמין כאן.';
  else
    execute $q$select d.end_time, d.status from cron.job_run_details d join cron.job j on j.jobid = d.jobid
                where j.jobname = 'mahan-notify-tick' order by d.start_time desc limit 1$q$ into last_end, last_status;
    if last_end is null then
      state := 'bad'; value := 'לא רץ'; detail := 'השעון שמריץ את התזכורות לא רץ אף פעם.';
    elsif last_status = 'succeeded' and last_end > now() - interval '35 minutes' then
      state := 'ok'; value := 'רץ לפני ' || greatest(1, extract(epoch from now() - last_end)::int / 60) || ' דק׳';
      detail := 'השעון מריץ תזכורות, התראות ובדיקות כל 15 דקות.';
    else
      state := 'bad';
      value := case when last_status <> 'succeeded' then 'נכשל ' else 'נעצר – אחרון ' end || to_char(last_end at time zone app.tz(), 'DD.MM HH24:MI');
      detail := 'בלי השעון לא יוצאות תזכורות ולא נבדקים מועדים.';
    end if;
  end if;
  return next;

  -- push: notifications that wait for a phone more than two hours
  select count(*), min(n2.created_at) into n, last_end from notifications n2
   where n2.pushed_at is null and n2.created_at > now() - interval '2 days' and n2.created_at < now() - interval '2 hours'
     and exists (select 1 from push_subscriptions p where p.user_id = n2.recipient_user_id);
  key := 'push';
  if n = 0 then
    state := 'ok'; value := 'הכול נשלח'; detail := 'כל ההתראות יצאו לטלפונים של מי שהפעיל התראות.';
  else
    state := 'bad'; value := n || ' לא נשלחו מעל שעתיים';
    detail := n || ' התראות מחכות מאז ' || to_char(last_end at time zone app.tz(), 'DD.MM HH24:MI')
              || ' – הן בפעמון, רק לא בטלפון. השליחה (GitHub Actions, notify) כנראה נתקעה.';
  end if;
  return next;

  -- the scheduling engine: failed runs this week (one the coordinator stopped is not a failure), and a
  -- run stuck in the queue
  select count(*) into n from schedule_jobs where status = 'failed' and created_at > now() - interval '7 days'
     and coalesce(error, '') not like 'בוטל על ידי%';
  select count(*) into m from schedule_jobs
   where (status = 'queued' and created_at < now() - interval '30 minutes')
      or (status = 'running' and coalesce(started_at, created_at) < now() - interval '45 minutes');
  key := 'engine';
  if n = 0 and m = 0 then
    state := 'ok';
    select 'הרצה אחרונה ' || to_char(finished_at at time zone app.tz(), 'DD.MM HH24:MI') into value
      from schedule_jobs where status = 'done' order by finished_at desc nulls last limit 1;
    value := coalesce(value, 'אין הרצות');
    detail := 'אין הרצות שנכשלו ב-7 הימים האחרונים, ואין בקשות שתקועות בתור.';
  else
    state := 'bad';
    value := concat_ws(' · ', case when n > 0 then n || ' נכשלו' end, case when m > 0 then m || ' תקועות' end);
    select string_agg(to_char(created_at at time zone app.tz(), 'DD.MM HH24:MI') || ' – ' || coalesce(left(error, 120), status::text), E'\n' order by created_at desc)
      into detail from (select * from schedule_jobs
                         where (status = 'failed' and created_at > now() - interval '7 days' and coalesce(error, '') not like 'בוטל על ידי%')
                            or (status = 'queued' and created_at < now() - interval '30 minutes')
                            or (status = 'running' and coalesce(started_at, created_at) < now() - interval '45 minutes')
                         order by created_at desc limit 5) j;
  end if;
  return next;

  -- errors in the app this week, by kind
  select count(*) into n from client_errors where at > now() - interval '7 days';
  key := 'errors';
  if n = 0 then
    state := 'ok'; value := 'אין'; detail := 'אף שגיאה באפליקציה בשבוע האחרון.';
  else
    select count(distinct message) into m from client_errors where at > now() - interval '7 days';
    state := 'bad'; value := n || ' השבוע · ' || m || ' סוגים';
    -- two lines a kind: how often, where, who and which version; then the message itself (a line of its
    -- own – it is mostly English, and mixed with Hebrew on one line it reads backwards)
    select string_agg(g.c || ' פעמים' || coalesce(' · ' || g.pages, '') || coalesce(' · ' || g.roles, '') || coalesce(' · ' || g.versions, '')
                      || E'\n' || g.message, E'\n' order by g.c desc)
      into lines from (
        select message, count(*) as c, string_agg(distinct page, ', ') as pages, string_agg(distinct role, ', ') as roles,
               string_agg(distinct version, ', ') as versions
        from client_errors where at > now() - interval '7 days' group by message order by count(*) desc limit 6) g;
    detail := lines;
  end if;
  return next;

  -- the site and the database on the same version
  select version into ver from app.spec_document where id = 1;
  key := 'version';
  if p_version is null then
    state := 'unknown'; value := coalesce(ver, '?'); detail := '';
  elsif p_version = ver then
    state := 'ok'; value := 'האתר והמסד – ' || ver; detail := 'האתר ובסיס הנתונים באותה גרסה.';
  else
    state := 'bad'; value := 'האתר ' || p_version || ' · המסד ' || coalesce(ver, '?');
    detail := 'האתר ובסיס הנתונים בגרסאות שונות – עדכון לא עלה עד הסוף (db-migrate או Workers Builds).';
  end if;
  return next;

  -- ---- the free plan's limits (supabase.com/pricing, Free: 500 MB database, 1 GB files, 50,000
  -- monthly active users, 5 GB egress, paused after a week without use) ----

  -- the database size, the biggest tables, and the pace: a month back from the daily record
  declare
    size_now bigint := pg_database_size(current_database());
    cap bigint := 500 * 1024 * 1024;
    past_size bigint;
    past_at timestamptz;
    per_day numeric;
    pct numeric;
  begin
    select (detail)::bigint, at into past_size, past_at from system_events
     where kind = 'db_size' and at < now() - interval '6 days' and detail ~ '^[0-9]+$'
     order by at desc limit 1;
    pct := round(100.0 * size_now / cap);
    key := 'db_size';
    state := case when pct >= 90 then 'bad' when pct >= 70 then 'warn' else 'ok' end;
    value := round(size_now / 1048576.0) || ' מ״ב מתוך 500 · ' || pct || '%';
    select string_agg(round(t.bytes / 1048576.0, 1) || ' מ״ב – ' || t.name, E'\n' order by t.bytes desc) into lines
      from (select c.relname as name, pg_total_relation_size(c.oid) as bytes from pg_class c
             join pg_namespace ns on ns.oid = c.relnamespace
            where ns.nspname in ('public', 'auth') and c.relkind = 'r'
            order by 2 desc limit 4) t;
    if past_size is not null and size_now > past_size then
      per_day := (size_now - past_size) / greatest(1, extract(epoch from now() - past_at) / 86400);
      detail := 'גדל ' || round(per_day * 30 / 1048576.0, 1) || ' מ״ב בחודש – בקצב הזה מלא בעוד כ-'
                || round((cap - size_now) / per_day / 30) || ' חודשים. ';
    else
      detail := 'הקצב יוצג אחרי שבוע של מדידה. ';
    end if;
    detail := detail || 'מעל 500 מ״ב השירות החינמי עלול לעבור לקריאה בלבד. הטבלאות הגדולות:' || E'\n' || coalesce(lines, '');
  end;
  return next;

  -- file storage (1 GB) – only if files are kept at all
  key := 'storage';
  if to_regclass('storage.objects') is null then
    state := 'ok'; value := 'לא בשימוש'; detail := 'המערכת לא שומרת קבצים. המגבלה: 1 ג״ב.';
  else
    execute $q$select coalesce(sum((metadata ->> 'size')::bigint), 0) from storage.objects$q$ into n;
    state := case when n >= 0.9 * 1073741824 then 'bad' when n >= 0.7 * 1073741824 then 'warn' else 'ok' end;
    value := round(n / 1048576.0) || ' מ״ב מתוך 1 ג״ב';
    detail := 'קבצים שמורים (Storage). המגבלה: 1 ג״ב.';
  end if;
  return next;

  -- monthly active users (50,000) – those who signed in in the last 30 days
  key := 'users';
  if exists (select 1 from information_schema.columns where table_schema = 'auth' and table_name = 'users' and column_name = 'last_sign_in_at') then
    execute $q$select count(*) from auth.users where last_sign_in_at > now() - interval '30 days'$q$ into n;
    state := case when n >= 45000 then 'bad' when n >= 35000 then 'warn' else 'ok' end;
    value := n || ' מתוך 50,000';
    detail := 'משתמשים שנכנסו ב-30 הימים האחרונים.';
  else
    state := 'unknown'; value := 'אין נתון'; detail := '';
  end if;
  return next;

  -- the pause after a week without use: the last sign-in or clock run, and the keep-alive every 3 days
  key := 'pause';
  select max(t) into last_end from (
    select max(created_at) as t from notifications
    union all select max(at) from client_errors
    union all select max(finished_at) from schedule_jobs) x;
  state := 'ok';
  value := 'פעיל';
  detail := 'שירות חינמי מושהה אחרי שבוע בלי שימוש. keep-alive (GitHub Actions) פונה כל 3 ימים, והשעון רץ כל 15 דקות.'
            || coalesce(' פעילות אחרונה: ' || to_char(last_end at time zone app.tz(), 'DD.MM HH24:MI') || '.', '');
  return next;

  -- egress (5 GB a month): not seen from inside the database
  key := 'egress';
  state := 'unknown';
  value := 'לא נמדד מכאן';
  detail := 'תעבורה יוצאת – 5 ג״ב בחודש בשירות החינמי. רואים אותה רק בלוח של Supabase: Settings › Usage.';
  return next;
end $$;
revoke all on function app.health_rows(text) from public, anon;

create or replace function public.system_health(p_version text default null) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  -- the coordinator, his deputy and the unit commander (with the second factor, as for the unit's numbers)
  if not (app.is_staff() or (app.has_role('unit_commander') and app.mfa_passed())) then
    raise exception 'insufficient privilege' using errcode = '42501';
  end if;
  return (select coalesce(jsonb_agg(to_jsonb(r)), '[]') from app.health_rows(p_version) r);
end $$;
revoke all on function public.system_health(text) from public, anon;
grant execute on function public.system_health(text) to authenticated;

-- Red → a notification to each coordinator, once a day for each kind. The version is checked by the
-- screen only (it needs the site's version); errors only from three in a day. Old errors go after 30 days.
create or replace function app.health_alert() returns int
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  r record;
  u record;
  sent int := 0;
  titles jsonb := '{"backup":"הגיבוי לא תקין","clock":"השעון של התזכורות לא רץ","push":"התראות לא יוצאות לטלפון","engine":"מנוע השיבוץ נכשל","errors":"שגיאות אצל עובדים","db_size":"בסיס הנתונים מתקרב למגבלה","storage":"הקבצים מתקרבים למגבלה","users":"מספר המשתמשים מתקרב למגבלה"}';
begin
  delete from client_errors where at < now() - interval '30 days';
  delete from system_events where at < now() - interval '400 days' or (kind <> 'db_size' and at < now() - interval '90 days');
  -- the database size once a day: the pace it grows
  if not exists (select 1 from system_events where kind = 'db_size' and at > now() - interval '20 hours') then
    insert into system_events (kind, ok, detail) values ('db_size', true, pg_database_size(current_database())::text);
  end if;
  -- a limit warns from 80 % (not every yellow): db_size then counts as red here
  for r in select * from app.health_rows(null) h
            where h.key not in ('version', 'pause', 'egress')
              and (h.state = 'bad' or (h.key = 'db_size' and pg_database_size(current_database()) >= 0.8 * 500 * 1024 * 1024)) loop
    continue when r.key = 'errors' and (select count(*) from client_errors where at > now() - interval '1 day') < 3;
    for u in select distinct ur.user_id from user_roles ur join app_users au on au.id = ur.user_id
              where ur.role = 'coordinator' and not au.is_locked
                and (ur.valid_from is null or ur.valid_from <= now()) and (ur.valid_to is null or ur.valid_to > now()) loop
      continue when exists (select 1 from notifications x where x.recipient_user_id = u.user_id and x.type = 'system_health'
                             and x.payload ->> 'key' = r.key and x.created_at > now() - interval '1 day');
      insert into notifications (recipient_user_id, type, payload)
      values (u.user_id, 'system_health',
              jsonb_build_object('key', r.key, 'title', 'מצב המערכת: ' || (titles ->> r.key), 'body', r.value, 'url', '/health'));
      sent := sent + 1;
    end loop;
  end loop;
  return sent;
end $$;
revoke all on function app.health_alert() from public, anon, authenticated;

-- the clock runs the check too (every 15 minutes)
do $mig$
declare d text;
begin
  d := pg_get_functiondef('app.notify_tick()'::regprocedure);
  if position('app.health_alert()' in d) = 0 then
    d := replace(d, E'  if waiting > 0 then woke := app.wake_notify(); end if;',
                    E'  perform app.health_alert();   -- "מצב המערכת" (3.6.0)\n  if waiting > 0 then woke := app.wake_notify(); end if;');
    if position('app.health_alert()' in d) = 0 then raise exception 'notify_tick: the health check was not added'; end if;
    execute d;
  end if;
end $mig$;
