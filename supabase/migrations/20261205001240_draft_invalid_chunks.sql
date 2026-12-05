-- 3.2.3: "שיבוצים שכבר לא חוקיים" timed out on a full cycle (one eligibility check per duty, past the
-- request's time limit). The screen now asks in parts – a list of slots each time – so the check takes
-- as long as it needs, each request short. Without p_slots: the whole cycle, as before.
drop function if exists public.draft_invalid(uuid);

create or replace function public.draft_invalid(p_cycle uuid, p_slots uuid[] default null)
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
    and (p_slots is null or x.slot_id = any(p_slots))
    and cardinality(c.reasons) > 0
  order by s.starts_at;
end $$;

revoke execute on function public.draft_invalid(uuid, uuid[]) from public, anon;
grant execute on function public.draft_invalid(uuid, uuid[]) to authenticated;
