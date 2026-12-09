-- 3.7.6 – two causes of "שיבוצים שכבר לא חוקיים" that were not the user's.
--
-- 1. An exemption type with no duties it excludes but with duties it qualifies for (a full exemption
--    that leaves ממלכ"ת יום open) was taken as "excludes everything" – ממלכ"ת יום too. Now: everything
--    but the duties it qualifies for. Everywhere the scope is read (the engine's input, the checks,
--    manual assignment, potential).
-- 2. The rank in the cycle's snapshot stayed as it was when the snapshot was taken. A rank that changes
--    on the card (an appointment, a promotion, a file loaded again) now reaches the snapshot of every
--    cycle not closed; the snapshots of such cycles are brought up to date once, here.
--    snapshot_ranks(cycle, soldiers) – the rank in the cycle and on the card, for the check's window.

create or replace function app.exemption_scope(p_type uuid, p_explicit uuid[]) returns uuid[]
language sql stable as $$
  select case
    when coalesce(cardinality(p_explicit), 0) > 0 then p_explicit
    when (select home_nightly from exemption_types where id = p_type)
      then (select array_agg(id order by id) from task_types where tash_rule <> 'home')
    when exists (select 1 from exemption_type_duties d where d.exemption_type_id = p_type and d.effect = 'excludes')
      then (select array_agg(d.task_type_id order by d.task_type_id) from exemption_type_duties d
            where d.exemption_type_id = p_type and d.effect = 'excludes')
    -- no duty it excludes, but some it qualifies for: everything but those (3.7.6)
    when exists (select 1 from exemption_type_duties d where d.exemption_type_id = p_type and d.effect = 'qualifies')
      then (select array_agg(t.id order by t.id) from task_types t
            where t.id not in (select d.task_type_id from exemption_type_duties d
                               where d.exemption_type_id = p_type and d.effect = 'qualifies'))
  end
$$;

-- the rank a cycle sees: the appointment while in force at the cycle's start, else the computed one
create or replace function app.cycle_rank(p_soldier uuid, p_on date) returns uuid
language sql stable as $$
  select case when s.appointment_rank_id is not null
               and (s.appointment_rank_until is null or s.appointment_rank_until >= p_on)
              then s.appointment_rank_id else s.computed_rank_id end
  from soldiers s where s.id = p_soldier
$$;

create or replace function app.refresh_snapshot_rank(p_soldier uuid) returns void
language sql security definer set search_path = public, pg_temp as $$
  update cycle_soldier_snapshot sn
  set rank_id = r.id,
      rank_order = r.sort_order,
      populations = array(select distinct x from unnest(array[sn.service_type::text] || coalesce(r.population_tags, '{}')) x order by x)
  from cycles c, lateral (select app.cycle_rank(p_soldier, c.start_date) as rid) k
  left join ranks r on r.id = k.rid
  where sn.cycle_id = c.id and sn.soldier_id = p_soldier
    and c.status <> 'closed' and c.end_date >= current_date
    and sn.rank_id is distinct from k.rid
$$;

create or replace function app.on_soldier_rank_changed() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  perform app.refresh_snapshot_rank(new.id);
  return new;
end $$;

drop trigger if exists soldiers_snapshot_rank on soldiers;
create trigger soldiers_snapshot_rank after update of appointment_rank_id, appointment_rank_until, computed_rank_id on soldiers
  for each row when (old.appointment_rank_id is distinct from new.appointment_rank_id
                     or old.appointment_rank_until is distinct from new.appointment_rank_until
                     or old.computed_rank_id is distinct from new.computed_rank_id)
  execute function app.on_soldier_rank_changed();

-- once: the snapshots of the cycles not closed, up to date
do $$
begin
  perform app.refresh_snapshot_rank(s.id) from soldiers s
  where exists (select 1 from cycle_soldier_snapshot sn join cycles c on c.id = sn.cycle_id
                where sn.soldier_id = s.id and c.status <> 'closed' and c.end_date >= current_date);
end $$;

create or replace function public.snapshot_ranks(p_cycle uuid, p_soldiers uuid[])
returns table (soldier_id uuid, cycle_rank text, card_rank text)
language plpgsql stable security definer set search_path = public, pg_temp as $$
#variable_conflict use_column
begin
  perform app.require_staff();
  return query
  select sn.soldier_id, rc.name, rk.name
  from cycle_soldier_snapshot sn
  left join ranks rc on rc.id = sn.rank_id
  left join ranks rk on rk.id = app.cycle_rank(sn.soldier_id, current_date)
  where sn.cycle_id = p_cycle and sn.soldier_id = any(p_soldiers);
end $$;

revoke execute on function public.snapshot_ranks(uuid, uuid[]) from anon, public;
grant execute on function public.snapshot_ranks(uuid, uuid[]) to authenticated;
