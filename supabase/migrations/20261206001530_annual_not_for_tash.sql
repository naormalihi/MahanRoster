-- 3.4.10: whoever has a ת"ש (3–7) is exempt from אמ"ת and הגנ"ש. The annual tasks are marked
-- "לא מתאימה לת"ש" – the engine, the eligible list and the potential already keep it; the employee's
-- own screens (what he may be given) now keep it too.

update task_types set tash_rule = 'closed' where is_annual;

CREATE OR REPLACE FUNCTION app.eligible_task_types(p_soldier uuid, p_on date DEFAULT CURRENT_DATE)
 RETURNS uuid[]
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  with s as (
    select so.*, r.sort_order as rank_order, r.id as elig_rank_id,
      app.duty_service(app.service_on(so.career_start_date, so.service_type, p_on), coalesce(r.balance_with_career, false)) as svc,
      coalesce(r.population_tags, '{}') as rank_tags
    from soldiers so
    left join ranks r on r.id = case when so.appointment_rank_id is not null
                                       and (so.appointment_rank_until is null or so.appointment_rank_until >= p_on)
                                      then so.appointment_rank_id else so.computed_rank_id end
    where so.id = p_soldier
  )
  select coalesce(array_agg(t.id order by t.name), '{}')
  from s cross join task_types t
  left join ranks rmin on rmin.id = t.rank_min_id
  left join ranks rmax on rmax.id = t.rank_max_id
  where t.is_active
    and (t.service_restriction = 'any' or s.svc::text = t.service_restriction)
    and (t.qualifying_duty or cardinality(t.eligible_populations) = 0
         or t.eligible_populations && (array[s.svc::text] || s.rank_tags))
    and (rmin.sort_order is null or coalesce(s.rank_order, 0) >= rmin.sort_order)
    and (rmax.sort_order is null or coalesce(s.rank_order, 0) <= rmax.sort_order)
    and (t.allowed_rank_ids is null or exists (select 1 from ranks r where r.id = any(t.allowed_rank_ids)
                                               and r.id = s.elig_rank_id))
    and (t.gender is null or s.gender is not distinct from t.gender)
    and not (s.is_shachar and s.svc = 'mandatory' and not t.shachar_compatible)
    and not (t.shachar_only and not (s.is_shachar and s.svc = 'mandatory'))
    and not (coalesce(s.second_role_signed_at <= p_on, false) and not t.second_role_allowed)
    and not (t.tash_rule = 'closed' and (s.home_nightly or s.tash_level is not null))
$function$;

CREATE OR REPLACE FUNCTION app.task_eligibility(p_soldier uuid, p_from date, p_to date)
 RETURNS TABLE(task_type_id uuid, name text, ok boolean, reason text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  with s as (
    select so.*, r.sort_order as rank_order, r.id as elig_rank_id,
      app.duty_service(app.service_on(so.career_start_date, so.service_type, p_from), coalesce(r.balance_with_career, false)) as svc,
      coalesce(r.population_tags, '{}') as rank_tags
    from soldiers so
    left join ranks r on r.id = case when so.appointment_rank_id is not null
                                       and (so.appointment_rank_until is null or so.appointment_rank_until >= p_from)
                                      then so.appointment_rank_id else so.computed_rank_id end
    where so.id = p_soldier
  ),
  x as (
    select t.id, t.name,
      case
        when not (t.service_restriction = 'any' or s.svc::text = t.service_restriction)
          then case t.service_restriction when 'mandatory' then 'רק לחובה' when 'career' then 'רק לקבע' else 'סוג שירות' end
        when t.gender is not null and s.gender is distinct from t.gender
          then case t.gender when 'male' then 'רק לגברים' else 'רק לנשים' end
        when (rmin.sort_order is not null and coalesce(s.rank_order, 0) < rmin.sort_order)
          or (rmax.sort_order is not null and coalesce(s.rank_order, 0) > rmax.sort_order)
          or (t.allowed_rank_ids is not null and not exists (select 1 from ranks r where r.id = any(t.allowed_rank_ids)
                                                             and r.id = s.elig_rank_id))
          then 'דרגה'
        when not t.qualifying_duty and cardinality(t.eligible_populations) > 0
             and not (t.eligible_populations && (array[s.svc::text] || s.rank_tags))
          then 'לא באוכלוסייה של המשימה'
        when s.is_shachar and s.svc = 'mandatory' and not t.shachar_compatible then 'שח״ר'
        when t.shachar_only and not (s.is_shachar and s.svc = 'mandatory') then 'רק לשח״ר'
        when s.second_role_signed_at <= p_from and not t.second_role_allowed then 'תפקיד שני'
        when t.tash_rule = 'closed' and (s.home_nightly or s.tash_level is not null) then 'לא לבעלי ת״ש'
        else (select coalesce(et.name, 'פטור') || ' עד ' || to_char(e.end_date, 'DD/MM')
              from exemptions e join exemption_types et on et.id = e.exemption_type_id
              where e.soldier_id = s.id and e.status = 'approved' and e.kind = 'partial'
                and e.start_date <= p_to and e.end_date >= p_from
                and t.id = any(coalesce(app.exemption_scope(e.exemption_type_id, e.excluded_task_type_ids), '{}'))
              order by e.end_date desc limit 1)
      end as reason
    from s cross join task_types t
    left join ranks rmin on rmin.id = t.rank_min_id
    left join ranks rmax on rmax.id = t.rank_max_id
    where t.is_active and t.category_id is not null
  )
  select x.id, x.name, x.reason is null, x.reason from x order by x.reason is not null, x.name
$function$;
