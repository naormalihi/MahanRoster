-- 3.4.1: app.slot_candidates_for – the eligibility list behind manual edit, "שיבוצים שכבר לא חוקיים"
-- and "שלא לפי התור" – read two settings once per duty of each candidate's whole history (about 40,000
-- lookups for one slot of a unit with a year of duties, and the time zone for every row and date),
-- and looked at all of that history for
-- clashes, and summed each candidate's cycle twice. Now the settings are read once, only duties near
-- the slot are looked at (a clash is within the rest / minimum gap, never further than the longest of
-- them), the cycle is summed once for all, and the הת"ש week count runs only for one with a level.
-- Same results, a few times faster.
do $mig$
declare
  d text;
  n int;
begin
  d := pg_get_functiondef('app.slot_candidates_for(uuid,uuid)'::regprocedure);

  d := replace(d, E'  night_hit boolean;\nbegin',
               E'  night_hit boolean;\n  gap_days int;\n  grace_d  int;\n  win      interval;\n  tz_      text;\nbegin');
  -- the time zone too: app.tz() read the settings table for every row and date
  d := replace(d, 'app.tz()', 'tz_');
  d := replace(d, E'\nbegin\n', E'\nbegin\n  tz_ := app.tz();\n');
  d := replace(d, E'night_hit := app.slot_window_minutes(app.setting(''night_window'') #>> ''{}'', s) > 0;',
               E'night_hit := app.slot_window_minutes(app.setting(''night_window'') #>> ''{}'', s) > 0;\n'
               '  -- read once (3.4.1); a clash lies within the longest rest / minimum gap of the slot\n'
               '  gap_days := coalesce((app.setting(''min_gap_days'') #>> ''{}'')::int, 0);\n'
               '  grace_d  := coalesce((app.setting(''grace_days'') #>> ''{}'')::int, 0);\n'
               '  win := greatest(make_interval(days => gap_days), make_interval(hours => coalesce((select max(min_rest_hours) from task_types), 0))) + interval ''2 days'';');
  n := (length(d) - length(replace(d, 'coalesce((app.setting(''min_gap_days'') #>> ''{}'')::int, 0)', ''))) / length('coalesce((app.setting(''min_gap_days'') #>> ''{}'')::int, 0)');
  if n <> 3 then raise exception 'slot_candidates_for: expected 3 min_gap_days lookups, found %', n; end if;
  -- keep the one in the assignment above; the two per-row lookups become the variable
  d := replace(d, 'make_interval(days => coalesce((app.setting(''min_gap_days'') #>> ''{}'')::int, 0))', 'make_interval(days => gap_days)');
  d := replace(d, 'sn.unit_join_date + coalesce((app.setting(''grace_days'') #>> ''{}'')::int, 0)', 'sn.unit_join_date + grace_d');
  d := replace(d, E'    where a.status not in (''dropped'', ''cancelled_approved'', ''swapped_out'') and x.cancelled_at is null\n  )',
               E'    where a.status not in (''dropped'', ''cancelled_approved'', ''swapped_out'') and x.cancelled_at is null\n'
               '      and x.starts_at < s.ends_at + win and x.ends_at > s.starts_at - win\n  )');
  -- the duties near the slot once, not per candidate
  d := replace(d, E'  mine as (   -- the soldier''s other live duties in any cycle, with rest',
                  E'  mine as materialized (   -- the live duties near the slot (any cycle), with rest');
  -- each one's cycle points and duties: one pass over the cycle, not two per candidate
  d := replace(d, E'  mine as materialized (',
                  E'  tot as materialized (\n'
                  '    select a.soldier_id,\n'
                  '           sum(a.normalized_points) filter (where app.performs(a.role, a.status)) as pts,\n'
                  '           count(*)::int as n\n'
                  '    from assignments a join slots x on x.id = a.slot_id\n'
                  '    where x.cycle_id = c.id and a.status not in (''dropped'', ''cancelled_approved'', ''swapped_out'')\n'
                  '    group by a.soldier_id\n'
                  '  ),\n'
                  '  mine as materialized (');
  d := replace(d, E'    sn.baseline_score + coalesce((\n'
                  '      select sum(a.normalized_points) from assignments a join slots x on x.id = a.slot_id\n'
                  '      where a.soldier_id = sn.soldier_id and x.cycle_id = c.id and app.performs(a.role, a.status)\n'
                  '        and a.status not in (''dropped'', ''cancelled_approved'', ''swapped_out'')), 0),\n'
                  '    (select count(*)::int from assignments a join slots x on x.id = a.slot_id\n'
                  '     where a.soldier_id = sn.soldier_id and x.cycle_id = c.id\n'
                  '       and a.status not in (''dropped'', ''cancelled_approved'', ''swapped_out'')),',
                  E'    sn.baseline_score + coalesce((select tot.pts from tot where tot.soldier_id = sn.soldier_id), 0),\n'
                  '    coalesce((select tot.n from tot where tot.soldier_id = sn.soldier_id), 0),');
  -- הת"ש nights only for one with a level: the week count is not run for everyone
  d := replace(d, E'      case when not sn.home_nightly and sn.tash_level between 1 and 6 and exists (',
                  E'      case when not sn.home_nightly and sn.tash_level between 1 and 6 then case when exists (');
  d := replace(d, E'and w.nights > 7 - sn.tash_level) then ''tash_nights'' end,',
                  E'and w.nights > 7 - sn.tash_level) then ''tash_nights'' end end,');
  if position('from tot where tot.soldier_id' in d) = 0 or position('then case when exists (' in d) = 0
     or position('''tash_nights'' end end,' in d) = 0 or position('mine as materialized' in d) = 0 then
    raise exception 'slot_candidates_for: a replacement did not apply (2)';
  end if;
  if position('x.starts_at < s.ends_at + win' in d) = 0
     or position('sn.unit_join_date + grace_d' in d) = 0
     or position('app.setting(''min_gap_days'')' in replace(d, 'gap_days := coalesce((app.setting(''min_gap_days'')', '')) > 0 then
    raise exception 'slot_candidates_for: a replacement did not apply';
  end if;
  execute d;
end $mig$;

-- "שיבוצים שכבר לא חוקיים": one eligibility list per slot (now cheap), not one per duty in it
create or replace function public.draft_invalid(p_cycle uuid, p_slots uuid[] default null)
returns table (assignment_id uuid, slot_id uuid, soldier_id uuid, role text, source text, reasons text[])
language plpgsql stable security definer set search_path = public, pg_temp as $$
#variable_conflict use_column
begin
  perform app.require_staff();
  return query
  select x.id, x.slot_id, x.soldier_id, x.role::text, x.source::text, c.reasons
  from slots s
  cross join lateral app.slot_candidates_for(s.id, null) c
  join assignments x on x.slot_id = s.id and x.soldier_id = c.soldier_id
  where s.cycle_id = p_cycle and s.cancelled_at is null
    and (p_slots is null or s.id = any(p_slots))
    and exists (select 1 from assignments y where y.slot_id = s.id
                and y.status not in ('dropped', 'cancelled_approved', 'swapped_out'))
    and x.status not in ('dropped', 'cancelled_approved', 'swapped_out')
    and cardinality(c.reasons) > 0
  order by s.starts_at;
end $$;
