-- 3.4.3: a qualifying duty (ממלכ"ת יום) goes first to those with priority for it – a parent, one with
-- a qualifying exemption, one of the populations listed on the type – and to another only when none of
-- them can. "שלא לפי התור" did not know it: a lower one without priority looked passed over. Now such a
-- row is explained. The engine's own closing of duties out of turn keeps the same rule (rolling.close_gaps).

-- As the engine's EligibilityIndex.priority: true for any duty that is not qualifying.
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
  from slots s
  join task_types t on t.id = s.task_type_id
  left join cycle_soldier_snapshot sn on sn.cycle_id = s.cycle_id and sn.soldier_id = p_soldier
  where s.id = p_slot
$$;
revoke all on function app.qualifying_priority(uuid, uuid) from public, anon;

create or replace function public.order_inversions(p_cycle uuid, p_slots uuid[] default null)
returns table (slot_id uuid, assignment_id uuid, task_name text, starts_at timestamptz, ends_at timestamptz,
               assigned_id uuid, assigned_total numeric, skipped_id uuid, skipped_total numeric, points numeric,
               explained text)
language plpgsql stable security definer set search_path = public, pg_temp as $$
#variable_conflict use_column
declare
  a record;
  o record;
  me numeric;
  pool text;
  first_o record;
  first_why text;
  mine_first boolean;   -- the one who has it has priority for a qualifying duty
  why text;
  wk date;
  over numeric := coalesce((app.setting('load_cap_over') #>> '{}')::numeric, 3);
  least_cap numeric := coalesce((app.setting('load_cap_min') #>> '{}')::numeric, 2);
  caps jsonb := '{}';      -- pool → the most duties one may get (3.2)
  duties jsonb := '{}';    -- soldier → duties as performer in the cycle
  wkends jsonb := '{}';    -- soldier → weekend units as performer in the cycle
  wk_mean jsonb := '{}';   -- pool → mean weekend units
  targets jsonb := '{}';   -- soldier → the engine's duty count target
begin
  perform app.require_staff();
  select coalesce(jsonb_object_agg(d.soldier_id, d.n), '{}'), coalesce(jsonb_object_agg(d.soldier_id, d.w), '{}')
    into duties, wkends from (
    select a.soldier_id, count(*) as n, sum(a.weekend_units) as w from assignments a join slots s on s.id = a.slot_id
    where s.cycle_id = p_cycle and s.cancelled_at is null and app.performs(a.role, a.status)
      and a.status not in ('dropped', 'cancelled_approved', 'swapped_out')
    group by a.soldier_id) d;
  select coalesce(jsonb_object_agg(cc.soldier_id, cc.duty_target), '{}') into targets
    from cycle_credits cc where cc.cycle_id = p_cycle and cc.duty_target is not null;
  select coalesce(jsonb_object_agg(x.pool, x.mean), '{}') into wk_mean from (
    select coalesce(sn.fairness_group, sn.balance_population) as pool,
           avg(coalesce((wkends ->> sn.soldier_id::text)::numeric, 0)) as mean
    from cycle_soldier_snapshot sn where sn.cycle_id = p_cycle group by 1) x;
  if over > 0 then
    select coalesce(jsonb_object_agg(x.pool, greatest(x.mean + over, least_cap)), '{}') into caps from (
      select coalesce(sn.fairness_group, sn.balance_population) as pool,
             avg(coalesce((duties ->> sn.soldier_id::text)::numeric, 0)) as mean
      from cycle_soldier_snapshot sn
      left join cycle_credits cc on cc.cycle_id = p_cycle and cc.soldier_id = sn.soldier_id
      where sn.cycle_id = p_cycle
        and (cc.duty_target is null or cc.duty_target > 0 or (duties ? sn.soldier_id::text))
      group by 1 having count(*) >= 2) x;
  end if;

  for a in
    select x.id as assignment_id, x.soldier_id, x.normalized_points, x.weekend_units, s.id as slot_id, s.starts_at, s.ends_at,
           coalesce(s.special_name, t.name) as task_name
    from assignments x
    join slots s on s.id = x.slot_id and s.cycle_id = p_cycle and s.cancelled_at is null
    join task_types t on t.id = s.task_type_id
    where app.performs(x.role, x.status) and x.status not in ('dropped', 'cancelled_approved', 'swapped_out')
      and s.ends_at > now() and x.normalized_points > 0
      and (p_slots is null or s.id = any(p_slots))
    order by s.starts_at
  loop
    select coalesce(sn.fairness_group, sn.balance_population) into pool
      from cycle_soldier_snapshot sn where sn.cycle_id = p_cycle and sn.soldier_id = a.soldier_id;
    continue when pool is null;
    wk := app.week_of((a.starts_at at time zone app.tz())::date);
    mine_first := app.qualifying_priority(a.soldier_id, a.slot_id);
    me := null;
    first_o := null;
    first_why := null;
    why := null;
    -- the free ones lower by more than the duty is worth, lowest first: the first that nothing
    -- stops is a duty out of turn; when each is stopped, the lowest one tells why (explained)
    for o in
      with c as (select * from app.slot_candidates_for(a.slot_id, null))
      select (select c2.cycle_points from c c2 where c2.soldier_id = a.soldier_id) as mine,
             c.soldier_id as other, c.cycle_points as other_total, sn2.full_name
        from c
        join cycle_soldier_snapshot sn on sn.cycle_id = p_cycle and sn.soldier_id = c.soldier_id
        join soldiers sn2 on sn2.id = c.soldier_id
       where c.soldier_id <> a.soldier_id
         and coalesce(sn.fairness_group, sn.balance_population) = pool
         and cardinality(c.reasons) = 0 and c.conflicts = '[]'::jsonb and c.in_slot is null
         and (caps -> pool is null
              or coalesce((duties ->> c.soldier_id::text)::numeric, 0) + 1 <= (caps ->> pool)::numeric + 1e-9)
       order by c.cycle_points, c.soldier_id
    loop
      me := o.mine;
      exit when me - o.other_total <= a.normalized_points;
      why := case
        -- 3.4.2: a gap under 1.5 duties – a swap would only turn them around, not bring them closer
        when me - o.other_total < 1.5 * a.normalized_points - 1e-9
          then 'החלפה כמעט לא מקרבת – הפער קטן מפעם וחצי ערך המשימה'
        -- 3.4.3: a qualifying duty (ממלכ"ת יום) stays with one who has priority for it
        when mine_first and not app.qualifying_priority(o.other, a.slot_id)
          then o.full_name || ' לא באוכלוסייה בעדיפות למשימה הזו'
        -- his duty count would go past the engine's target (more than one over)
        when targets ? o.other::text
             and coalesce((duties ->> o.other::text)::numeric, 0) + 1 - (targets ->> o.other::text)::numeric > 1
          then o.full_name || ' כבר ביעד המשימות שלו'
        -- the one who has it would drop more than one under his target
        when targets ? a.soldier_id::text
             and coalesce((duties ->> a.soldier_id::text)::numeric, 0) - 1 - (targets ->> a.soldier_id::text)::numeric < -1
          then 'בלעדיה המשובץ יורד מתחת ליעד המשימות'
        -- a weekend duty: a weekend right before or after his, or a heavy share of weekends
        when a.weekend_units > 0 and exists (
               select 1 from assignments y join slots z on z.id = y.slot_id
               where y.soldier_id = o.other and z.cycle_id = p_cycle and z.cancelled_at is null and y.weekend_units > 0
                 and app.performs(y.role, y.status) and y.status not in ('dropped', 'cancelled_approved', 'swapped_out')
                 and abs(app.week_of((z.starts_at at time zone app.tz())::date) - wk) = 7)
          then 'סוף שבוע רצוף ל' || o.full_name
        when a.weekend_units > 0
             and coalesce((wkends ->> o.other::text)::numeric, 0) + a.weekend_units >= 2
             and coalesce((wkends ->> o.other::text)::numeric, 0) + a.weekend_units - coalesce((wk_mean ->> pool)::numeric, 0) >= 1.5
          then 'יותר מדי סופי שבוע ל' || o.full_name
      end;
      if first_o is null then
        first_o := o;
        first_why := why;
      end if;
      exit when why is null;
    end loop;
    continue when first_o is null;
    slot_id := a.slot_id; assignment_id := a.assignment_id; task_name := a.task_name;
    starts_at := a.starts_at; ends_at := a.ends_at;
    assigned_id := a.soldier_id; assigned_total := round(first_o.mine, 2); points := round(a.normalized_points, 2);
    if why is null and me - o.other_total > a.normalized_points then
      -- a free one nothing stops: out of turn
      skipped_id := o.other; skipped_total := round(o.other_total, 2); explained := null;
    else
      skipped_id := first_o.other; skipped_total := round(first_o.other_total, 2); explained := first_why;
    end if;
    return next;
  end loop;
end $$;

revoke execute on function public.order_inversions(uuid, uuid[]) from public, anon;
grant execute on function public.order_inversions(uuid, uuid[]) to authenticated;

delete from public.draft_inversion_cache;
