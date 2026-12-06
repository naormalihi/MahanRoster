"""Times the server calls the draft, potential and checks screens make (see build.py)."""
import sys, time, psycopg
c = psycopg.connect("postgresql://postgres:postgres@localhost:5432/perf", autocommit=True)
cyc = c.execute("select id from cycles where name not like 'old%%' order by start_date desc limit 1").fetchone()[0]
c.execute("set track_functions = 'all'")
def t(label, sql, *args):
    t0 = time.time()
    try:
        r = c.execute(sql, args).fetchall(); n = len(r)
    except Exception as e:
        n = f"ERR {str(e)[:80]}"
    print(f"{time.time()-t0:7.2f}s  {label}  ({n})", flush=True)
slots = [r[0] for r in c.execute("select x.id from slots x where x.cycle_id=%s and x.ends_at > now() order by starts_at", (cyc,))]
print("future slots", len(slots))
qs = [
 ("potential_matrix_all", "select public.potential_matrix_all(%s)", cyc),
 ("potential_daily", "select * from public.potential_daily(%s)", cyc),
 ("draft_holiday_repeats", "select * from public.draft_holiday_repeats(%s)", cyc),
 ("draft_annual_repeats", "select * from public.draft_annual_repeats(%s)", cyc),
 ("cycle_stages", "select public.cycle_stages(%s)", cyc),
 ("no_account_duties", "select * from public.no_account_duties(%s)", cyc),
 ("inversion_cache", "select public.inversion_cache(%s)", cyc),
 ("build_solver_input", "select public.build_solver_input(%s)", cyc),
 ("draft_invalid 25 slots", "select * from public.draft_invalid(%s, %s::uuid[])", cyc, slots[:25]),
 ("order_inversions 6 slots", "select * from public.order_inversions(%s, %s::uuid[])", cyc, slots[:6]),
 ("draft_invalid FULL", "select * from public.draft_invalid(%s)", cyc),
 ("order_inversions FULL", "select * from public.order_inversions(%s)", cyc),
 ("refresh_inversion_cache", "select public.refresh_inversion_cache(%s)", cyc),
 ("slot_candidates_for 1 slot", "select * from app.slot_candidates_for(%s, null)", slots[0]),
 ("potential_static", "select * from app.potential_static(%s)", cyc),
 ("potential_unavailable", "select * from app.potential_unavailable(%s)", cyc),
]
only = sys.argv[1:] 
for q in qs:
    if not only or any(o in q[0] for o in only): t(*q)
