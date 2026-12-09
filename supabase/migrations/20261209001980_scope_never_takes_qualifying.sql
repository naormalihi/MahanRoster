-- 3.7.8 – a duty an exemption's type qualifies for is never in its scope.
--
-- An exemption can carry its own list of duties (chosen when it was entered – "פטור מלא" with every
-- duty ticked), and that list won over the type: ממלכ"ת יום, marked "מזכה" in the type, was in it,
-- and the one exempted was "not available the whole cycle" for it. Now the duties the type qualifies
-- for come out of the scope, whatever it was made of – the list, the type's mapping, or ת"ש.

create or replace function app.exemption_scope(p_type uuid, p_explicit uuid[]) returns uuid[]
language sql stable as $$
  with q as (
    select coalesce(array_agg(d.task_type_id), '{}') as ids from exemption_type_duties d
    where d.exemption_type_id = p_type and d.effect = 'qualifies'
  ),
  raw as (
    select case
      when coalesce(cardinality(p_explicit), 0) > 0 then p_explicit
      when (select home_nightly from exemption_types where id = p_type)
        then (select array_agg(id order by id) from task_types where tash_rule <> 'home')
      when exists (select 1 from exemption_type_duties d where d.exemption_type_id = p_type and d.effect = 'excludes')
        then (select array_agg(d.task_type_id order by d.task_type_id) from exemption_type_duties d
              where d.exemption_type_id = p_type and d.effect = 'excludes')
      -- no duty it excludes, but some it qualifies for: everything but those (3.7.6)
      when cardinality((select ids from q)) > 0
        then (select array_agg(t.id order by t.id) from task_types t)
    end as sc
  )
  select case when raw.sc is null then null
              else coalesce((select array_agg(x order by x) from unnest(raw.sc) x where x <> all (q.ids)), '{}') end
  from raw, q
$$;
