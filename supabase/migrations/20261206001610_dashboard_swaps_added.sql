-- 3.5.3 – dashboard: swap requests of the cycle, and duties added after publishing.
--
-- * slots.created_at: when a duty was created (older slots have none – they are not counted).
-- * unit_kpis: swaps_open / swaps_closed, and added / added_surprise / added_special.
-- * published_board.added_after_publish: the board link of the tile shows only those duties.

alter table slots add column if not exists created_at timestamptz;
alter table slots alter column created_at set default now();

create or replace view published_board with (security_barrier = true) as
SELECT s.id AS slot_id,
    c.id AS cycle_id,
    s.starts_at,
    s.ends_at,
    COALESCE(s.special_name, tt.name) AS task_name,
    dc.name AS category_name,
    tt.color,
    COALESCE(array_agg(so.full_name ORDER BY so.full_name) FILTER (WHERE a.role = 'performer'::assignment_role OR a.status = 'reserve_activated'::assignment_status), '{}'::text[]) AS performers,
    COALESCE(array_agg(so.full_name ORDER BY so.full_name) FILTER (WHERE a.role = 'reserve'::assignment_role AND a.status <> 'reserve_activated'::assignment_status), '{}'::text[]) AS reserves,
    COALESCE(array_agg(DISTINCT g.name) FILTER (WHERE a.role = 'performer'::assignment_role OR a.status = 'reserve_activated'::assignment_status), '{}'::text[]) AS gafim,
    COALESCE(s.report_at,
        CASE
            WHEN (tt.briefing ->> 'kind'::text) = 'report'::text THEN app.briefing_time(tt.briefing, s.starts_at)
            ELSE NULL::timestamp with time zone
        END) AS report_at,
    COALESCE(s.report_place,
        CASE
            WHEN (tt.briefing ->> 'kind'::text) = 'report'::text THEN NULLIF(btrim(tt.briefing ->> 'place'::text), ''::text)
            ELSE NULL::text
        END) AS report_place,
    COALESCE(s.briefing_at,
        CASE
            WHEN (tt.briefing ->> 'kind'::text) = 'briefing'::text THEN app.briefing_time(tt.briefing, s.starts_at)
            ELSE NULL::timestamp with time zone
        END) AS briefing_at,
    COALESCE(s.briefing_place,
        CASE
            WHEN (tt.briefing ->> 'kind'::text) = ANY (ARRAY['briefing'::text, 'by_call'::text]) THEN NULLIF(btrim(tt.briefing ->> 'place'::text), ''::text)
            ELSE NULL::text
        END) AS briefing_place,
    GREATEST(s.updated_at, max(a.updated_at)) AS updated_at,
    GREATEST(s.updated_at, max(a.updated_at)) > c.published_at AS changed_after_publish,
    s.instructions,
    COALESCE(array_agg(COALESCE(g.name, ''::text) ORDER BY so.full_name) FILTER (WHERE a.role = 'performer'::assignment_role OR a.status = 'reserve_activated'::assignment_status), '{}'::text[]) AS performer_gafim,
    COALESCE(array_agg(COALESCE(g.name, ''::text) ORDER BY so.full_name) FILTER (WHERE a.role = 'reserve'::assignment_role AND a.status <> 'reserve_activated'::assignment_status), '{}'::text[]) AS reserve_gafim,
    COALESCE(array_agg(so.full_name ORDER BY so.full_name) FILTER (WHERE a.status = 'reserve_activated'::assignment_status), '{}'::text[]) AS activated,
    COALESCE(( SELECT array_agg(so2.full_name ORDER BY so2.full_name) AS array_agg
           FROM assignments ra
             JOIN assignments rp ON rp.id = ra.replaced_assignment_id
             JOIN soldiers so2 ON so2.id = rp.soldier_id
          WHERE ra.slot_id = s.id AND ra.status = 'reserve_activated'::assignment_status), '{}'::text[]) AS replaced,
    s.fixed_points AS special_points,
    ((tt.briefing ->> 'kind'::text) = 'by_call'::text AND s.briefing_at IS NULL) IS TRUE AS briefing_by_call,
    COALESCE(s.created_at > c.published_at, false) AS added_after_publish
   FROM slots s
     JOIN cycles c ON c.id = s.cycle_id AND (c.status = ANY (ARRAY['published'::cycle_status, 'closed'::cycle_status]))
     JOIN task_types tt ON tt.id = s.task_type_id
     LEFT JOIN duty_categories dc ON dc.id = tt.category_id
     LEFT JOIN assignments a ON a.slot_id = s.id AND (a.status <> ALL (ARRAY['draft'::assignment_status, 'dropped'::assignment_status, 'cancelled_approved'::assignment_status, 'swapped_out'::assignment_status]))
     LEFT JOIN soldiers so ON so.id = a.soldier_id
     LEFT JOIN org_units g ON g.id = a.gaf_id
  WHERE s.cancelled_at IS NULL AND app.can_view_board()
  GROUP BY s.id, c.id, tt.name, dc.name, tt.color, tt.briefing;

create or replace function public.unit_kpis(p_mine boolean DEFAULT false)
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
      'users_30d', count(*) filter (where u.last_login_at > now() - interval '30 days'))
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
                                     and a.status not in ('draft', 'dropped', 'cancelled_approved', 'swapped_out'))));
end $function$;
