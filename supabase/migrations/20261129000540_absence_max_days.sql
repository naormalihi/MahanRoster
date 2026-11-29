-- 2.79.0: an absence type may cap its length – "אחר" up to 7 days. Checked whoever enters it
-- (the employee or אחראי השיבוצים); absences from before stay as they are.

alter table absence_types add column if not exists max_days int check (max_days is null or max_days > 0);
update absence_types set max_days = 7 where name = 'אחר' and max_days is null;

create or replace function app.absence_max_days() returns trigger
language plpgsql set search_path = public, pg_temp as $$
declare t absence_types;
        days int;
begin
  select * into t from absence_types where id = new.absence_type_id;
  if t.max_days is null then return new; end if;
  -- the days it covers, the last one included (it ends at midnight after it)
  days := (new.ends_at at time zone app.tz())::date - (new.starts_at at time zone app.tz())::date;
  if days > t.max_days then
    raise exception 'היעדרות מסוג "%" – עד % ימים (ביקשת %)', t.name, t.max_days, days;
  end if;
  return new;
end $$;

drop trigger if exists absences_max_days on absences;
create trigger absences_max_days before insert or update of starts_at, ends_at, absence_type_id on absences
  for each row execute function app.absence_max_days();

-- the employee's form shows the cap
CREATE OR REPLACE FUNCTION public.my_input_options()
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  select case when app.my_soldier() is null then null else jsonb_build_object(
    'exemption_types', coalesce((select jsonb_agg(jsonb_build_object('id', t.id, 'name', t.name,
                                                                     'requires_duty_list', t.requires_duty_list) order by t.name)
                                 from exemption_types t where t.auto_rule is null and t.is_active), '[]'),
    'eligible_tasks', coalesce((select jsonb_agg(jsonb_build_object('id', t.id, 'name', t.name) order by t.name)
                                from task_types t where t.id = any(app.eligible_task_types(app.my_soldier()))), '[]'),
    'absence_types', coalesce((select jsonb_agg(jsonb_build_object('id', t.id, 'name', t.name,
                                                                   'requires_reason', t.requires_reason,
                                                                   'max_days', t.max_days) order by t.name)
                               from absence_types t where not t.requires_approval), '[]'),
    'block_quota_per_month', coalesce((app.setting('block_quota_per_month') #>> '{}')::int, 1),
    'cycles', coalesce((select jsonb_agg(jsonb_build_object('id', c.id, 'name', c.name, 'start_date', c.start_date, 'end_date', c.end_date,
                                                            'deadline', c.exemption_deadline,
                                                            'published', c.status in ('published', 'closed'), 'published_at', c.published_at,
                                                            'open', c.status not in ('published', 'closed')
                                                                    and (c.exemption_deadline is null or c.exemption_deadline > now()))
                                         order by c.start_date)
                        from cycles c where c.end_date >= current_date), '[]')
  ) end
$function$;
