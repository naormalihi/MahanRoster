-- 3.6.3: "סימנתי כנקרא" on "שגיאות אצל עובדים" – the errors seen leave the count, the colour and the
-- daily alert; a new error brings the row back. Kept 30 days as before.
alter table public.client_errors add column if not exists seen_at timestamptz;

do $mig$
declare d text;
begin
  d := pg_get_functiondef('app.health_rows(text)'::regprocedure);
  d := replace(d, $s$from client_errors where at > now() - interval '7 days'$s$,
                  $s$from client_errors where at > now() - interval '7 days' and seen_at is null$s$);
  d := replace(d, $s$detail := 'אף שגיאה באפליקציה בשבוע האחרון.';$s$,
                  $s$detail := coalesce((select 'אין שגיאות חדשות. ' || count(*) || ' מהשבוע סומנו כנקראו.' from client_errors
                                       where at > now() - interval '7 days' having count(*) > 0),
                                      'אף שגיאה באפליקציה בשבוע האחרון.');$s$);
  if position('סומנו כנקראו' in d) = 0 or (length(d) - length(replace(d, 'and seen_at is null', ''))) / length('and seen_at is null') <> 3 then
    raise exception 'health_rows: the errors row was not changed';
  end if;
  execute d;

  d := pg_get_functiondef('app.health_alert()'::regprocedure);
  d := replace(d, $s$(select count(*) from client_errors where at > now() - interval '1 day') < 3$s$,
                  $s$(select count(*) from client_errors where at > now() - interval '1 day' and seen_at is null) < 3$s$);
  if position('seen_at is null' in d) = 0 then
    raise exception 'health_alert: the errors check was not changed';
  end if;
  execute d;
end $mig$;

-- the coordinator, his deputy and the unit commander – as see the screen
create or replace function public.mark_client_errors_seen() returns int
language plpgsql security definer set search_path = public, pg_temp as $$
declare n int;
begin
  if not (app.is_staff() or (app.has_role('unit_commander') and app.mfa_passed())) then
    raise exception 'insufficient privilege' using errcode = '42501';
  end if;
  update client_errors set seen_at = now() where seen_at is null;
  get diagnostics n = row_count;
  return n;
end $$;
revoke all on function public.mark_client_errors_seen() from public, anon;
grant execute on function public.mark_client_errors_seen() to authenticated;
