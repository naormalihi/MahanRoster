-- 2.84.0: an absence of type "מבחן" – a single day, the exam's name as its reason, up to 6 in a half-year
-- (the cycle it falls in; with no cycle – the calendar half-year). An absence type may cap how many
-- of it an employee has in a cycle (max_per_cycle). Checked for the employee and for אחראי השיבוצים.

alter table absence_types add column if not exists max_per_cycle int check (max_per_cycle is null or max_per_cycle > 0);
insert into absence_types (name, requires_approval, requires_reason, max_days, max_per_cycle)
values ('מבחן', false, true, 1, 6)
on conflict (name) do update set requires_reason = true, max_days = 1, max_per_cycle = 6;

create or replace function app.absence_per_cycle() returns trigger
language plpgsql set search_path = public, pg_temp as $$
declare t absence_types;
        d date;
        a date;
        b date;
        n int;
begin
  if new.status <> 'active' then return new; end if;
  select * into t from absence_types where id = new.absence_type_id;
  if t.max_per_cycle is null then return new; end if;
  d := (new.starts_at at time zone app.tz())::date;
  select c.start_date, c.end_date into a, b from cycles c where d between c.start_date and c.end_date order by c.start_date limit 1;
  if a is null then  -- no cycle yet: the calendar half-year
    a := make_date(extract(year from d)::int, case when extract(month from d) <= 6 then 1 else 7 end, 1);
    b := (a + interval '6 months')::date - 1;
  end if;
  select count(*) into n from absences x
  where x.soldier_id = new.soldier_id and x.absence_type_id = new.absence_type_id and x.status = 'active'
    and x.id <> new.id and (x.starts_at at time zone app.tz())::date between a and b;
  if n >= t.max_per_cycle then
    raise exception 'היעדרות מסוג "%" – עד % בחציון (כבר יש %)', t.name, t.max_per_cycle, n;
  end if;
  return new;
end $$;

drop trigger if exists absences_per_cycle on absences;
create trigger absences_per_cycle before insert or update of starts_at, absence_type_id, status on absences
  for each row execute function app.absence_per_cycle();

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
                                                                   'max_days', t.max_days, 'max_per_cycle', t.max_per_cycle) order by t.name)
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
$function$;;
