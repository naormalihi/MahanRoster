-- =============================================================================
-- Cycle archive (2.78): a cycle that is published (or closed) and over can go to the archive –
-- out of the picker and the lists, read only. Nothing is deleted: fairness, credits, history and
-- reports keep counting it. It goes by itself a year after it ends; it can be taken back by hand
-- (and then it stays out of the automatic archive).
-- =============================================================================

alter table cycles add column if not exists archived_at timestamptz;
alter table cycles add column if not exists archive_auto_off boolean not null default false;

-- ---------------------------------------------------------------------------
-- read only: no change in an archived cycle, its slots, assignments and the rest
-- ---------------------------------------------------------------------------
create or replace function app.cycle_archived(p_cycle uuid) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select exists (select 1 from cycles where id = p_cycle and archived_at is not null)
$$;

create or replace function app.guard_archived_cycle() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  r jsonb := to_jsonb(coalesce(new, old));
  o jsonb := case when tg_op = 'UPDATE' then to_jsonb(old) end;
  ids uuid[];
begin
  if tg_table_name in ('assignments', 'draft_comments') and r ? 'slot_id' and r->>'slot_id' is not null then
    ids := array(select cycle_id from slots where id in ((r->>'slot_id')::uuid, (o->>'slot_id')::uuid));
  elsif tg_table_name in ('swap_requests', 'briefing_attendance') then
    ids := array(select s.cycle_id from assignments a join slots s on s.id = a.slot_id
                 where a.id in ((r->>'assignment_id')::uuid, (o->>'assignment_id')::uuid));
  end if;
  if r ? 'cycle_id' then
    ids := coalesce(ids, '{}') || array_remove(array[(r->>'cycle_id')::uuid, (o->>'cycle_id')::uuid], null);
  end if;
  if exists (select 1 from cycles c where c.id = any (ids) and c.archived_at is not null) then
    raise exception 'המחזור בארכיון – לקריאה בלבד. אפשר להחזיר אותו מהארכיון בניהול מחזורים'
      using errcode = 'P0001';
  end if;
  return coalesce(new, old);
end $$;

do $$
declare t text;
begin
  foreach t in array array['slots', 'assignments', 'swap_requests', 'briefing_attendance', 'draft_comments', 'date_blocks',
                           'gaf_constraint_submissions', 'potential_overrides', 'schedule_jobs', 'score_adjustments'] loop
    execute format('drop trigger if exists guard_archived on public.%I', t);
    execute format('create trigger guard_archived before insert or update or delete on public.%I
                      for each row execute function app.guard_archived_cycle()', t);
  end loop;
end $$;

-- the cycle itself: its dates, deadline and stage stay as they are while it is archived
create or replace function app.guard_archived_cycle_row() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if tg_op = 'DELETE' then
    if old.archived_at is not null then
      raise exception 'המחזור בארכיון – לקריאה בלבד. אפשר להחזיר אותו מהארכיון בניהול מחזורים' using errcode = 'P0001';
    end if;
    return old;
  end if;
  if old.archived_at is not null and new.archived_at is not null
     and (new.name, new.start_date, new.end_date, new.exemption_deadline, new.status, new.published_at)
         is distinct from (old.name, old.start_date, old.end_date, old.exemption_deadline, old.status, old.published_at) then
    raise exception 'המחזור בארכיון – לקריאה בלבד. אפשר להחזיר אותו מהארכיון בניהול מחזורים' using errcode = 'P0001';
  end if;
  return new;
end $$;
drop trigger if exists guard_archived on public.cycles;
create trigger guard_archived before update or delete on public.cycles
  for each row execute function app.guard_archived_cycle_row();

-- ---------------------------------------------------------------------------
-- to the archive and back (אחראי השיבוצים)
-- ---------------------------------------------------------------------------
create or replace function public.cycle_archive(p_cycle uuid, p_archived boolean) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare c cycles;
begin
  if not app.is_staff() then raise exception 'not allowed' using errcode = '42501'; end if;
  select * into c from cycles where id = p_cycle for update;
  if not found then raise exception 'המחזור לא נמצא'; end if;
  if p_archived then
    if c.archived_at is not null then return; end if;
    if c.status not in ('published', 'closed') or c.end_date >= (now() at time zone app.tz())::date then
      raise exception 'אפשר להעביר לארכיון רק מחזור שפורסם והסתיים';
    end if;
    update cycles set archived_at = now() where id = p_cycle;
  else
    if c.archived_at is null then return; end if;
    -- taken back by hand: the automatic archive leaves it alone from now on
    update cycles set archived_at = null, archive_auto_off = true where id = p_cycle;
  end if;
  insert into audit_log (actor_user_id, action, entity_type, entity_id)
  values (auth.uid(), case when p_archived then 'cycle_archive' else 'cycle_unarchive' end, 'cycle', p_cycle);
end $$;
revoke execute on function public.cycle_archive(uuid, boolean) from public, anon;
grant execute on function public.cycle_archive(uuid, boolean) to authenticated;

-- a year after the end, by itself (from notify_tick)
create or replace function app.auto_archive_cycles() returns integer
language plpgsql security definer set search_path = public, pg_temp as $$
declare n int;
begin
  update cycles set archived_at = now()
   where archived_at is null and not archive_auto_off and status in ('published', 'closed')
     and end_date + interval '1 year' < (now() at time zone app.tz())::date;
  get diagnostics n = row_count;
  return n;
end $$;
revoke execute on function app.auto_archive_cycles(), app.cycle_archived(uuid) from public, anon, authenticated;

create or replace function app.notify_tick()
 returns jsonb
 language plpgsql
 security definer
 set search_path to 'public', 'pg_temp'
as $function$
declare queued int; acks int; ranges int; deadlines int; rotas int; archived int; waiting int; woke boolean := false;
begin
  queued := app.queue_reminders();   -- its inserts wake the workflow through the trigger
  acks := app.queue_ack_reminders(); -- "עוד לא אישרת" and the gaf commander's notice
  ranges := app.queue_range_reminders();
  deadlines := app.queue_deadline_reminders();
  rotas := app.queue_frame_rota_reminders();
  archived := app.auto_archive_cycles();
  select count(*) into waiting
    from notifications n
   where n.pushed_at is null and n.created_at > now() - interval '2 days' and n.created_at < now() - interval '1 minute'
     and exists (select 1 from push_subscriptions p where p.user_id = n.recipient_user_id);
  if waiting > 0 then woke := app.wake_notify(); end if;
  return jsonb_build_object('reminders', queued, 'acks', acks, 'ranges', ranges, 'deadlines', deadlines, 'rotas', rotas,
                            'archived', archived, 'waiting', waiting, 'woke', woke);
end $function$;
