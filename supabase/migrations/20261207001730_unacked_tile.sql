-- 3.5.10 – "לא אישרו קריאה" on the dashboard: the cycle's coming duties without "ראיתי".
--
-- * unit_kpis: unacked (performers), unacked_soldiers, unacked_72h, unacked_reserves.
-- * unacked_duties(p_hours, p_cycle): the whole cycle (up to 400 days ahead), for the tile's list.

drop function if exists public.unacked_duties(integer);

CREATE OR REPLACE FUNCTION public.unacked_duties(p_hours integer DEFAULT 72, p_cycle uuid DEFAULT NULL)
 RETURNS TABLE(assignment_id uuid, soldier_id uuid, full_name text, gaf_name text, has_account boolean, phone text, task_name text, role assignment_role, starts_at timestamp with time zone, ends_at timestamp with time zone, reminded boolean)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  select a.id, so.id, so.full_name, g.name,
         exists (select 1 from app_users u where u.soldier_id = so.id and u.deleted_at is null and not u.is_locked),
         so.phone, coalesce(sl.special_name, t.name), a.role, sl.starts_at, sl.ends_at, a.ack_reminded_at is not null
  from assignments a
  join slots sl on sl.id = a.slot_id and sl.cancelled_at is null
  join cycles c on c.id = sl.cycle_id and c.status = 'published'
  join task_types t on t.id = sl.task_type_id
  join soldiers so on so.id = a.soldier_id
  left join org_units g on g.id = so.gaf_id
  where app.can_read() and app.sees_soldier(so.id)
    and (p_cycle is null or sl.cycle_id = p_cycle)
    and a.acked_at is null and a.status in ('assigned', 'reserve_idle')
    and sl.starts_at > now() and sl.starts_at < now() + make_interval(hours => greatest(1, least(p_hours, 24 * 400)))
  order by sl.starts_at, so.full_name
$function$;

revoke execute on function public.unacked_duties(integer, uuid) from anon, public;
grant execute on function public.unacked_duties(integer, uuid) to authenticated, service_role;

CREATE OR REPLACE FUNCTION public.unit_kpis(p_mine boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  c cycles;
  today date := (now() at time zone app.tz())::date;
  out jsonb;
  n text;
begin
  if p_mine then
    if cardinality(app.frame_gafs()) = 0 then raise exception 'permission denied' using errcode = '42501'; end if;
  else
    perform app.require_unit_numbers();
  end if;
  select * into c from cycles where end_date >= today order by start_date limit 1;

  out := '{}'::jsonb;
  foreach n in array array['active', 'mandatory', 'career', 'range_expired', 'range_soon', 'in_training'] loop
    out := out || jsonb_build_object(n, (select count(*) from app.dashboard_set(n, p_mine)));
  end loop;
  out := out || jsonb_build_object(
    'new_in_cycle', case when c.id is null then null else (select count(*) from app.dashboard_set('new_in_cycle', p_mine)) end,
    'to_career', case when c.id is null then null else (select count(*) from app.dashboard_set('to_career', p_mine)) end);
  -- who actually uses the system: accounts, and who signed in lately
  out := out || (select jsonb_build_object(
      'users', count(*),
      'users_7d', count(*) filter (where u.last_login_at > now() - interval '7 days'),
      'users_30d', count(*) filter (where u.last_login_at > now() - interval '30 days'),
      -- 3.5.4: the app open on a screen in the last 5 minutes (data_version, every 15 s while visible)
      'users_online', count(*) filter (where exists (select 1 from user_presence pr where pr.user_id = u.id
                                                     and pr.seen_at > now() - interval '5 minutes')))
    from app_users u where not u.is_locked and u.deleted_at is null
      and (not p_mine or (u.soldier_id is not null and app.in_frame(u.soldier_id))));

  if c.id is null then return out; end if;
  return out || jsonb_build_object(
    'cycle', jsonb_build_object('id', c.id, 'name', c.name, 'start_date', c.start_date, 'end_date', c.end_date,
                                'published', c.status in ('published', 'closed'), 'status', c.status),
    -- exemptions of the tiles' cycle: what אילוצים › פטורים shows for that cycle, by status
    'exemptions_approved', (select count(*) from exemptions e
                             where e.status = 'approved' and e.start_date <= c.end_date and e.end_date >= c.start_date
                               and (not p_mine or app.in_frame(e.soldier_id))),
    'exemptions_pending', (select count(*) from exemptions e
                            where e.status = 'pending' and e.start_date <= c.end_date and e.end_date >= c.start_date
                              and (not p_mine or app.in_frame(e.soldier_id))),
    -- every one still waiting, not only the current cycle's (3.4.4): one for a later cycle, or for
    -- dates with no cycle yet, waits for a decision just the same
    'absences_pending', (select count(*) from absences a
                          where a.status = 'pending' and a.ends_at > now()
                            and (not p_mine or app.in_frame(a.soldier_id))),
    'exemptions_urgent', (select count(*) from exemptions e
                           where e.status = 'pending' and e.is_urgent and e.start_date <= c.end_date and e.end_date >= c.start_date
                             and (not p_mine or app.in_frame(e.soldier_id))),
    'exemptions_by_soldiers', (select count(*) from exemptions e
                                where e.status = 'pending' and e.source = 'soldier' and e.start_date <= c.end_date and e.end_date >= c.start_date
                                  and (not p_mine or app.in_frame(e.soldier_id))),
    -- call-ups: a reserve that was activated, and a special call-up duty
    'callups_reserve', (select count(*) from assignments a join slots sl on sl.id = a.slot_id
                         where sl.cycle_id = c.id and a.status = 'reserve_activated'
                           and (not p_mine or app.in_frame(a.soldier_id))),
    'callups_special', (select count(*) from assignments a join slots sl on sl.id = a.slot_id join task_types t on t.id = sl.task_type_id
                         where sl.cycle_id = c.id and t.is_special and a.role = 'performer'
                           and a.status not in ('draft', 'dropped', 'cancelled_approved', 'swapped_out')
                           and (not p_mine or app.in_frame(a.soldier_id))),
    'manual_changes', (select count(*) from assignments a join slots sl on sl.id = a.slot_id
                        where sl.cycle_id = c.id and a.source = 'manual'
                          and (not p_mine or app.in_frame(a.soldier_id))),
    'swaps', (select count(*) from swap_requests r join assignments a on a.id = r.assignment_id join slots sl on sl.id = a.slot_id
               where sl.cycle_id = c.id and r.status = 'approved'
                 and (not p_mine or app.in_frame(a.soldier_id))),
    -- 3.5.3: swap requests of the cycle still open (waiting for the other employee), and turned down or cancelled
    'swaps_open', (select count(*) from swap_requests r join assignments a on a.id = r.assignment_id join slots sl on sl.id = a.slot_id
                    where sl.cycle_id = c.id and r.status in ('open', 'pending_peer', 'pending_approval') and sl.starts_at > now()
                      and (not p_mine or app.in_frame(r.requested_by) or coalesce(app.in_frame(r.target_soldier_id), false))),
    'swaps_closed', (select count(*) from swap_requests r join assignments a on a.id = r.assignment_id join slots sl on sl.id = a.slot_id
                      where sl.cycle_id = c.id and r.status in ('rejected', 'cancelled')
                        and (not p_mine or app.in_frame(r.requested_by) or coalesce(app.in_frame(r.target_soldier_id), false))))
  || (select jsonb_build_object(
       -- 3.5.3: duties added after the cycle was published (slots.created_at; older slots have none)
       'added', count(*),
       'added_surprise', count(*) filter (where sl.is_surprise),
       'added_special', count(*) filter (where t.is_special))
     from slots sl join task_types t on t.id = sl.task_type_id
     where sl.cycle_id = c.id and sl.cancelled_at is null and sl.created_at > c.published_at
       and (not p_mine or exists (select 1 from assignments a where a.slot_id = sl.id and app.in_frame(a.soldier_id)
                                     and a.status not in ('draft', 'dropped', 'cancelled_approved', 'swapped_out'))))
  || (select jsonb_build_object(
       -- 3.5.10: coming duties of the cycle without "ראיתי" – performers; reserves apart
       'unacked', count(*) filter (where a.role = 'performer'),
       'unacked_soldiers', count(distinct a.soldier_id) filter (where a.role = 'performer'),
       'unacked_72h', count(*) filter (where a.role = 'performer' and sl.starts_at < now() + interval '72 hours'),
       'unacked_reserves', count(*) filter (where a.role = 'reserve'))
     from assignments a join slots sl on sl.id = a.slot_id and sl.cancelled_at is null
     where sl.cycle_id = c.id and c.status = 'published' and a.acked_at is null
       and a.status in ('assigned', 'reserve_idle') and sl.starts_at > now()
       and (not p_mine or app.in_frame(a.soldier_id)));
end $function$;
