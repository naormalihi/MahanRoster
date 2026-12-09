-- 3.7.9: an employee cancels a request of his own also after the cycle's closing date, and an approved
-- exemption too – at once (a cancellation only adds availability: it breaks no assignment). After the
-- closing date or of an approved exemption, נע"ת and מ"מ get a notice. What already passed stays: an
-- absence or an approved exemption that began – ends yesterday (the days that passed count for the
-- score and the availability credit). What נע"ת entered for him – still only through נע"ת.

-- נע"ת and מ"מ: "<name> ביטל/ה ..." (gaf commanders – no: nothing for them to decide)
create or replace function app.notify_request_cancelled(p_soldier uuid, p_what text) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare so soldiers; r record;
begin
  select * into so from soldiers where id = p_soldier;
  for r in select * from app.request_alert_users(so.gaf_id) where not info_only loop
    insert into notifications (recipient_user_id, type, payload)
    values (r.user_id, 'request_cancelled',
            jsonb_build_object('title', 'ביטול בקשה – ' || so.full_name, 'body', p_what, 'url', '/cycle/constraints'));
  end loop;
end $$;
revoke all on function app.notify_request_cancelled(uuid, text) from public, anon, authenticated;

create or replace function public.cancel_my_date_block(p_id uuid) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare sid uuid := app.require_my_soldier(); b date_blocks;
begin
  select * into b from date_blocks where id = p_id and soldier_id = sid and status = 'active';
  if not found then raise exception 'החסימה לא נמצאה'; end if;
  if b.received_via is distinct from 'system' or b.on_behalf_of is not null then
    raise exception 'את החסימה הזו הזין אחראי השיבוצים – לביטול פנה אליו';
  end if;
  if b.day < (now() at time zone app.tz())::date then raise exception 'אי אפשר לבטל חסימה של יום שעבר'; end if;
  update date_blocks set status = 'cancelled' where id = p_id;
  if not app.self_entry_open(b.day) then
    perform app.notify_request_cancelled(sid, 'חסימה ל-' || to_char(b.day, 'FMDD.FMMM') || ' – אחרי מועד הסגירה');
  end if;
end $$;

create or replace function public.cancel_my_absence(p_id uuid) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  sid uuid := app.require_my_soldier();
  a absences;
  today timestamptz := date_trunc('day', now() at time zone app.tz()) at time zone app.tz();
  t text;
begin
  select * into a from absences where id = p_id and soldier_id = sid and status in ('active', 'pending');
  if not found then raise exception 'ההיעדרות לא נמצאה'; end if;
  if a.received_via is distinct from 'system' or a.on_behalf_of is not null then raise exception 'את ההיעדרות הזו הזין אחראי השיבוצים – לביטול פנה אליו'; end if;
  if a.ends_at <= now() then raise exception 'אי אפשר לבטל היעדרות שכבר הסתיימה'; end if;
  select name into t from absence_types where id = a.absence_type_id;
  if a.starts_at < today then
    -- began before today: the days that passed stay, it ends at the start of today
    update absences set ends_at = today, cancel_reason = 'קוצר על ידי העובד' where id = p_id;
  else
    update absences set status = 'cancelled', cancelled_by = auth.uid(), cancel_reason = 'בוטל על ידי העובד' where id = p_id;
  end if;
  if a.status = 'active' and not app.self_entry_open((a.starts_at at time zone app.tz())::date) then
    perform app.notify_request_cancelled(sid, t || ' ' || to_char(a.starts_at at time zone app.tz(), 'FMDD.FMMM')
      || '–' || to_char((a.ends_at - interval '1 microsecond') at time zone app.tz(), 'FMDD.FMMM')
      || case when a.starts_at < today then ' – קוצרה עד היום' else '' end);
  end if;
end $$;

create or replace function public.withdraw_my_exemption(p_id uuid) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  sid uuid := app.require_my_soldier();
  e exemptions;
  today date := (now() at time zone app.tz())::date;
  t text;
begin
  select * into e from exemptions where id = p_id and soldier_id = sid and status in ('pending', 'approved');
  if not found then raise exception 'הבקשה לא נמצאה'; end if;
  if e.source is distinct from 'soldier' then raise exception 'את הפטור הזה הזין אחראי השיבוצים – לביטול פנה אליו'; end if;
  if e.status = 'pending' then
    update exemptions set status = 'cancelled', decided_at = now(), decision_reason = 'בוטל על ידי העובד' where id = p_id;
    return;
  end if;
  if e.end_date < today then raise exception 'אי אפשר לבטל פטור שכבר הסתיים'; end if;
  select name into t from exemption_types where id = e.exemption_type_id;
  if e.start_date < today then
    -- began: the days that passed stay, it ends yesterday
    update exemptions set end_date = today - 1, internal_note = concat_ws(' · ', nullif(internal_note, ''), 'קוצר על ידי העובד ב-' || to_char(today, 'FMDD.FMMM'))
     where id = p_id;
  else
    update exemptions set status = 'cancelled', decided_at = now(), decision_reason = 'בוטל על ידי העובד אחרי האישור' where id = p_id;
  end if;
  perform app.notify_request_cancelled(sid, t || ' ' || to_char(e.start_date, 'FMDD.FMMM') || '–' || to_char(e.end_date, 'FMDD.FMMM')
    || case when e.start_date < today then ' – קוצר עד אתמול' else ' – פטור שאושר' end);
end $$;

-- "הבקשות שלי": what he may cancel now
do $mig$
declare d text;
begin
  d := pg_get_functiondef('public.my_requests()'::regprocedure);
  d := replace(d, $s$'is_urgent', e.is_urgent, 'mine', e.source = 'soldier',$s$,
                  $s$'is_urgent', e.is_urgent, 'mine', e.source = 'soldier',
        'can_cancel', e.source = 'soldier' and (e.status = 'pending' or (e.status = 'approved' and e.end_date >= (now() at time zone app.tz())::date)),$s$);
  d := replace(d, $s$'open', app.self_entry_open(b.day)) order by b.day)$s$,
                  $s$'open', app.self_entry_open(b.day),
                                                            'can_cancel', b.received_via = 'system' and b.on_behalf_of is null and b.day >= (now() at time zone app.tz())::date) order by b.day)$s$);
  d := replace(d, $s$'status', a.status, 'decision_reason', a.decision_reason) order by a.starts_at)$s$,
                  $s$'status', a.status, 'decision_reason', a.decision_reason,
                                                              'can_cancel', a.received_via = 'system' and a.on_behalf_of is null and a.status in ('active', 'pending') and a.ends_at > now()) order by a.starts_at)$s$);
  if (length(d) - length(replace(d, 'can_cancel', ''))) / length('can_cancel') <> 3 then
    raise exception 'my_requests not changed';
  end if;
  execute d;
end $mig$;
