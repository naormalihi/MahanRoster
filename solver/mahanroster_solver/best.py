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
from .rolling import finish, solve_rolling, spread_goals
from .solver import Anomalies, build_assignments, counted, pool_stats, prepare, solve

# each attempt another seed: far apart, so the parallel search starts elsewhere
SEED_STEP = 7919
# of an attempt's share of the total, what the engine's time limit gets (the rest: the polishing
# and checks around it run past the limit)
ATTEMPT_SHARE = 0.85
# of the run's total, what the last stage gets (2.99): the fewest anomalies, proven (60% of it),
# then the balance inside that floor. Over the whole cycle it does more than another attempt.
STAGE_SHARE = 0.5
FLOOR_SHARE = 0.6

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
    # a full run keeps a share for the anomaly stage (2.99); an update run keeps the draft instead
    staged = not problem.start
    stage_budget = STAGE_SHARE * cap if staged else 0.0
    per_attempt = s.time_limit_seconds if attempts == 1 and not staged else min(
        s.time_limit_seconds, ATTEMPT_SHARE * (cap - stage_budget) / attempts)
    t0 = _time.time()
    prep = prepare(problem)
    best: Optional[Solution] = None
    best_q: Optional[Quality] = None
    took: list[float] = []
    tried = 0
    for i in range(attempts):
        # another attempt only when one more (as long as the longest so far) still fits
        if took and _time.time() - t0 + max(took) > cap - stage_budget:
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

    floor = None
    if staged and not best_q.perfect() and not best_q.violations:
        best, best_q, floor = _anomaly_stage(problem, prep, best, best_q, max(10.0, cap - (_time.time() - t0)), log, on_progress)
    best.anomaly_floor = floor  # also when the draft is kept: the alternative carries it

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


def _chosen(sol: Solution) -> set[tuple[str, str, str]]:
    return {(a.soldier_id, a.slot_id, a.role) for a in sol.assignments}


def _anomaly_stage(problem: Problem, prep, best: Solution, best_q: Quality, budget: float, log: bool, on_progress=None):
    """The fewest count and weekend anomalies any schedule can have, proven, and the best schedule
    inside that floor (2.99). Over the whole cycle at once, from the best attempt as the hint:
    first only the anomalies are minimized, then they are capped at that minimum and the balance is
    improved under the cap. Returns the better of the two and the attempt (by quality), and the
    floor – for the board, which then marks the anomalies left as unavoidable."""
    s = problem.settings
    have_p = sum(u.missing for u in best.unfilled if u.role == ROLE_PERFORMER)
    have_r = sum(u.missing for u in best.unfilled if u.role == ROLE_RESERVE)
    targets = dict(best.duty_targets)
    credits = {c.soldier_id: c.points for c in best.credits}
    goals, t_shares = spread_goals(problem, prep)

    staffed = len(problem.slots) - len({u.slot_id for u in best.unfilled if u.role == ROLE_PERFORMER})

    def run(a: Anomalies, seconds: float, hint: set) -> Optional[Solution]:
        if on_progress:
            on_progress(1, 1, staffed, len(problem.slots), "balance" if a.floor else "floor")
        p = replace(problem, settings=replace(s, time_limit_seconds=max(5.0, seconds)))
        try:
            sol = solve(p, log=log, hint=hint, anomalies=a)
        except Exception:  # the stage only ever improves: on any failure the attempt stands
            log_.exception("anomaly stage failed")
            return None
        log_.info("anomaly stage %s: %s", "cap" if a.floor else "floor", a.outcome)
        if sol.status not in ("OPTIMAL", "FEASIBLE"):
            return None
        # the passes after the model, as at the end of every attempt (3.4.4): without them its duties
        # out of turn came back
        chosen, notes = finish(problem, prep, sorted(_chosen(sol)), credits, targets, goals, t_shares)
        chosen = sorted(chosen)
        return replace(best, assignments=build_assignments(problem, prep, chosen, credits), unfilled=sol.unfilled,
                       pools=pool_stats(problem, prep, chosen, credits), diagnosis=None,
                       warnings=[w for w in best.warnings if not w.startswith(("גיוון ופיזור", "לפי התור"))] + notes)

    t0 = _time.time()
    a1 = Anomalies(targets, have_p, have_r)
    first = run(a1, budget * FLOOR_SHARE, _chosen(best))
    if first is None or "counts" not in a1.outcome:
        return best, best_q, None
    counts = a1.outcome["counts"]
    candidates = [(first, quality(problem, first, prep, targets=targets))]
    a2 = Anomalies(targets, have_p, have_r, floor=counts)
    # from the floor's own schedule: the attempt's breaks the caps
    second = run(a2, budget - (_time.time() - t0), _chosen(first))
    if second is not None:
        candidates.append((second, quality(problem, second, prep, targets=targets)))
    for sol, q in candidates:
        log_.info("anomaly stage candidate: %s %s", q.text(), q.key())
        if not q.violations and q.better_than(best_q):
            best, best_q = sol, q
    if not a1.outcome.get("proven"):
        return best, best_q, None  # a floor not proven says nothing
    gaps, off, heavy, consecutive = counts
    floor = {
        "proven": True,
        "balance_outliers": gaps,
        "count_off": off,
        "heavy_weekends": heavy,
        "consecutive_weekends": consecutive,
        "reasons": _reasons(problem, prep, best, targets),
    }
    return best, best_q, floor


def _reasons(problem: Problem, prep, sol: Solution, targets: dict[str, float]) -> dict[str, str]:
    """Why an off-target soldier can't be brought in, in the coordinator's words, where it is plain:
    duties only he can do, or too few duties open to him."""
    soldiers = {s.id: s for s in problem.soldiers}
    slots = {k.id: k for k in problem.slots}
    n = defaultdict(int)
    for a in sol.assignments:
        if a.role == ROLE_PERFORMER and a.slot_id in slots and counted(slots[a.slot_id]):
            n[a.soldier_id] += 1
    only = defaultdict(int)
    open_n = defaultdict(int)
    for k in problem.slots:
        if not counted(k):
            continue
        elig = prep.eligible.get(k.id, [])
        for sid in elig:
            open_n[sid] += 1
        if len(elig) == 1 and k.performers_needed:
            only[elig[0]] += k.performers_needed
    out = {}
    for sid, t in targets.items():
        if sid not in soldiers or not t:
            continue
        have = soldiers[sid].cycle_duties + n[sid]
        if have > t + 1 and only[sid] + soldiers[sid].cycle_duties > t + 1:
            out[sid] = f"{only[sid]} משימות שרק הוא כשיר להן"
        elif have < t - 1 and open_n[sid] + soldiers[sid].cycle_duties < t - 1:
            out[sid] = f"כשיר רק ל-{open_n[sid]} משימות במחזור"
    return out
