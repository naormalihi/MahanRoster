-- 3.7.0: "רק לבעלי פטור" – a qualifying duty (ממלכ"ת יום) whose performers and reserves come only from
-- those with priority for it: parents, holders of a qualifying exemption and the populations listed on
-- the type. A reserve from the performer's gaf when one can, else from another gaf – even a mandatory
-- one. No one with priority free: the slot (or the reserve) stays empty and shows among the gaps.
-- A manual assignment of another is allowed, with a warning ("לא בעל פטור"), and is counted among
-- the draft's "no longer valid".
alter table public.task_types add column if not exists priority_only boolean not null default false;
alter table public.task_types drop constraint if exists task_types_priority_only_qualifying;
alter table public.task_types add constraint task_types_priority_only_qualifying
  check (not priority_only or qualifying_duty);

-- on for ממלכ"ת יום, as decided (8.12)
update public.task_types set priority_only = true
 where qualifying_duty and replace(name, '"', '') like '%ממלכת יום%';

do $mig$
declare d text;
begin
  -- the engine: the list of such duties
  d := pg_get_functiondef('public.build_solver_input(uuid,job_kind)'::regprocedure);
  d := replace(d, $s$    'annual_last', coalesce(($s$,
                  $s$    'priority_only_tasks', coalesce((select jsonb_agg(t.id::text) from task_types t where t.priority_only), '[]'),
    'annual_last', coalesce(($s$);
  if position('priority_only_tasks' in d) = 0 then raise exception 'build_solver_input not changed'; end if;
  execute d;

  -- the candidates of a slot (manual, swaps, the draft's checks): "not_priority"
  d := pg_get_functiondef('app.slot_candidates_for(uuid,uuid)'::regprocedure);
  d := replace(d, $s$      case when not t.qualifying_duty and sn.qualifies_day_only then 'qualifying_only' end,$s$,
                  $s$      case when not t.qualifying_duty and sn.qualifies_day_only then 'qualifying_only' end,
      case when t.priority_only and not (
             sn.qualifies_day_only
             or (cardinality(t.eligible_populations) > 0 and t.eligible_populations && sn.populations)
             or exists (select 1 from exemptions e join exemption_type_duties etd on etd.exemption_type_id = e.exemption_type_id
                        where e.soldier_id = sn.soldier_id and e.status = 'approved' and etd.effect = 'qualifies'
                          and etd.task_type_id = t.id and e.start_date <= first_d and e.end_date >= last_d)) then 'not_priority' end,$s$);
  if position('not_priority' in d) = 0 then raise exception 'slot_candidates_for not changed'; end if;
  execute d;

  -- the potential matrix: a qualifying exemption anywhere in the cycle counts
  d := pg_get_functiondef('app.potential_static(uuid)'::regprocedure);
  d := replace(d, $s$      case when not t.qualifying_duty and sn.qualifies_day_only then 'qualifying_only' end,$s$,
                  $s$      case when not t.qualifying_duty and sn.qualifies_day_only then 'qualifying_only' end,
      case when t.priority_only and not (
             sn.qualifies_day_only
             or (cardinality(t.eligible_populations) > 0 and t.eligible_populations && sn.populations)
             or exists (select 1 from exemptions e join exemption_type_duties etd on etd.exemption_type_id = e.exemption_type_id
                        where e.soldier_id = sn.soldier_id and e.status = 'approved' and etd.effect = 'qualifies'
                          and etd.task_type_id = t.id and e.start_date <= (select end_date from c)
                          and e.end_date >= (select start_date from c))) then 'not_priority' end,$s$);
  if position('not_priority' in d) = 0 then raise exception 'potential_static not changed'; end if;
  execute d;
end $mig$;
