"""Job worker: takes queued scheduling runs from the database, solves, writes back.

Runs as a Cloud Run Job (or a GitHub Actions job) with DATABASE_URL pointing at
the Supabase Postgres connection string. It processes every queued job and
exits, so it costs nothing while idle.

    DATABASE_URL=postgresql://... python -m mahanroster_solver.worker
"""

from __future__ import annotations

import json
import time
import logging
import os
import sys
import traceback

from . import models
from .best import solve_best
from .verify import violations

log = logging.getLogger("mahanroster.worker")


def claim(conn):
    """Take one queued job, skipping jobs another worker is holding."""
    with conn.transaction():
        row = conn.execute(
            """select id, input from schedule_jobs
               where status = 'queued' order by created_at limit 1 for update skip locked"""
        ).fetchone()
        if row is None:
            return None
        run = os.environ.get("GITHUB_RUN_ID")
        run_url = f"{os.environ.get('GITHUB_SERVER_URL', 'https://github.com')}/{os.environ.get('GITHUB_REPOSITORY')}/actions/runs/{run}" if run else None
        conn.execute(
            """update schedule_jobs set status = 'running', started_at = now(), progress = 1,
                 params = params || jsonb_build_object('run_url', %s::text) where id = %s""",
            (run_url, row[0]),
        )
        return row


def _log_out_of_turn(conn, problem, solution, cycle) -> None:
    """Each duty the draft check still calls out of turn, and what stopped the engine (3.4.11) –
    in the run's log, so a gap between the check and the engine shows where it is."""
    import time as _t

    from .rolling import close_gaps
    from .solver import prepare

    rows = conn.execute(
        "select r->>'slot_id', r->>'assigned_id', r->>'skipped_id', r->>'explained' "
        "from public.draft_inversion_cache c, jsonb_array_elements(c.rows) r where c.cycle_id = %s", (cycle,)).fetchall()
    rows = [r for r in rows if not r[3]]
    if not rows:
        return
    prep = prepare(problem)
    chosen = [(a.soldier_id, a.slot_id, a.role) for a in solution.assignments]
    credits = {c.soldier_id: c.points for c in solution.credits}
    for slot_id, h, l, _ in rows[:20]:
        why = close_gaps(problem, prep, chosen, credits, dict(solution.duty_targets), deadline=_t.time() + 5,
                         probe=(slot_id, h, l))
        log.info("out of turn %s: %s -> %s: %s", slot_id, h, l, "; ".join(why) or "nothing stops it")


def run_one(conn, job_id, payload) -> str:
    problem = models.load_problem(json.dumps(payload))

    last = [0.0]
    # which attempt of the run (2.94): the bar spans all of them, the best so far in words
    att = {"i": 1, "n": max(1, problem.settings.attempts), "best": None}

    def attempt(i: int, n: int, best) -> None:
        att.update(i=i, n=n, best=best.text() if best else None)
        conn.execute(
            """update schedule_jobs set params = params || jsonb_build_object('attempt', %s::int, 'attempts', %s::int, 'best', %s::text)
               where id = %s""",
            (i, n, att["best"], job_id),
        )

    def progress(done: int, total: int, staffed: int = 0, slots: int = 0, phase: str = "searching") -> None:
        # 5–95 % while solving month by month, how many duties are staffed so far ("108/180"), and
        # whether the current month is still searching or already balancing; at most every 3 s
        # inside a month, so better solutions do not flood the database
        now = time.monotonic()
        if phase == "improving" and now - last[0] < 3:
            return
        last[0] = now
        conn.execute(
            """update schedule_jobs set progress = %s,
                 params = params || jsonb_build_object('staffed', %s::int, 'slots', %s::int, 'month', %s::int,
                                                       'months', %s::int, 'phase', %s::text)
               where id = %s""",
            (5 + int(90 * ((att["i"] - 1) + done / max(total, 1)) / att["n"]), staffed, slots, done, total, phase, job_id),
        )

    progress(0, 1, 0, len(problem.slots))
    solution = solve_best(problem, on_progress=progress, on_attempt=attempt)
    bad = violations(problem, solution)
    if bad:
        # Never store a schedule that breaks a hard rule.
        solution.status = "MODEL_INVALID"
        solution.warnings = ["verifier: " + v for v in bad[:50]] + solution.warnings
    from psycopg.types.json import Jsonb

    with conn.transaction():
        conn.execute("select public.apply_solver_result(%s, %s)", (job_id, Jsonb(models._to_jsonable(solution))))
    # 3.3: keep the "שלא לפי התור" check for the draft screen – here, with no request time limit.
    # Not part of the run: a failure leaves the screen to check it itself.
    try:
        # the cycle from the problem (3.4.11): the worker's role may not read schedule_jobs
        cycle = problem.cycle_id
        n = conn.execute("select public.refresh_inversion_cache(%s)", (cycle,)).fetchone()[0]
        log.info("job %s: out-of-turn check kept (%s)", job_id, n)
        if n:
            _log_out_of_turn(conn, problem, solution, cycle)
    except Exception as exc:  # noqa: BLE001
        log.warning("job %s: out-of-turn check not kept: %s", job_id, exc)
    return solution.status


def main() -> int:
    import psycopg

    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    url = os.environ["DATABASE_URL"]
    done = 0
    with psycopg.connect(url, autocommit=True) as conn:
        while (job := claim(conn)) is not None:
            job_id, payload = job
            log.info("job %s: solving", job_id)
            try:
                status = run_one(conn, job_id, payload)
                log.info("job %s: %s", job_id, status)
            except Exception as exc:  # report the failure on the job row, keep going
                log.exception("job %s failed: %s", job_id, exc)
                conn.execute(
                    "update schedule_jobs set status = 'failed', error = %s, finished_at = now() where id = %s",
                    (traceback.format_exc()[-4000:], job_id),
                )
            done += 1
    log.info("processed %d job(s)", done)
    return 0


if __name__ == "__main__":
    sys.exit(main())
