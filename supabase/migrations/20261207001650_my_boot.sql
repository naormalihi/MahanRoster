-- 3.5.5 – opening the app in one call.
--
-- The app used to ask five things one after another before the first screen: the session from the
-- auth server, the account row, my_access(), the roles, view_as_current() – and touch_last_login()
-- beside them. my_boot() answers all of it at once, and stamps the sign-in and the presence.

create or replace function public.my_boot() returns jsonb
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare
  u app_users;
begin
  select * into u from app_users where id = auth.uid();
  if u.id is null then return null; end if;
  update app_users set last_login_at = now() where id = u.id;
  insert into user_presence (user_id, seen_at) values (u.id, now())
    on conflict (user_id) do update set seen_at = excluded.seen_at;
  return jsonb_build_object(
    'username', u.username,
    'must_change_password', u.must_change_password,
    'ui_theme', u.ui_theme,
    'request_alerts', u.request_alerts,
    'access', public.my_access(),
    'roles', coalesce((select jsonb_agg(distinct r.role) from user_roles r
                       where r.user_id = u.id
                         and (r.valid_from is null or r.valid_from <= now())
                         and (r.valid_to is null or r.valid_to > now())), '[]'::jsonb),
    'view_as', public.view_as_current());
end $$;

revoke execute on function public.my_boot() from anon, public;
grant execute on function public.my_boot() to authenticated;
