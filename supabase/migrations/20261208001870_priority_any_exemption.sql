-- 3.7.1: in a duty "רק לבעלי פטור", a holder of ANY approved exemption in force on the duty's days
-- (of any type, that does not exempt him from this duty) has priority – besides parents, holders of a
-- qualifying exemption and the populations listed on the type. In 3.7.0 only a "qualifying" exemption
-- counted, and a unit whose exempt employees hold ordinary exemptions (medical, partial…) had no one
-- with priority: every ממלכ"ת יום stayed empty. (An exemption that does exempt him from the duty keeps
-- him out anyway, by the "exemption" reason.)
do $mig$
declare d text;
begin
  -- the candidates of a slot
  d := pg_get_functiondef('app.slot_candidates_for(uuid,uuid)'::regprocedure);
  d := replace(d, $s$                          and etd.task_type_id = t.id and e.start_date <= first_d and e.end_date >= last_d)) then 'not_priority' end,$s$,
                  $s$                          and etd.task_type_id = t.id and e.start_date <= first_d and e.end_date >= last_d)
             or exists (select 1 from exemptions e where e.soldier_id = sn.soldier_id and e.status = 'approved'
                          and e.start_date <= last_d and e.end_date >= first_d)) then 'not_priority' end,$s$);
  if position('e.start_date <= last_d and e.end_date >= first_d)) then ''not_priority''' in d) = 0 then
    raise exception 'slot_candidates_for not changed';
  end if;
  execute d;

  -- the potential matrix: an exemption anywhere in the cycle
  d := pg_get_functiondef('app.potential_static(uuid)'::regprocedure);
  d := replace(d, $s$                          and e.end_date >= (select start_date from c))) then 'not_priority' end,$s$,
                  $s$                          and e.end_date >= (select start_date from c))
             or exists (select 1 from exemptions e where e.soldier_id = sn.soldier_id and e.status = 'approved'
                          and e.start_date <= (select end_date from c) and e.end_date >= (select start_date from c))) then 'not_priority' end,$s$);
  if (length(d) - length(replace(d, 'not_priority', ''))) / length('not_priority') <> 1
     or position('e.status = ''approved''
                          and e.start_date <= (select end_date from c)' in d) = 0 then
    raise exception 'potential_static not changed';
  end if;
  execute d;
end $mig$;

-- who has priority for a slot (the order check, the manual "עדיפות – זכאי" chip)
create or replace function app.qualifying_priority(p_soldier uuid, p_slot uuid) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select not t.qualifying_duty
      or coalesce(sn.qualifies_day_only, false)
      or (cardinality(t.eligible_populations) > 0 and t.eligible_populations && sn.populations)
      or exists (
           select 1 from exemptions e
           join exemption_type_duties d on d.exemption_type_id = e.exemption_type_id
                                       and d.effect = 'qualifies' and d.task_type_id = t.id
           where e.soldier_id = p_soldier and e.status = 'approved'
             and e.start_date <= (s.starts_at at time zone app.tz())::date
             and e.end_date >= ((s.ends_at - interval '1 microsecond') at time zone app.tz())::date)
      -- 3.7.1: "רק לבעלי פטור" – any approved exemption in force on the duty's days
      or (t.priority_only and exists (
           select 1 from exemptions e
           where e.soldier_id = p_soldier and e.status = 'approved'
             and e.start_date <= ((s.ends_at - interval '1 microsecond') at time zone app.tz())::date
             and e.end_date >= (s.starts_at at time zone app.tz())::date))
  from slots s
  join task_types t on t.id = s.task_type_id
  left join cycle_soldier_snapshot sn on sn.cycle_id = s.cycle_id and sn.soldier_id = p_soldier
  where s.id = p_slot
$$;

create or replace function public.qualifying_priority(p_slot uuid) returns uuid[]
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  s slots;
  t task_types;
  first_d date;
  last_d date;
begin
  perform app.require_staff();
  select * into s from slots where id = p_slot;
  if not found then raise exception 'slot % not found', p_slot; end if;
  select * into t from task_types where id = s.task_type_id;
  if not t.qualifying_duty then return '{}'; end if;
  first_d := (s.starts_at at time zone app.tz())::date;
  last_d  := ((s.ends_at - interval '1 microsecond') at time zone app.tz())::date;
  return coalesce((
    select array_agg(sn.soldier_id)
    from cycle_soldier_snapshot sn
    where sn.cycle_id = s.cycle_id
      and (sn.qualifies_day_only
           or (cardinality(t.eligible_populations) > 0 and t.eligible_populations && sn.populations)
           or exists (select 1 from exemptions e join exemption_type_duties d on d.exemption_type_id = e.exemption_type_id
                      where e.soldier_id = sn.soldier_id and e.status = 'approved' and d.effect = 'qualifies'
                        and d.task_type_id = t.id and e.start_date <= first_d and e.end_date >= last_d)
           -- 3.7.1: "רק לבעלי פטור" – any approved exemption in force on the duty's days
           or (t.priority_only and exists (select 1 from exemptions e where e.soldier_id = sn.soldier_id and e.status = 'approved'
                                              and e.start_date <= last_d and e.end_date >= first_d)))), '{}');
end $$;
