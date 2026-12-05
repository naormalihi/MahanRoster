-- 3.3.0: the "שלא לפי התור" check (order_inversions) is kept on the server. The worker computes it
-- after every run, with no request time limit; the draft screen reads it at once. A draft that changed
-- since (a manual edit, a new snapshot) is checked again by the screen in parts, showing the kept
-- result meanwhile, and the new result is kept. The draft's stamp says whether a kept result still
-- holds: the cycle's duties (who, role, status, points) and the snapshot's scores and groups.

create table if not exists public.draft_inversion_cache (
  cycle_id    uuid primary key references cycles(id) on delete cascade,
  stamp       text not null,
  rows        jsonb not null,
  computed_at timestamptz not null default now()
);
-- read and written only through the functions below
alter table public.draft_inversion_cache enable row level security;
revoke all on public.draft_inversion_cache from anon, authenticated;

create or replace function app.draft_stamp(p_cycle uuid) returns text
language sql stable security definer set search_path = public, pg_temp as $$
  select md5(
    coalesce((select string_agg(a.id::text || a.soldier_id::text || a.role::text || a.status::text || coalesce(a.normalized_points, 0)::text, ',' order by a.id)
              from assignments a join slots s on s.id = a.slot_id
              where s.cycle_id = p_cycle and s.cancelled_at is null), '')
    || '|' ||
    coalesce((select string_agg(sn.soldier_id::text || sn.baseline_score::text || coalesce(sn.fairness_group, sn.balance_population), ',' order by sn.soldier_id)
              from cycle_soldier_snapshot sn where sn.cycle_id = p_cycle), ''))
$$;

-- What the screen reads: the kept rows, and whether they still hold.
create or replace function public.inversion_cache(p_cycle uuid) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  c public.draft_inversion_cache;
  now_stamp text;
begin
  perform app.require_staff();
  now_stamp := app.draft_stamp(p_cycle);
  select * into c from public.draft_inversion_cache where cycle_id = p_cycle;
  return jsonb_build_object(
    'stamp', now_stamp,
    'fresh', found and c.stamp = now_stamp,
    'rows', case when found then c.rows end,
    'computed_at', c.computed_at);
end $$;

-- The screen keeps what it computed in parts – only if the draft is still the one it checked.
create or replace function public.save_inversion_cache(p_cycle uuid, p_stamp text, p_rows jsonb) returns boolean
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  perform app.require_staff();
  if p_stamp is distinct from app.draft_stamp(p_cycle) then return false; end if;
  insert into public.draft_inversion_cache (cycle_id, stamp, rows, computed_at) values (p_cycle, p_stamp, coalesce(p_rows, '[]'), now())
  on conflict (cycle_id) do update set stamp = excluded.stamp, rows = excluded.rows, computed_at = excluded.computed_at;
  return true;
end $$;

-- The worker, after a run: the whole cycle at once.
create or replace function public.refresh_inversion_cache(p_cycle uuid) returns int
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  r jsonb;
begin
  perform app.require_staff();
  select coalesce(jsonb_agg(to_jsonb(i) order by i.starts_at), '[]') into r from public.order_inversions(p_cycle) i;
  insert into public.draft_inversion_cache (cycle_id, stamp, rows, computed_at) values (p_cycle, app.draft_stamp(p_cycle), r, now())
  on conflict (cycle_id) do update set stamp = excluded.stamp, rows = excluded.rows, computed_at = excluded.computed_at;
  return jsonb_array_length(r);
end $$;

revoke all on function app.draft_stamp(uuid) from public, anon;
revoke all on function public.inversion_cache(uuid) from public, anon;
revoke all on function public.save_inversion_cache(uuid, text, jsonb) from public, anon;
revoke all on function public.refresh_inversion_cache(uuid) from public, anon;
grant execute on function public.inversion_cache(uuid) to authenticated;
grant execute on function public.save_inversion_cache(uuid, text, jsonb) to authenticated;
grant execute on function public.refresh_inversion_cache(uuid) to authenticated, service_role;
