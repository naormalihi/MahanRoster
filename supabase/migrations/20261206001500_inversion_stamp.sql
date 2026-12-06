-- 3.4.7: a kept "שלא לפי התור" result holds only for the check that made it. The draft's stamp now
-- also takes the availability credits (3.4.6 compares with them) and the check's version – a new
-- check makes every kept result stale, and the screen checks again. The results kept so far were
-- made by the old check: dropped.
create or replace function app.draft_stamp(p_cycle uuid) returns text
language sql stable security definer set search_path = public, pg_temp as $$
  select md5(
    'check 3.4.7|' ||
    coalesce((select string_agg(a.id::text || a.soldier_id::text || a.role::text || a.status::text || coalesce(a.normalized_points, 0)::text, ',' order by a.id)
              from assignments a join slots s on s.id = a.slot_id
              where s.cycle_id = p_cycle and s.cancelled_at is null), '')
    || '|' ||
    coalesce((select string_agg(sn.soldier_id::text || sn.baseline_score::text || coalesce(sn.fairness_group, sn.balance_population), ',' order by sn.soldier_id)
              from cycle_soldier_snapshot sn where sn.cycle_id = p_cycle), '')
    || '|' ||
    coalesce((select string_agg(cc.soldier_id::text || cc.points::text || coalesce(cc.duty_target, -1)::text, ',' order by cc.soldier_id)
              from cycle_credits cc where cc.cycle_id = p_cycle), ''))
$$;

delete from public.draft_inversion_cache;
