-- 3.7.2 – "משימה לבעלי פטור בלבד" (ממלכ"ת יום), by the instruction:
--
-- 1. One setting. "מזכה" and "רק לבעלי פטור" were two switches; the instruction knows one kind of duty –
--    only for those with priority. qualifying_duty and priority_only now go together (a trigger keeps
--    them so); every qualifying duty becomes priority-only.
-- 2. An exemption gives priority only when it really relieved him of something (3.7.1 counted any): a
--    full exemption, one with no mapping (it exempts from everything), or one that exempts him from at
--    least one other duty he is fit for – by service, gender, rank, population, שח"ר, second role, ת"ש.
--    "A רס"ל exempt from guard duty that frees him from מפקד תורן" – yes; an exemption from a duty
--    only officers do, for one who is not an officer – no: he does his duties like everyone.

create or replace function app.exemption_relieves(p_exemption uuid) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select e.kind = 'full' or x.sc is null or exists (
    select 1 from app.task_eligibility(e.soldier_id, greatest(e.start_date, current_date), greatest(e.end_date, current_date)) te
    join task_types t on t.id = te.task_type_id
    where te.task_type_id = any(x.sc) and not t.qualifying_duty
      -- fit for it but for an exemption: no reason, or the exemption's own (the last branch)
      and (te.ok or te.reason not in ('רק לחובה', 'רק לקבע', 'סוג שירות', 'רק לגברים', 'רק לנשים', 'דרגה',
                                       'לא באוכלוסייה של המשימה', 'שח״ר', 'רק לשח״ר', 'תפקיד שני', 'לא לבעלי ת״ש')))
  from exemptions e
  cross join lateral (select app.exemption_scope(e.exemption_type_id, e.excluded_task_type_ids) as sc) x
  where e.id = p_exemption
$$;

do $mig$
declare d text;
begin
  d := pg_get_functiondef('app.slot_candidates_for(uuid,uuid)'::regprocedure);
  d := replace(d, $s$             or exists (select 1 from exemptions e where e.soldier_id = sn.soldier_id and e.status = 'approved'
                          and e.start_date <= last_d and e.end_date >= first_d)) then 'not_priority' end,$s$,
                  $s$             or exists (select 1 from exemptions e where e.soldier_id = sn.soldier_id and e.status = 'approved'
                          and e.start_date <= last_d and e.end_date >= first_d
                          and app.exemption_relieves(e.id))) then 'not_priority' end,$s$);
  if position('app.exemption_relieves(e.id))) then ''not_priority''' in d) = 0 then
    raise exception 'slot_candidates_for not changed';
  end if;
  execute d;

  d := pg_get_functiondef('app.potential_static(uuid)'::regprocedure);
  d := replace(d, $s$                          and e.start_date <= (select end_date from c) and e.end_date >= (select start_date from c))) then 'not_priority' end,$s$,
                  $s$                          and e.start_date <= (select end_date from c) and e.end_date >= (select start_date from c)
                          and app.exemption_relieves(e.id))) then 'not_priority' end,$s$);
  if position('app.exemption_relieves(e.id))) then ''not_priority''' in d) = 0 then
    raise exception 'potential_static not changed';
  end if;
  execute d;

  -- the engine's input: each exemption says whether it relieves
  d := pg_get_functiondef('app.build_solver_input_base(uuid,job_kind)'::regprocedure);
  d := replace(d, $s$        'restricted_hours', e.restricted_hours,
        'qualifies_task_type_ids',$s$,
                  $s$        'restricted_hours', e.restricted_hours,
        'relieves', app.exemption_relieves(e.id),
        'qualifies_task_type_ids',$s$);
  if position('''relieves'', app.exemption_relieves(e.id)' in d) = 0 then
    raise exception 'build_solver_input_base not changed';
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
             and e.end_date >= (s.starts_at at time zone app.tz())::date
             and app.exemption_relieves(e.id)))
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
                                              and e.start_date <= last_d and e.end_date >= first_d
                                              and app.exemption_relieves(e.id))))), '{}');
end $$;

-- 1. one setting
create or replace function app.task_priority_only_sync() returns trigger
language plpgsql as $$
begin
  new.priority_only := new.qualifying_duty;
  return new;
end $$;

drop trigger if exists task_priority_only_sync on task_types;
create trigger task_priority_only_sync before insert or update of qualifying_duty, priority_only on task_types
  for each row execute function app.task_priority_only_sync();

update task_types set priority_only = qualifying_duty where priority_only is distinct from qualifying_duty;
