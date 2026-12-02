"""Several attempts in one run, and never worse than the draft (2.94).

The engine stops at the best schedule it found in its time, not a proven optimum, and each attempt
from another starting point (seed) lands on another good schedule. ``solve_best`` makes up to
``settings.attempts`` attempts while the run's total time allows, keeps the best by the draft
checks' measures (``quality``), stops early on a perfect one, and finally compares it with the
draft it would replace: when the draft is better, the draft is handed back as it is.
"""
from __future__ import annotations

import logging
import time as _time
from collections import defaultdict
from dataclasses import replace
from typing import Callable, Optional

from .models import ROLE_PERFORMER, ROLE_RESERVE, Problem, Solution, UnfilledOut, _to_jsonable
from .quality import Quality, quality
from .rolling import solve_rolling
from .solver import build_assignments, pool_stats, prepare

# each attempt another seed: far apart, so the parallel search starts elsewhere
SEED_STEP = 7919
# of an attempt's share of the total, what the engine's time limit gets (the rest: the polishing
# and checks around it run past the limit)
ATTEMPT_SHARE = 0.85

log_ = logging.getLogger("mahanroster.best")


def _draft_solution(problem: Problem, best: Solution, prep) -> Optional[Solution]:
    """The draft the run would replace, as a Solution measured like the new one."""
    triples = {(f.soldier_id, f.slot_id, f.role) for f in list(problem.baseline) + list(problem.fixed)}
    slots = {k.id for k in problem.slots}
    soldiers = {s.id for s in problem.soldiers}
    chosen = sorted(t for t in triples if t[1] in slots and t[0] in soldiers)
    if not chosen:
        return None
    # a draft duty its holder is no longer eligible for (a rule changed, a record added): the draft
    # breaks the rules now – there is nothing to keep, and it cannot be scored (2.98.1)
    if any(role == ROLE_PERFORMER and (sid, kid) not in prep.pts for sid, kid, role in chosen):
        log_.info("draft not kept: a duty its holder is no longer eligible for")
        return None
    credits = {c.soldier_id: c.points for c in best.credits}
    have = defaultdict(int)
    for _sid, kid, role in chosen:
        have[kid, role] += 1
    unfilled = []
    for k in problem.slots:
        if have[k.id, ROLE_PERFORMER] < k.performers_needed:
            unfilled.append(UnfilledOut(k.id, ROLE_PERFORMER, k.performers_needed - have[k.id, ROLE_PERFORMER], 0, {}))
        if not k.is_penalty and have[k.id, ROLE_RESERVE] < k.reserves_needed:
            unfilled.append(UnfilledOut(k.id, ROLE_RESERVE, k.reserves_needed - have[k.id, ROLE_RESERVE], 0, {}))
    return replace(
        best,
        assignments=build_assignments(problem, prep, chosen, credits),
        unfilled=unfilled,
        pools=pool_stats(problem, prep, chosen, credits),
        warnings=[],
        diagnosis=None,
    )


def solve_best(
    problem: Problem,
    log: bool = False,
    on_progress: Optional[Callable] = None,
    on_attempt: Optional[Callable[[int, int, Optional[Quality]], None]] = None,
) -> Solution:
    s = problem.settings
    attempts = max(1, s.attempts)
    cap = s.total_seconds or s.time_limit_seconds * attempts
    # the total is split between the attempts (2.96.1): with the whole limit each, the first one
    # took the whole run and a second never started
    per_attempt = s.time_limit_seconds if attempts == 1 else min(s.time_limit_seconds, ATTEMPT_SHARE * cap / attempts)
    t0 = _time.time()
    prep = prepare(problem)
    best: Optional[Solution] = None
    best_q: Optional[Quality] = None
    took: list[float] = []
    tried = 0
    for i in range(attempts):
        # another attempt only when one more (as long as the longest so far) still fits
        if took and _time.time() - t0 + max(took) > cap:
            break
        if on_attempt:
            on_attempt(i + 1, attempts, best_q)
        a0 = _time.time()
        p = replace(problem, settings=replace(s, random_seed=s.random_seed + i * SEED_STEP, time_limit_seconds=per_attempt))
        sol = solve_rolling(p, log=log, on_progress=on_progress)
        took.append(_time.time() - a0)
        tried += 1
        q = quality(problem, sol, prep)
        log_.info("attempt %d/%d: %s %s in %.0fs", i + 1, attempts, q.text(), q.key(), took[-1])
        if log:
            print(f"attempt {i + 1}: {q.text()} {q.key()} in {took[-1]:.0f}s")
        if best_q is None or q.better_than(best_q):
            best, best_q = sol, q
        if best_q.perfect():
            break
    assert best is not None and best_q is not None

    notes = []
    if tried > 1:
        notes.append(f"נבחר הטוב מבין {tried} ניסיונות: {best_q.text()}")
    # never worse than the draft it replaces – measured with this run's targets and credits
    draft = _draft_solution(problem, best, prep)
    if draft is not None:
        draft_q = quality(problem, draft, prep, targets=best.duty_targets)
        log_.info("draft: %s %s", draft_q.text(), draft_q.key())
        if draft_q.better_than(best_q):
            log_.info("kept the draft")
            # the run's best stays at hand: the coordinator may still take it (2.96.1)
            best.warnings = notes + best.warnings
            best.wall_time_seconds = round(_time.time() - t0, 2)
            draft.alternative = _to_jsonable(best)
            draft.warnings = [f"נמצא שיבוץ פחות טוב מהטיוטה ({best_q.text()}) – הטיוטה נשמרה ({draft_q.text()})"]
            draft.wall_time_seconds = round(_time.time() - t0, 2)
            return draft
    best.warnings = notes + best.warnings
    best.wall_time_seconds = round(_time.time() - t0, 2)
    return best
