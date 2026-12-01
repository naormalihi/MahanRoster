-- =============================================================================
-- 2.90.0: draft checks board. Assignments of a cycle that the rules no longer allow – a change made
-- after the run (exemption, absence, date block, ת"ש, release…) – with the reasons, by the same
-- eligibility check the manual-edit candidates use. Rest is checked on the screen.
-- =============================================================================

create or replace function public.draft_invalid(p_cycle uuid)
returns table (assignment_id uuid, slot_id uuid, soldier_id uuid, role text, source text, reasons text[])
language plpgsql stable security definer set search_path = public, pg_temp as $$
#variable_conflict use_column
begin
  perform app.require_staff();
  return query
  select x.id, x.slot_id, x.soldier_id, x.role::text, x.source::text, c.reasons
  from assignments x
  join slots s on s.id = x.slot_id and s.cycle_id = p_cycle and s.cancelled_at is null
  cross join lateral app.slot_candidates_for(x.slot_id, x.soldier_id) c
  where x.status not in ('dropped', 'cancelled_approved', 'swapped_out')
    and cardinality(c.reasons) > 0
  order by s.starts_at;
end $$;

revoke execute on function public.draft_invalid(uuid) from public, anon;
grant execute on function public.draft_invalid(uuid) to authenticated;
