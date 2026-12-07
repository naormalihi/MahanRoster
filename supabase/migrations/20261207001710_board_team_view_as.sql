-- 3.5.9 – "הצוות שלי" in "צפייה כעובד": the viewed employee's team, as he sees it – not the viewer's.

create or replace function public.my_board_team() returns text[]
language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce(
    case when app.viewing_as() is not null
      then (select t.names from board_teams t join app_users u on u.id = t.user_id
             where u.soldier_id = app.viewing_as() limit 1)
      else (select t.names from board_teams t where t.user_id = auth.uid())
    end, '{}'::text[])
$$;

revoke execute on function public.my_board_team() from anon, public;
grant execute on function public.my_board_team() to authenticated;
