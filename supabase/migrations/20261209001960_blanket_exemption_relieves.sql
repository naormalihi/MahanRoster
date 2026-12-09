-- 3.7.7 – a blanket exemption gives priority again.
--
-- 3.7.6 made the scope of a type that only qualifies (no duty it excludes – "פטור מלא" that leaves
-- ממלכ"ת יום open) explicit: everything but the duties it qualifies for. exemption_relieves read a
-- null scope as "blanket"; with the explicit list it looked for a duty he is fit for – and one who is
-- fit for none (a rank no list takes) lost priority for ממלכ"ת יום. A blanket exemption is blanket:
-- by kind, or a type with no duty it excludes and no list of its own.

create or replace function app.exemption_relieves(p_exemption uuid) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select e.kind = 'full'
      or (coalesce(cardinality(e.excluded_task_type_ids), 0) = 0
          and not coalesce(et.home_nightly, false)
          and not exists (select 1 from exemption_type_duties d
                          where d.exemption_type_id = e.exemption_type_id and d.effect = 'excludes'))
      or exists (
    select 1 from app.task_eligibility(e.soldier_id, greatest(e.start_date, current_date), greatest(e.end_date, current_date)) te
    join task_types t on t.id = te.task_type_id
    where te.task_type_id = any(x.sc) and not t.qualifying_duty
      and (te.ok or te.reason not in ('רק לחובה', 'רק לקבע', 'סוג שירות', 'רק לגברים', 'רק לנשים', 'דרגה',
                                       'לא באוכלוסייה של המשימה', 'שח״ר', 'רק לשח״ר', 'תפקיד שני', 'לא לבעלי ת״ש')))
  from exemptions e
  join exemption_types et on et.id = e.exemption_type_id
  cross join lateral (select app.exemption_scope(e.exemption_type_id, e.excluded_task_type_ids) as sc) x
  where e.id = p_exemption
$$;
