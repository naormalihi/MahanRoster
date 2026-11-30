-- =============================================================================
-- "צפייה כעובד" (2.89.1): the account screen shows the viewed employee's sign-in, not the viewer's –
-- his username, his last sign-in and on how many devices his phone notices are on. Read only.
-- =============================================================================
create or replace function public.view_as_current() returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  select jsonb_build_object('soldier_id', s.id, 'name', s.full_name, 'until', v.expires_at,
                            'commander', cardinality(app.frame_gafs()) > 0,
                            'username', u.username,
                            'last_login', u.last_login_at,
                            'push_devices', (select count(*) from push_subscriptions p where p.user_id = u.id))
  from view_as v join soldiers s on s.id = v.soldier_id
  left join lateral (select * from app_users a where a.soldier_id = s.id and a.deleted_at is null
                     order by a.last_login_at desc nulls last limit 1) u on true
  where v.user_id = auth.uid() and v.soldier_id = app.viewing_as()
$$;
