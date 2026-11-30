-- 2.85.1: "צפייה כעובד" shows נעתים as the employee sees it – no editing, no vacant domains.
create or replace function app.can_manage_naat() returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select app.viewing_as() is null and (app.is_staff() or (app.has_role('unit_commander') and app.mfa_passed()))
$$;
