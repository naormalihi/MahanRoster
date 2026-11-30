-- =============================================================================
-- "נעתים" (2.85.0): the unit's נע"ת holders (נוסף על תפקיד) – one per domain (אחראי בינוי, רכב,
-- השיבוצים…), picked from כוח האדם, in the order set. Every user with an account reads them, with
-- WhatsApp and call from the holder's card phone; אחראי השיבוצים and מפקד היחידה (with MFA) edit.
-- A holder no longer active leaves the domain vacant: hidden from employees, flagged for managers.
-- =============================================================================

create table if not exists naat_roles (
  id         uuid primary key default gen_random_uuid(),
  title      text not null check (char_length(btrim(title)) between 1 and 60),
  soldier_id uuid references soldiers(id) on delete set null,
  sort_order integer not null default 0,
  updated_at timestamptz not null default now()
);
create unique index if not exists naat_roles_title on naat_roles (btrim(title));
alter table naat_roles enable row level security;
-- no policies: only the functions below

drop trigger if exists live_bump_iud on public.naat_roles;
drop trigger if exists live_bump_upd on public.naat_roles;
create trigger live_bump_iud after insert or delete on public.naat_roles for each row execute function app.bump_data_version();
create trigger live_bump_upd after update on public.naat_roles for each row when (old.* is distinct from new.*) execute function app.bump_data_version();

create or replace function app.can_manage_naat() returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select app.is_staff() or (app.has_role('unit_commander') and app.mfa_passed())
$$;

create or replace function public.naat_board() returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare can boolean := app.can_manage_naat();
begin
  -- an account of its own (not the shared board view)
  if auth.uid() is null or not (app.my_soldier() is not null or can
       or exists (select 1 from user_roles where user_id = auth.uid() and role <> 'viewer')) then
    raise exception 'permission denied' using errcode = '42501';
  end if;
  return jsonb_build_object(
    'can_manage', can,
    'rows', coalesce((
      select jsonb_agg(x.j order by x.sort_order, x.title)
      from (
        select n.sort_order, n.title, jsonb_build_object(
          'id', n.id, 'title', n.title, 'soldier_id', n.soldier_id,
          'holder_name', case when s.is_active then s.full_name end,
          'phone', case when s.is_active then nullif(btrim(s.phone), '') end,
          'vacant', n.soldier_id is not null and not coalesce(s.is_active, false)) as j
        from naat_roles n left join soldiers s on s.id = n.soldier_id
        where can or coalesce(s.is_active, false)
      ) x), '[]'),
    'candidates', case when can then coalesce((
      select jsonb_agg(jsonb_build_object('id', s.id, 'name', s.full_name) order by s.full_name)
      from soldiers s where s.is_active), '[]') end);
end $$;

-- replaces the list (order = the array's)
create or replace function public.naat_board_save(p_rows jsonb) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  r jsonb;
  i int := 0;
  keep uuid[] := '{}';
  v_id uuid;
begin
  if not app.can_manage_naat() then raise exception 'permission denied' using errcode = '42501'; end if;
  if jsonb_typeof(p_rows) <> 'array' then raise exception 'רשימה לא תקינה'; end if;
  if (select count(distinct btrim(x->>'title')) from jsonb_array_elements(p_rows) x) <> jsonb_array_length(p_rows) then
    raise exception 'תחום מופיע פעמיים';
  end if;
  for r in select * from jsonb_array_elements(p_rows) loop
    i := i + 1;
    if coalesce(btrim(r->>'title'), '') = '' then raise exception 'שורה %: חסר שם תחום', i; end if;
    if nullif(r->>'soldier_id', '') is not null
       and not exists (select 1 from soldiers where id = (r->>'soldier_id')::uuid and is_active) then
      raise exception '%: העובד לא נמצא בכוח האדם', r->>'title';
    end if;
    v_id := nullif(r->>'id', '')::uuid;
    if v_id is not null and exists (select 1 from naat_roles where id = v_id) then
      update naat_roles set title = btrim(r->>'title'), soldier_id = nullif(r->>'soldier_id', '')::uuid,
                            sort_order = i, updated_at = now()
       where id = v_id;
    else
      insert into naat_roles (title, soldier_id, sort_order)
      values (btrim(r->>'title'), nullif(r->>'soldier_id', '')::uuid, i) returning id into v_id;
    end if;
    keep := keep || v_id;
  end loop;
  delete from naat_roles where id <> all (keep);
  insert into audit_log (actor_user_id, action, entity_type, entity_id, after)
  values (auth.uid(), 'naat_board_save', 'naat_roles', null, jsonb_build_object('count', i));
end $$;

revoke execute on function app.can_manage_naat(), public.naat_board(), public.naat_board_save(jsonb) from public, anon;
grant execute on function public.naat_board(), public.naat_board_save(jsonb) to authenticated;
grant execute on function app.can_manage_naat() to authenticated;

-- the first row: אחראי השיבוצים, the first coordinator with a card
insert into naat_roles (title, soldier_id, sort_order)
select 'אחראי השיבוצים', u.soldier_id, 1
from app_users u join user_roles ur on ur.user_id = u.id and ur.role = 'coordinator'
where u.soldier_id is not null and u.deleted_at is null and not exists (select 1 from naat_roles)
order by u.created_at limit 1;
