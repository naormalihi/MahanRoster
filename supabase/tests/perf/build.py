"""A realistic-size database for timing the screens' server calls (3.4.1): the tests' seed, a
half-year cycle (~1,200 slots, a performer and a reserve each) and two earlier cycles of history.
Run: python build.py, then python timing.py [name filter]. Needs the local PostgreSQL of the DB tests."""
import sys, time, psycopg
from pathlib import Path
ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT / "supabase/tests")); sys.path.insert(0, str(ROOT / "solver"))
import test_db
with psycopg.connect("postgresql://postgres:postgres@localhost:5432/postgres", autocommit=True) as a:
    a.execute("drop database if exists perf with (force)"); a.execute("create database perf")
c = psycopg.connect("postgresql://postgres:postgres@localhost:5432/perf", autocommit=True)
for f in [ROOT / "supabase/tests/supabase_stub.sql"] + sorted((ROOT / "supabase/migrations").glob("*.sql")):
    c.execute(f.read_text(encoding="utf-8"))
test_db.seed(c)
cyc = c.execute("select id from cycles order by start_date desc limit 1").fetchone()[0]
c.execute("update cycles set end_date = start_date + 182 where id = %s", (cyc,))
for k in range(1, 6):
    c.execute("""insert into slots (cycle_id, task_type_id, starts_at, ends_at, performers_needed, reserves_needed)
                 select cycle_id, task_type_id, starts_at + make_interval(days => 30*%s), ends_at + make_interval(days => 30*%s), performers_needed, reserves_needed
                 from slots where cycle_id = %s and starts_at < (select min(starts_at) from slots where cycle_id = %s) + interval '30 days'""", (k, k, cyc, cyc))
# shift the cycle so most slots are in the future
c.execute("update slots set starts_at = starts_at + (now() - (select min(starts_at) from slots where cycle_id=%s)) - interval '20 days', ends_at = ends_at + (now() - (select min(starts_at) from slots where cycle_id=%s)) - interval '20 days' where cycle_id=%s", (cyc, cyc, cyc))
c.execute("update cycles set start_date = (select min(starts_at)::date from slots where cycle_id=%s), end_date = (select max(ends_at)::date from slots where cycle_id=%s) where id=%s", (cyc, cyc, cyc))
c.execute("select public.snapshot_cycle(%s)", (cyc,))
def fill(cycle, status):
    c.execute("""insert into assignments (slot_id, soldier_id, gaf_id, role, status, source, points, normalized_points, weekend_units)
      select x.id, so.id, so.gaf_id, r.role::assignment_role, %s, 'solver', 1 + (abs(hashtext(x.id::text)) %% 3), 1 + (abs(hashtext(x.id::text)) %% 3), 0
      from slots x cross join (values ('performer', 0), ('reserve', 1)) r(role, k)
      cross join lateral (select so.* from soldiers so join cycle_soldier_snapshot sn on sn.soldier_id=so.id and sn.cycle_id=%s
                          order by md5(x.id::text||so.id::text) offset r.k limit 1) so
      where x.cycle_id=%s and x.cancelled_at is null and not x.is_penalty_slot""", (status, cyc, cycle))
fill(cyc, 'draft')
# history: two earlier cycles' worth
cols = [r[0] for r in c.execute("select column_name from information_schema.columns where table_name='cycles' and column_name not in ('id','name','start_date','end_date','status','published_at')")]
for h in (1, 2):
    old = c.execute(f"insert into cycles (name, start_date, end_date, status, {','.join(cols)}) select 'old{h}', start_date - 190*{h}, end_date - 190*{h}, 'published', {','.join(cols)} from cycles where id=%s returning id", (cyc,)).fetchone()[0]
    c.execute("insert into slots (cycle_id, task_type_id, starts_at, ends_at) select %s, task_type_id, starts_at - make_interval(days => 190*%s), ends_at - make_interval(days => 190*%s) from slots where cycle_id=%s", (old, h, h, cyc))
    fill(old, 'done')
for t in ("slots", "assignments", "cycle_soldier_snapshot"):
    print(t, c.execute(f"select count(*) from {t}").fetchone()[0])
c.execute("analyze")
print("cycle", cyc)
