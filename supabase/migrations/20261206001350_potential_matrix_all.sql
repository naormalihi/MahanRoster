-- 3.3.3: the potential matrix in one call. Read in pages of 1,000 rows, the server computed the whole
-- matrix again for each page – a large unit's draft screen waited (or ran past the time limit) on it.
create or replace function public.potential_matrix_all(p_cycle uuid) returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce(jsonb_agg(to_jsonb(m) order by m.soldier_id, m.category_id), '[]'::jsonb)
  from public.potential_matrix(p_cycle) m
$$;
revoke execute on function public.potential_matrix_all(uuid) from public, anon;
grant execute on function public.potential_matrix_all(uuid) to authenticated;
