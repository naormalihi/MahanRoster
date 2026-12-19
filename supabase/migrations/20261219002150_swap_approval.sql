-- =============================================================================
-- 3.11.0 – a swap the two employees agreed on waits for אחראי השיבוצים (or מ"מ) to approve it.
--
--   pending_peer ──(the other employee agrees)──▶ pending_approval ──(staff approves)──▶ approved
--                                                       │──(staff turns it down, with a reason)──▶ rejected
--                                                       │──(either employee cancels)──▶ cancelled
--                                                       └──(not decided 24 hours before the duty)──▶ cancelled "לא אושרה בזמן"
-- On approval the swap is checked again (eligibility, rest, overlaps…); if it no longer fits it is
-- cancelled with the reason. The setting swap_requires_approval (on by default) turns it off: then the
-- swap goes through when the other employee agrees, as before. A staff member who is one of the two
-- does not decide his own swap.
-- =============================================================================
insert into settings (key, value) values ('swap_requires_approval', 'true') on conflict (key) do nothing;

create index if not exists swap_requests_waiting on swap_requests (status) where status = 'pending_approval';

-- why the swap can no longer be done (null = it can); locks the assignments
create or replace function app.swap_invalid(r swap_requests) returns text
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  a assignments;
  b assignments;
  why text;
begin
  select * into a from assignments where id = r.assignment_id for update;
  why := case when a.soldier_id <> r.requested_by then 'המשימה כבר לא של המבקש' else app.swappable(a) end;
  if why is null and r.counter_assignment_id is not null then
    select * into b from assignments where id = r.counter_assignment_id for update;
    why := case when b.soldier_id <> r.target_soldier_id then 'המשימה של העובד השני השתנתה' else app.swappable(b) end;
  end if;
  if why is null and (
       cardinality(app.swap_blockers(a.slot_id, r.target_soldier_id, b.slot_id)) > 0
       or (b.id is not null and cardinality(app.swap_blockers(b.slot_id, r.requested_by, a.slot_id)) > 0)) then
    why := 'ההחלפה כבר לא אפשרית (זכאות, מנוחה או חפיפה)';
  end if;
  return why;
end $$;

-- staff (אחראי השיבוצים, מ"מ) – a notice to each, but not to the two employees of the swap
create or replace function app.notify_swap_staff(r swap_requests, p_type text, p_title text, p_body text, p_ack boolean)
returns void
language sql security definer set search_path = public, pg_temp as $$
  insert into notifications (recipient_user_id, type, payload, requires_ack)
  select distinct u.id, p_type,
         jsonb_build_object('title', p_title, 'body', p_body, 'url', '/dashboard?swaps=1', 'swap_id', r.id), p_ack
  from app_users u join user_roles ur on ur.user_id = u.id
  where ur.role in ('coordinator', 'deputy') and not u.is_locked
    and (ur.valid_from is null or ur.valid_from <= now()) and (ur.valid_to is null or ur.valid_to > now())
    and u.soldier_id is distinct from r.requested_by and u.soldier_id is distinct from r.target_soldier_id
$$;

-- the approval notices of a swap are done with (approved, turned down, cancelled, expired)
create or replace function app.close_swap_notices(p_swap uuid) returns void
language sql security definer set search_path = public, pg_temp as $$
  update notifications set read_at = coalesce(read_at, now()), acked_at = coalesce(acked_at, now())
   where type in ('swap_request', 'swap_approval') and payload ->> 'swap_id' = p_swap::text
$$;

-- what the swap is, in one line: "דנה ⇄ יוסי: שמירה, א׳ 21.12 ⇄ מטבח, ב׳ 22.12"
create or replace function app.swap_text(r swap_requests) returns text
language sql stable security definer set search_path = public, pg_temp as $$
  select case when r.counter_assignment_id is null
              then tg.full_name || ' לוקח מ' || rq.full_name || ' את ' || app.duty_text(a.slot_id)
              else rq.full_name || ' ⇄ ' || tg.full_name || ': ' || app.duty_text(a.slot_id) || ' ⇄ ' || app.duty_text(b.slot_id) end
  from soldiers rq, soldiers tg, assignments a
  left join assignments b on b.id = r.counter_assignment_id
  where rq.id = r.requested_by and tg.id = r.target_soldier_id and a.id = r.assignment_id
$$;

-- the duties move; both employees hear it went through
create or replace function app.swap_execute(r swap_requests) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  req_name text;
  tgt_name text;
  what text;
  b assignments;
begin
  select full_name into req_name from soldiers where id = r.requested_by;
  select full_name into tgt_name from soldiers where id = r.target_soldier_id;
  select app.duty_text(slot_id) into what from assignments where id = r.assignment_id;
  perform app.swap_move(r.assignment_id, r.target_soldier_id, 'החלפה: לקח את המשימה מ' || req_name);
  if r.counter_assignment_id is not null then
    select * into b from assignments where id = r.counter_assignment_id;
    perform app.swap_move(b.id, r.requested_by, 'החלפה: לקח את המשימה מ' || tgt_name);
  end if;
  update swap_requests set status = 'approved', decided_by = auth.uid(), decided_at = now() where id = r.id;
  perform app.close_swap_notices(r.id);
end $$;

create or replace function public.answer_swap(p_request uuid, p_accept boolean)
returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  me uuid := app.my_soldier();
  r swap_requests;
  why text;
  req_name text;
  tgt_name text;
  what text;
  other text;
begin
  perform app.no_view_as(); -- viewing as an employee: no actions
  select * into r from swap_requests where id = p_request for update;
  if not found or me is null or r.target_soldier_id is distinct from me then raise exception 'הבקשה לא נמצאה'; end if;
  if r.status <> 'pending_peer' then raise exception 'הבקשה כבר טופלה'; end if;
  select full_name into req_name from soldiers where id = r.requested_by;
  select full_name into tgt_name from soldiers where id = r.target_soldier_id;
  select app.duty_text(slot_id) into what from assignments where id = r.assignment_id;
  select app.duty_text(slot_id) into other from assignments where id = r.counter_assignment_id;
  if not p_accept then
    update swap_requests set status = 'rejected', decided_by = auth.uid(), decided_at = now() where id = r.id;
    perform app.close_swap_notices(r.id);
    perform app.notify_soldier(r.requested_by, 'swap_declined', tgt_name || ' לא יכול להחליף', what, '/', jsonb_build_object('swap_id', r.id));
    return jsonb_build_object('status', 'rejected');
  end if;

  -- still valid? (the board may have changed since the request)
  why := app.swap_invalid(r);
  if why is not null then
    update swap_requests set status = 'cancelled', decision_reason = why, decided_by = auth.uid(), decided_at = now() where id = r.id;
    perform app.close_swap_notices(r.id);
    perform app.notify_soldier(r.requested_by, 'swap_declined', 'ההחלפה עם ' || tgt_name || ' בוטלה', why, '/', jsonb_build_object('swap_id', r.id));
    return jsonb_build_object('status', 'cancelled', 'reason', why);
  end if;

  if coalesce((app.setting('swap_requires_approval') #>> '{}')::boolean, true) then
    -- 3.11.0: agreed – now אחראי השיבוצים decides
    update swap_requests set status = 'pending_approval', received_at = now() where id = r.id;
    update notifications set read_at = coalesce(read_at, now()), acked_at = coalesce(acked_at, now())
     where type = 'swap_request' and payload ->> 'swap_id' = r.id::text;
    perform app.notify_soldier(r.requested_by, 'swap_agreed', tgt_name || ' הסכים להחלפה',
      'ממתינה לאישור אחראי השיבוצים – ' || what, '/', jsonb_build_object('swap_id', r.id));
    perform app.notify_swap_staff(r, 'swap_approval', 'החלפה לאישור: ' || req_name || ' ⇄ ' || tgt_name,
      app.swap_text(r), true);
    return jsonb_build_object('status', 'pending_approval');
  end if;

  perform app.swap_execute(r);
  perform app.notify_soldier(r.requested_by, 'swap_done', tgt_name || ' אישר את ההחלפה',
    case when other is null then 'המשימה עברה אליו: ' || what else 'אתה ב' || other || ' במקום ' || what end,
    '/', jsonb_build_object('swap_id', r.id), true);
  -- staff hears about it (no approval needed)
  perform app.notify_swap_staff(r, 'swap_done', 'החלפה בוצעה: ' || req_name || ' ⇄ ' || tgt_name, app.swap_text(r), false);
  return jsonb_build_object('status', 'approved');
end $$;

-- 3.11.0: אחראי השיבוצים or מ"מ approves an agreed swap, or turns it down with a reason
create or replace function public.decide_swap(p_request uuid, p_approve boolean, p_reason text default null)
returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  r swap_requests;
  why text;
  reason text := nullif(btrim(coalesce(p_reason, '')), '');
  what text;
begin
  perform app.require_staff();
  perform app.no_view_as();
  select * into r from swap_requests where id = p_request for update;
  if not found or not app.sees_soldier(r.requested_by) then raise exception 'הבקשה לא נמצאה'; end if;
  if r.status <> 'pending_approval' then raise exception 'הבקשה כבר טופלה'; end if;
  if app.my_own_soldier() in (r.requested_by, r.target_soldier_id) then
    raise exception 'זו החלפה שלך – אחראי השיבוצים או מ"מ אחר מאשר אותה';
  end if;
  what := app.swap_text(r);

  if not p_approve then
    if reason is null then raise exception 'כתוב סיבה לדחייה'; end if;
    update swap_requests set status = 'rejected', decision_reason = reason, decided_by = auth.uid(), decided_at = now() where id = r.id;
    perform app.close_swap_notices(r.id);
    perform app.notify_soldier(s, 'swap_declined', 'אחראי השיבוצים לא אישר את ההחלפה', reason, '/', jsonb_build_object('swap_id', r.id))
      from unnest(array[r.requested_by, r.target_soldier_id]) s;
    return jsonb_build_object('status', 'rejected');
  end if;

  why := app.swap_invalid(r);
  if why is not null then
    update swap_requests set status = 'cancelled', decision_reason = why, decided_by = auth.uid(), decided_at = now() where id = r.id;
    perform app.close_swap_notices(r.id);
    perform app.notify_soldier(s, 'swap_declined', 'ההחלפה בוטלה', why, '/', jsonb_build_object('swap_id', r.id))
      from unnest(array[r.requested_by, r.target_soldier_id]) s;
    return jsonb_build_object('status', 'cancelled', 'reason', why);
  end if;

  perform app.swap_execute(r);
  perform app.notify_soldier(s, 'swap_done', 'ההחלפה אושרה', what, '/', jsonb_build_object('swap_id', r.id), true)
    from unnest(array[r.requested_by, r.target_soldier_id]) s;
  return jsonb_build_object('status', 'approved');
end $$;

-- the one who asked cancels while the other has not answered; either of them while it waits for approval
create or replace function public.cancel_swap(p_request uuid) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  me uuid := app.my_soldier();
  r swap_requests;
  my_name text;
begin
  perform app.no_view_as(); -- viewing as an employee: no actions
  select * into r from swap_requests where id = p_request for update;
  if not found or me is null or me not in (r.requested_by, r.target_soldier_id) then raise exception 'הבקשה לא נמצאה'; end if;
  if not (r.status = 'pending_approval' or (r.status = 'pending_peer' and r.requested_by = me)) then
    raise exception 'הבקשה כבר טופלה';
  end if;
  select full_name into my_name from soldiers where id = me;
  update swap_requests set status = 'cancelled', decided_by = auth.uid(), decided_at = now(),
         decision_reason = case when me = r.requested_by then 'בוטלה על ידי המבקש' else 'בוטלה על ידי ' || my_name end
   where id = r.id;
  perform app.close_swap_notices(r.id);
  if r.status = 'pending_approval' then
    perform app.notify_soldier(case when me = r.requested_by then r.target_soldier_id else r.requested_by end,
      'swap_declined', my_name || ' ביטל את ההחלפה', app.swap_text(r), '/', jsonb_build_object('swap_id', r.id));
  end if;
end $$;

-- not decided 24 hours (swap_cutoff_hours) before the first of its duties: closed, nothing moves
create or replace function app.expire_swap_approvals() returns int
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  r swap_requests;
  n int := 0;
begin
  for r in
    select q.* from swap_requests q
      join assignments a on a.id = q.assignment_id join slots sa on sa.id = a.slot_id
      left join assignments b on b.id = q.counter_assignment_id left join slots sb on sb.id = b.slot_id
     where q.status = 'pending_approval'
       and least(sa.starts_at, coalesce(sb.starts_at, sa.starts_at))
           < now() + make_interval(hours => coalesce((app.setting('swap_cutoff_hours') #>> '{}')::int, 24))
     for update of q
  loop
    update swap_requests set status = 'cancelled', decision_reason = 'לא אושרה בזמן', decided_at = now() where id = r.id;
    perform app.close_swap_notices(r.id);
    perform app.notify_soldier(s, 'swap_declined', 'ההחלפה לא אושרה בזמן', app.swap_text(r) || ' – המשימות נשארות כמו שהיו', '/',
                               jsonb_build_object('swap_id', r.id))
      from unnest(array[r.requested_by, r.target_soldier_id]) s;
    n := n + 1;
  end loop;
  return n;
end $$;

-- the tick closes the ones not decided in time
do $mig$
declare def text;
begin
  def := pg_get_functiondef('app.notify_tick'::regproc);
  def := replace(def, '  perform app.rotate_audit_log(); -- the audit log keeps a year (3.8.2)',
                      '  perform app.rotate_audit_log(); -- the audit log keeps a year (3.8.2)' || chr(10)
                   || '  perform app.expire_swap_approvals(); -- a swap not approved in time (3.11.0)');
  if position('expire_swap_approvals' in def) = 0 then raise exception 'notify_tick: anchor not found'; end if;
  execute def;

  -- the dashboard counts the swaps waiting for approval
  def := pg_get_functiondef('public.unit_kpis'::regproc);
  def := replace(def, $a$    -- 3.9.0: employees' duties they tried to swap$a$,
                 $b$    -- 3.11.0: agreed by both, waiting for אחראי השיבוצים
    'swaps_waiting', (select count(*) from swap_requests r join assignments a on a.id = r.assignment_id join slots sl on sl.id = a.slot_id
                       where sl.cycle_id = c.id and r.status = 'pending_approval'
                         and (not p_mine or app.in_gafs(r.requested_by, fg_) or coalesce(app.in_gafs(r.target_soldier_id, fg_), false))),
    -- 3.9.0: employees' duties they tried to swap$b$);
  if position('swaps_waiting' in def) = 0 then raise exception 'unit_kpis: anchor not found'; end if;
  execute def;

  -- the swap window tells the employee whether אחראי השיבוצים approves after the other agrees
  def := pg_get_functiondef('public.swap_options'::regproc);
  def := replace(def, $a$return jsonb_build_object('handover', handover, 'mutual', mutual);$a$,
                 $b$return jsonb_build_object('handover', handover, 'mutual', mutual,
    'needs_approval', coalesce((app.setting('swap_requires_approval') #>> '{}')::boolean, true));$b$);
  if position('needs_approval' in def) = 0 then raise exception 'swap_options: anchor not found'; end if;
  execute def;
end
$mig$;

-- the bell knows which swap a notice is about (to approve it there)
drop function if exists public.my_notifications();
create function public.my_notifications() returns table (
  id uuid, type text, title text, body text, url text, requires_ack boolean, read_at timestamptz, acked_at timestamptz,
  created_at timestamptz, swap_id uuid)
language sql stable security definer set search_path = public, pg_temp as $$
  select n.id, n.type, n.payload->>'title', n.payload->>'body', coalesce(n.payload->>'url', '/'),
         n.requires_ack, n.read_at, n.acked_at, n.created_at, (n.payload->>'swap_id')::uuid
  from notifications n
  where n.recipient_user_id = auth.uid()
  order by n.created_at desc
  limit 60
$$;

revoke execute on function app.swap_invalid(swap_requests), app.notify_swap_staff(swap_requests, text, text, text, boolean),
  app.close_swap_notices(uuid), app.swap_text(swap_requests), app.swap_execute(swap_requests), app.expire_swap_approvals()
  from anon, public, authenticated;
revoke execute on function public.decide_swap(uuid, boolean, text), public.my_notifications() from anon, public;
grant execute on function public.decide_swap(uuid, boolean, text), public.my_notifications() to authenticated, service_role;

update app.spec_document set version = '3.11.0', updated_at = now() where id = 1;
