-- 3.8.2: the audit log keeps a year. Once a day (from the notifications tick) records older than a
-- year are deleted, and one record says how many and up to when. No archive – decided 10.12: a year
-- back is enough. The log stays append-only for everything else: only this function may delete, and
-- only what is over a year old.
create or replace function app.audit_log_immutable() returns trigger
language plpgsql as $$
begin
  -- the yearly rotation (app.rotate_audit_log) – older than a year only
  if tg_op = 'DELETE' and current_setting('app.audit_rotate', true) = 'on' and old.at < now() - interval '1 year' then
    return old;
  end if;
  raise exception 'audit_log is append-only';
end $$;

create or replace function app.rotate_audit_log() returns int
language plpgsql security definer set search_path = public, pg_temp as $$
declare n int; cutoff timestamptz := now() - interval '1 year';
begin
  -- once a day
  if exists (select 1 from audit_log where entity_type = 'audit_log' and action = 'audit_rotate' and at > now() - interval '20 hours') then
    return 0;
  end if;
  perform set_config('app.audit_rotate', 'on', true);
  delete from audit_log where at < cutoff;
  get diagnostics n = row_count;
  perform set_config('app.audit_rotate', 'off', true);
  insert into audit_log (actor_user_id, action, entity_type, entity_id, after)
  values (null, 'audit_rotate', 'audit_log', null,
          jsonb_build_object('removed', n, 'before', to_char(cutoff at time zone app.tz(), 'YYYY-MM-DD')));
  return n;
end $$;
revoke all on function app.rotate_audit_log() from public, anon, authenticated;

do $mig$
declare d text;
begin
  d := pg_get_functiondef('app.notify_tick()'::regprocedure);
  d := replace(d, $s$  perform app.health_alert();   -- "מצב המערכת" (3.6.0)$s$,
                  $s$  perform app.health_alert();   -- "מצב המערכת" (3.6.0)
  perform app.rotate_audit_log(); -- the audit log keeps a year (3.8.2)$s$);
  if position('rotate_audit_log' in d) = 0 then raise exception 'notify_tick not changed'; end if;
  execute d;
end $mig$;
