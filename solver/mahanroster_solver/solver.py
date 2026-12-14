"""CP-SAT scheduling model.

Decision variables, per eligible (soldier, slot) pair:
    x[s, k] – soldier s performs slot k
    r[s, k] – soldier s is a reserve for slot k

Hard constraints
    * coverage: performers and reserves per slot (shortage goes to slack
      variables with a huge penalty, so the model never fails – the report
      says which slots are unfilled and why)
    * one role per soldier per slot
    * rest: per soldier, intervals [start, end + rest of that duty] of every
      duty or reserve role may not overlap (reserve counts as if activated)
    * mandatory-service reserve comes from the performer's gaf
    * fixed assignments (manual locks, penalty slots, published slots)
    * optional monthly cap of duties per soldier

Soft objective, inside each fairness pool (the soldier's fairness group – soldiers of
one population who can share load – or else the population):
    expected score E_s = baseline_s + credit_s + normalized points assigned this cycle
    where credit_s = the pool's average load per available day × the days the soldier
    is out of the unit not by choice (see availability_credits)
    minimize max E_s, the L1 spread of E_s around the pool mean, the max
    number of weekend/holiday units, the max number of reserve roles,
    consecutive weekends, several duties in one week, career reserves
    from another gaf, and "ת"ש 7" slots given to soldiers who are not ת"ש 7.

All quantities are scaled to integers (points × 100) for CP-SAT.
"""

from __future__ import annotations

import math
import os
import time as _time
from collections import defaultdict
from dataclasses import replace, dataclass, field
from datetime import date, datetime, timedelta
from statistics import mean, pstdev
from typing import Optional

from .eligibility import EligibilityIndex, base_nights, is_holiday_slot, max_base_nights, nights_by_week
from .models import (
    rest_after,
    ROLE_PERFORMER,
    ROLE_RESERVE,
    SERVICE_MANDATORY,
    AssignmentOut,
    CreditOut,
    PoolStats,
    Problem,
    Solution,
    UnfilledOut,
)
from .scoring import normalized_points, raw_points, weekend_units

SCALE = 100
UNFILLED_PERFORMER_PENALTY = 10**9
UNFILLED_RESERVE_PENALTY = 10**8
# A qualifying duty (ממלכ"ת יום) given to one without priority: only when no one with priority can –
# above every fairness term, below leaving the slot empty.
NON_PRIORITY_PENALTY = 10**7
# An annual task (3.1) to one who did one within the year: only when no one else fits – above every
# fairness term, below a qualifying duty without priority and leaving the slot empty.
ANNUAL_REPEAT_PENALTY = 30 * NON_PRIORITY_PENALTY
ANNUAL_YEAR = 365
# "רק לבעלי פטור" (3.7.0): a reserve from another gaf than the performer's – only when none of his can.
PRIORITY_ONLY_CROSS_GAF_PENALTY = NON_PRIORITY_PENALTY // 10
# Above the load cap (3.2): per duty over it – above every fairness term, below an annual repeat.
LOAD_CAP_PENALTY = 15 * NON_PRIORITY_PENALTY


def load_cap(mean: float, settings) -> Optional[float]:
    """The most duties one may get in the cycle: his pool's mean + over, at least min (3.2)."""
    if settings.load_cap_over <= 0:
        return None
    return max(mean + settings.load_cap_over, settings.load_cap_min)


def annual_recent(problem, sid: str, day) -> bool:
    """Did he do an annual task within the year before this day (before the run)?"""
    last = problem.annual_last.get(sid)
    return last is not None and 0 <= (day - last).days < ANNUAL_YEAR


@dataclass
class Prepared:
    """Everything derived from the problem before building the model."""

    eligible: dict[str, list[str]]  # slot_id -> soldier ids
    reasons: dict[str, dict[str, int]]  # slot_id -> reason -> count
    pts: dict[tuple[str, str], int]  # (soldier, slot) -> scaled normalized points
    raw: dict[str, float]  # slot_id -> raw points
    wk_units: dict[str, int]  # slot_id -> weekend/holiday units
    warnings: list[str]
    # (soldier, slot): eligible for a qualifying duty, but without priority
    non_priority: set[tuple[str, str]] = None  # type: ignore[assignment]


def prepare(problem: Problem) -> Prepared:
    idx = EligibilityIndex(problem)
    holidays = set(problem.holidays)
    settings = problem.settings
    tasks = idx.tasks
    soldiers = {s.id: s for s in problem.soldiers}
    fixed_by_slot = defaultdict(list)
    for f in problem.fixed:
        fixed_by_slot[f.slot_id].append(f)

    eligible, reasons, pts, raw, wk = {}, {}, {}, {}, {}
    non_priority: set[tuple[str, str]] = set()
    warnings: list[str] = []
    for slot in problem.slots:
        task = tasks[slot.task_type_id]
        surprise = settings.surprise_multiplier if slot.is_surprise else 1.0
        if slot.is_penalty:
            raw[slot.id] = 0.0
        elif slot.fixed_points is not None:
            raw[slot.id] = float(slot.fixed_points)  # a special call-up: its own points, nothing multiplies them
        else:
            raw[slot.id] = surprise * raw_points(task, slot.starts_at, slot.ends_at, settings, holidays)
        wk[slot.id] = 0 if slot.is_penalty else weekend_units(slot.starts_at, slot.ends_at, settings, holidays)
        ok, why = [], defaultdict(int)
        for s in problem.soldiers:
            r = idx.check(s, slot)
            if r:
                for code in r:
                    why[code] += 1
            else:
                ok.append(s.id)
        # A fixed assignment is kept even if the soldier is no longer eligible – with a warning.
        for f in fixed_by_slot.get(slot.id, ()):
            if f.soldier_id not in soldiers:
                warnings.append(f"שיבוץ קבוע במשבצת {slot.id} לעובד לא מוכר {f.soldier_id} – הושמט")
                continue
            if f.soldier_id not in ok:
                r = idx.check(soldiers[f.soldier_id], slot)
                warnings.append(f"שיבוץ קבוע במשבצת {slot.id} לעובד {f.soldier_id} מפר: {', '.join(r)}")
                ok.append(f.soldier_id)
        if slot.is_penalty and slot.penalty_soldier_id:
            r = [c for c in _personal_conflicts(idx, soldiers.get(slot.penalty_soldier_id), slot)]
            if r:
                warnings.append(f"משבצת קנס {slot.id} מתנגשת אצל {slot.penalty_soldier_id}: {', '.join(r)}")
        eligible[slot.id] = ok
        reasons[slot.id] = dict(why)
        if tasks[slot.task_type_id].qualifying_duty and not slot.is_penalty:
            non_priority.update((sid, slot.id) for sid in ok if not idx.priority(soldiers[sid], slot))
        for sid in ok:
            s = soldiers[sid]
            pts[(sid, slot.id)] = (
                0
                if slot.is_penalty
                else round(SCALE * surprise * normalized_points(s, task, slot.starts_at, slot.ends_at, settings, holidays))
            )
    return Prepared(eligible, reasons, pts, raw, wk, warnings, non_priority)


def _personal_conflicts(idx: EligibilityIndex, soldier, slot) -> list[str]:
    """For a penalty slot: check the soldier's exemptions/absences/blocks as if it were a normal slot."""
    if soldier is None:
        return ["unknown_soldier"]
    from dataclasses import replace

    probe = replace(slot, is_penalty=False)
    keep = {"exemption", "absence", "date_block", "released", "not_enlisted"}
    return [r for r in idx.check(soldier, probe) if r in keep]


def _pool_load(prep: Prepared, members: list[str], by_soldier, slots) -> float:
    """Scaled points this pool is expected to absorb in the cycle (performer roles only)."""
    member_set = set(members)
    load = 0.0
    seen = set()
    for sid in members:
        for kid in by_soldier[sid]:
            if kid in seen:
                continue
            seen.add(kid)
            elig = prep.eligible[kid]
            inside = [s for s in elig if s in member_set]
            if not inside:
                continue
            share = len(inside) / len(elig)
            load += share * slots[kid].performers_needed * sum(prep.pts[s, kid] for s in inside) / len(inside)
    return load


def availability_credits(problem: Problem, prep: Prepared) -> dict[str, tuple[int, int]]:
    """Per soldier: (credited days, scaled credit) for the days of this run's slots.

    The pool's expected load is shared among its soldiers in proportion to the days each
    is available; a credited day is worth the pool's average load per available day.
    """
    if not problem.slots:
        return {}
    first = min(k.starts_at.date() for k in problem.slots)
    last = max(k.starts_at.date() for k in problem.slots)
    span = (last - first).days + 1
    slots = {k.id: k for k in problem.slots}
    by_soldier = defaultdict(list)
    for sid, kid in prep.pts:
        by_soldier[sid].append(kid)
    members = defaultdict(list)
    for s in problem.soldiers:
        members[s.pool].append(s)
    out: dict[str, tuple[int, int]] = {}
    for pool, ss in members.items():
        days = {s.id: s.credited_days(first, last) for s in ss}
        if not any(days.values()):
            continue
        load = _pool_load(prep, [s.id for s in ss if s.id in by_soldier], by_soldier, slots)
        available = sum(span - d for d in days.values())
        rate = load / available if available > 0 else 0.0
        for s in ss:
            if days[s.id]:
                out[s.id] = (days[s.id], round(rate * days[s.id]))
    return out


# Duty count (2.87): no cost within this many duties of the target; each band beyond costs more.
COUNT_FREE = 1
COUNT_BANDS = 3


def counted(slot) -> bool:
    """A duty that counts in the duty count: a performer duty that is not a penalty."""
    return not slot.is_penalty


def _pool_count(prep: Prepared, members: list[str], by_soldier, slots) -> float:
    """Counted duties this pool is expected to take in the run (as _pool_load, in duties)."""
    member_set = set(members)
    n = 0.0
    seen = set()
    for sid in members:
        for kid in by_soldier[sid]:
            if kid in seen or not counted(slots[kid]):
                continue
            seen.add(kid)
            elig = prep.eligible[kid]
            inside = sum(1 for s in elig if s in member_set)
            n += slots[kid].performers_needed * inside / len(elig)
    return n


def type_shares(problem: Problem, prep: Prepared) -> dict[str, dict[str, float]]:
    """Per soldier: each task type's share of the duties open to him (2.88) – how many duties of the
    type each eligible soldier would get if they were shared evenly, as a fraction of his total."""
    per = defaultdict(lambda: defaultdict(float))
    for k in problem.slots:
        if not counted(k) or not prep.eligible[k.id]:
            continue
        each = k.performers_needed / len(prep.eligible[k.id])
        for sid in prep.eligible[k.id]:
            per[sid][k.task_type_id] += each
    out = {}
    for sid, by_type in per.items():
        total = sum(by_type.values())
        if total > 0:
            out[sid] = {t: v / total for t, v in by_type.items()}
    return out


def _fill_seat(level: dict[str, float], costs: dict[str, float], amount: float) -> dict[str, float]:
    """One duty's seats (amount, each one at most a whole seat) shared among those who can take it so
    that they end as level as can be: the lowest take first, each seat raising him by its points."""
    lo = min(level[s] for s in costs)
    hi = max(level[s] + costs[s] for s in costs)

    def taken(lam: float) -> float:
        return sum(min(1.0, max(0.0, (lam - level[s]) / costs[s])) for s in costs)

    if taken(hi) <= amount:
        return {s: 1.0 for s in costs}
    a, b = lo, hi
    for _ in range(40):
        mid = (a + b) / 2
        if taken(mid) < amount:
            a = mid
        else:
            b = mid
    return {s: min(1.0, max(0.0, (b - level[s]) / costs[s])) for s in costs}


def fair_allocation(problem: Problem, prep: Prepared, credit: Optional[dict[str, tuple[int, int]]] = None
                    ) -> dict[str, dict[str, float]]:
    """Each soldier's fair share of every counted duty (3.8.0) – by who can do what.

    The duties are shared from the narrowest (fewest who can take them) to the broadest, each among
    those who can take it so that their number of duties ends as level as can be. So one of the few
    who can take a duty carries his part of it, and the broad duties then go first to the others.
    The count, not the points: one who may take only light duties is not given more of them for
    their lightness (2.87). Two things from the points stay: where each one starts – his score and
    availability credit, in duties of his pool's average weight (one behind catches up by count
    too) – and his relief factor (a duty counts 1/F for him). A duty open to more than one pool is
    shared between them by how many of each can take it, as the pool's count (_pool_count).
    Returns soldier -> slot -> fraction of a seat."""
    if credit is None:
        credit = availability_credits(problem, prep)
    soldiers = {s.id: s for s in problem.soldiers}
    slots = {k.id: k for k in problem.slots}
    by_soldier = defaultdict(list)
    for sid, kid in prep.pts:
        by_soldier[sid].append(kid)
    pools = defaultdict(list)
    for s in problem.soldiers:
        pools[s.pool].append(s.id)
    level: dict[str, float] = {}
    for members in pools.values():
        active = [sid for sid in members if by_soldier[sid]]
        n = _pool_count(prep, active, by_soldier, slots) if active else 0.0
        per_duty = (_pool_load(prep, active, by_soldier, slots) / n) if n > 0 else float(SCALE)
        for sid in members:
            s = soldiers[sid]
            base = max(0, round(SCALE * s.baseline_score)) + credit.get(sid, (0, 0))[1]
            level[sid] = base / max(per_duty, 1.0)
    alloc: dict[str, dict[str, float]] = defaultdict(dict)
    order = sorted((k for k in problem.slots if counted(k) and prep.eligible.get(k.id)),
                   key=lambda k: (len(prep.eligible[k.id]), k.starts_at, k.id))
    for k in order:
        elig = prep.eligible[k.id]
        by_pool = defaultdict(list)
        for sid in elig:
            by_pool[soldiers[sid].pool].append(sid)
        day = k.starts_at.date()
        for mem in by_pool.values():
            amount = k.performers_needed * len(mem) / len(elig)
            costs = {sid: 1.0 / max(0.1, soldiers[sid].factor_on(day)) for sid in mem}
            for sid, v in _fill_seat(level, costs, amount).items():
                if v > 1e-9:
                    alloc[sid][k.id] = alloc[sid].get(k.id, 0.0) + v
                    level[sid] += v * costs[sid]
    return alloc


def need_shares(problem: Problem, prep: Prepared, credit: Optional[dict[str, tuple[int, int]]] = None,
                alloc: Optional[dict[str, dict[str, float]]] = None) -> dict[str, float]:
    """Each soldier's weight in his pool's duty count: since 3.8.0 his fair number of duties
    (fair_allocation) – the duties he can do, shared by who can do them and how far behind each is.
    Before, it was the points he needed alone, as though any duty could go to anyone in the pool: one
    of the few who can take a narrow duty got a target well under what he must carry."""
    if alloc is None:
        alloc = fair_allocation(problem, prep, credit)
    return {s.id: sum(alloc.get(s.id, {}).values()) for s in problem.soldiers if s.id in alloc}


def need_shares_by_points(problem: Problem, prep: Prepared, credit: Optional[dict[str, tuple[int, int]]] = None) -> dict[str, float]:
    """Each soldier's weight in his pool's duty count (2.87): the points he needs to reach the pool's
    level (his score already includes the credit for days out), times his load-relief factor (each
    of his duties counts 1/F). So one who is behind still catches up by count too, and one who can
    take only light duties is not given more of them than his share."""
    if credit is None:
        credit = availability_credits(problem, prep)
    slots = {k.id: k for k in problem.slots}
    by_soldier = defaultdict(list)
    for sid, kid in prep.pts:
        by_soldier[sid].append(kid)
    days = [problem.cycle_start + timedelta(days=i) for i in range((problem.cycle_end - problem.cycle_start).days + 1)] or [problem.cycle_start]
    pools = defaultdict(list)
    for s in problem.soldiers:
        if s.id in by_soldier:
            pools[s.pool].append(s)
    out = {}
    for ss in pools.values():
        members = [s.id for s in ss]
        base = {s.id: max(0, round(SCALE * s.baseline_score)) + credit.get(s.id, (0, 0))[1] for s in ss}
        bound = {sid: base[sid] + sum(prep.pts[sid, kid] for kid in by_soldier[sid]) for sid in members}
        level = _water(base, bound, _pool_load(prep, members, by_soldier, slots))
        for s in ss:
            relief = sum(s.factor_on(d) for d in days) / len(days)
            out[s.id] = max(0.0, (min(level, bound[s.id]) - base[s.id]) / SCALE * relief)
    return out


def cycle_goals(problem: Problem, prep: Prepared, share: dict[str, float]) -> dict[str, float]:
    """Each soldier's duty-count goal for the whole problem (2.88): his share of his pool's
    estimated number of duties. Used by the rolling solve, whose months see only a part."""
    slots = {k.id: k for k in problem.slots}
    by_soldier = defaultdict(list)
    for sid, kid in prep.pts:
        by_soldier[sid].append(kid)
    pools = defaultdict(list)
    for s in problem.soldiers:
        if s.id in by_soldier:
            pools[s.pool].append(s.id)
    out = {}
    for members in pools.values():
        total = sum(share.get(sid, 0.0) for sid in members)
        if total <= 0:
            continue
        n = _pool_count(prep, members, by_soldier, slots)
        for sid in members:
            out[sid] = share.get(sid, 0.0) * n / total
    return out


def count_penalty(count: float, target: float) -> float:
    """The duty-count cost of a soldier, in "bands" – 0 within ±1 of the target (as the model)."""
    d = abs(count - target)
    return sum(max(0.0, d - k) for k in range(COUNT_FREE, COUNT_FREE + COUNT_BANDS))


def _water(base: dict[str, int], bound: dict[str, int], pool_load: float) -> float:
    """The level the pool's load would reach if spread perfectly from the bottom up, each soldier
    holding no more than he can (his bound) – one who can take little does not hold the level down."""
    lo, top = min(base.values()), max(bound.values())

    def absorbed(level: float) -> float:
        return sum(min(max(level - base[s], 0.0), bound[s] - base[s]) for s in base)

    if absorbed(top) <= pool_load:
        return float(top)
    a, b = float(lo), float(top)
    for _ in range(60):
        mid = (a + b) / 2
        if absorbed(mid) < pool_load:
            a = mid
        else:
            b = mid
    return b


def _thresholds(base: dict[str, int], bound: dict[str, int], pool_load: float, step: int = SCALE) -> range:
    """Staircase thresholds covering the scores the pool can realistically reach.

    Above the last threshold every soldier costs the same per point, so the balance among them is
    lost – the range runs well past the expected level (2.82.1: it ended 8 points above a level
    that ignored who can hardly take part, and the real level could be above it)."""
    lo = min(base.values())
    water = _water(base, bound, pool_load)
    margin = max(8 * step, round(0.1 * (water - lo)))
    hi = min(max(bound.values()), int(water) + margin)
    start = (lo // step) * step
    return range(start, hi + step, step)


def _rest_minutes(min_rest_hours: int, min_gap_days: int = 0) -> int:
    """Rest after a duty in whole minutes – never 0, so duties are never back to back."""
    return int(rest_after(min_rest_hours, min_gap_days).total_seconds() // 60)


def _minutes(t: datetime, origin: datetime) -> int:
    return int((t - origin).total_seconds() // 60)


def _week_key(d: date) -> tuple[int, int]:
    """Israeli week (Sunday–Saturday)."""
    sunday = d - timedelta(days=(d.weekday() + 1) % 7)
    return sunday.isocalendar()[:2]


def _sunday(d: date) -> date:
    """The Sunday that opens the Israeli week of a day."""
    return d - timedelta(days=(d.weekday() + 1) % 7)


def _weekend_key(d: date) -> date:
    """The Friday that opens the weekend a day belongs to."""
    return d - timedelta(days=(d.weekday() - 4) % 7)


# Rule families a diagnosis run may switch off, one at a time, to tell which one blocks.
RELAXABLE = ("fixed", "overlap", "cap", "gaf", "penalty", "tash")

DIAGNOSIS = {
    "fixed": "השיבוצים הקבועים (המפורסמים) לא מתיישבים זה עם זה או עם הגדרות התורנות.",
    "overlap": "כלל החפיפה והמנוחה חוסם: יש עובד ששיבוציו הקבועים לא משאירים מקום.",
    "cap": "התקרה החודשית חוסמת: שיבוצים קבועים כבר מעבר לתקרה.",
    "gaf": "כלל העתודה מאותה המסגרת (בחובה) חוסם.",
    "penalty": "תורנות עונש קבועה מתנגשת בשיבוץ אחר.",
    "tash": "מגבלת הלילות של בעלי הת\"ש חוסמת: שיבוצים קבועים כבר מעבר לה.",
}


def diagnose(problem: Problem) -> str:
    """Which rule family makes the model infeasible: solve again with one family off at a time."""
    quick = replace(problem, settings=replace(problem.settings, time_limit_seconds=min(20, problem.settings.time_limit_seconds)))
    for fam in RELAXABLE:
        if solve(quick, relax=frozenset({fam})).status in ("OPTIMAL", "FEASIBLE"):
            return DIAGNOSIS[fam]
    return "לא נמצא כלל אחד שחוסם; כנראה שילוב של כמה כללים או נתון חסר."


@dataclass
class Anomalies:
    """The board's amber anomalies over the whole cycle (2.99), for solve_best's last stage.

    floor None: minimize them alone, lexicographically (balance gaps, duty count off its target,
    heavy weekends, weekends in two weeks in a row) – with a proven optimum this is the fewest any
    schedule can have. floor (gaps, off, heavy, consecutive): a cap on each, the normal objective inside.
    Staffing is never traded: at most max_unfilled_* open places, as the schedule the stage improves.
    The solve writes outcome: status, the three counts, and whether the minimum is proven."""
    targets: dict[str, float]
    max_unfilled_p: int
    max_unfilled_r: int
    floor: Optional[tuple[int, int, int, int]] = None
    outcome: dict = field(default_factory=dict)


def solve(
    problem: Problem,
    log: bool = False,
    relax: frozenset[str] = frozenset(),
    on_solution=None,
    hint: Optional[set[tuple[str, str, str]]] = None,
    anomalies: Optional[Anomalies] = None,
) -> Solution:
    """Solves the problem. Published (fixed) assignments are facts: they count toward load, take
    the soldier's time and fill the slot's needs, but never make the run infeasible on their own.
    On a failure all the same, the solution carries a diagnosis (unless this already is one).
    on_solution(staffed_slots, found) is called on each better solution while solving: how many of
    this problem's slots have all their performers, and how many solutions were found so far.
    hint: a schedule to start from ((soldier, slot, role) triples) instead of the greedy one."""
    from ortools.sat.python import cp_model  # imported lazily so the rest works without OR-Tools

    t0 = _time.time()
    prep = prepare(problem)
    settings = problem.settings
    w = settings.weights
    soldiers = {s.id: s for s in problem.soldiers}
    tasks = {t.id: t for t in problem.task_types}
    slots = {k.id: k for k in problem.slots}
    origin = datetime.combine(problem.cycle_start, datetime.min.time()) - timedelta(days=7)

    m = cp_model.CpModel()
    x: dict[tuple[str, str], cp_model.IntVar] = {}
    r: dict[tuple[str, str], cp_model.IntVar] = {}
    unfilled_p: dict[str, cp_model.IntVar] = {}
    unfilled_r: dict[str, cp_model.IntVar] = {}

    fixed = {(f.soldier_id, f.slot_id): f.role for f in problem.fixed if f.soldier_id in soldiers}
    if "fixed" in relax:
        fixed = {}
    # a penalty slot's soldier is a fact too
    if "penalty" not in relax:
        for k in problem.slots:
            if k.is_penalty and k.penalty_soldier_id and k.penalty_soldier_id in soldiers:
                fixed.setdefault((k.penalty_soldier_id, k.id), ROLE_PERFORMER)

    # Published people per slot and role: those the model can hold as a variable, and those it
    # cannot (no longer eligible, no reserve role on the slot) – the latter still fill the need.
    fixed_in = defaultdict(int)
    fixed_out = defaultdict(int)

    for k in problem.slots:
        elig = prep.eligible[k.id]
        for sid in elig:
            x[sid, k.id] = m.NewBoolVar(f"x_{sid}_{k.id}")
            if k.reserves_needed > 0 and not k.is_penalty:
                r[sid, k.id] = m.NewBoolVar(f"r_{sid}_{k.id}")
                m.Add(x[sid, k.id] + r[sid, k.id] <= 1)
    for (sid, kid), role in fixed.items():
        if kid not in slots:
            continue
        holder = x if role == ROLE_PERFORMER else r
        if (sid, kid) in holder:
            m.Add(holder[sid, kid] == 1)
            fixed_in[kid, role] += 1
        else:
            fixed_out[kid, role] += 1
            prep.warnings.append(f"שיבוץ קבוע של {sid} במשבצת {kid} לא נכנס לחישוב (לא כשיר או אין תפקיד כזה) – נחשב כמאויש")

    # Coverage: published people fill the need first; more published than needed is a fact,
    # not a failure (e.g. a reserve activated mid-duty next to the performer who did part of it).
    for k in problem.slots:
        elig = prep.eligible[k.id]
        need = max(k.performers_needed, fixed_in[k.id, ROLE_PERFORMER] + fixed_out[k.id, ROLE_PERFORMER])
        unfilled_p[k.id] = m.NewIntVar(0, k.performers_needed, f"up_{k.id}")
        m.Add(sum(x[sid, k.id] for sid in elig) + unfilled_p[k.id] == need - fixed_out[k.id, ROLE_PERFORMER])
        if k.reserves_needed > 0 and not k.is_penalty:
            need_r = max(k.reserves_needed, fixed_in[k.id, ROLE_RESERVE] + fixed_out[k.id, ROLE_RESERVE])
            unfilled_r[k.id] = m.NewIntVar(0, k.reserves_needed, f"ur_{k.id}")
            m.Add(sum(r[sid, k.id] for sid in elig) + unfilled_r[k.id] == need_r - fixed_out[k.id, ROLE_RESERVE])

    # Rest and no overlap, per soldier.
    by_soldier = defaultdict(list)
    for (sid, kid) in x:
        by_soldier[sid].append(kid)

    def window(kid: str) -> tuple[int, int]:
        k = slots[kid]
        return _minutes(k.starts_at, origin), _minutes(k.ends_at, origin) + _rest_minutes(tasks[k.task_type_id].min_rest_hours, problem.settings.min_gap_days)

    def overlaps(a: str, b: str) -> bool:
        (s1, e1), (s2, e2) = window(a), window(b)
        return s1 < e2 and s2 < e1

    # Published facts (fixed) may already break rest/overlap between themselves – e.g. a reserve
    # activated next to another duty. They are kept as given (with a warning) instead of making the
    # run infeasible; new choices still may not touch their time.
    fixed_by_soldier = defaultdict(list)
    for (sid, kid) in fixed:
        if (sid, kid) in x:
            fixed_by_soldier[sid].append(kid)
    clash: dict[str, set[str]] = defaultdict(set)
    for sid, fk in fixed_by_soldier.items():
        for i, a in enumerate(fk):
            for b in fk[i + 1 :]:
                if overlaps(a, b):
                    clash[sid] |= {a, b}
                    prep.warnings.append(f"שיבוצים מפורסמים של {sid} במשבצות {a} ו-{b} חופפים או בלי מנוחה – נשמרו כמו שהם")

    present: dict[tuple[str, str], object] = {}
    for sid, kids in by_soldier.items():
        intervals = []
        for kid in kids:
            k = slots[kid]
            if (sid, kid) in r:
                y = m.NewBoolVar(f"y_{sid}_{kid}")
                m.Add(y == x[sid, kid] + r[sid, kid])
            else:
                y = x[sid, kid]
            present[sid, kid] = y
            if kid in clash[sid]:
                continue  # a fixed fact in conflict: kept out of the no-overlap set
            if clash[sid] and (sid, kid) not in fixed and any(overlaps(kid, c) for c in clash[sid]):
                m.Add(y == 0)  # nothing new on top of those facts
                continue
            start = _minutes(k.starts_at, origin)
            end = _minutes(k.ends_at, origin) + _rest_minutes(tasks[k.task_type_id].min_rest_hours, problem.settings.min_gap_days)
            intervals.append(m.NewOptionalIntervalVar(start, end - start, end, y, f"i_{sid}_{kid}"))
        if len(intervals) > 1:
            if "overlap" not in relax:
                m.AddNoOverlap(intervals)

    # Reserve from the performer's gaf: hard for mandatory reserves, soft for career reserves.
    cross_gaf_terms = []
    strict_cross_gaf = []
    for k in problem.slots:
        if k.id not in unfilled_r:
            continue
        elig = prep.eligible[k.id]
        gafs = defaultdict(list)
        for sid in elig:
            gafs[soldiers[sid].gaf_id].append(sid)
        z = {}
        for g, members in gafs.items():
            z[g] = m.NewBoolVar(f"z_{k.id}_{g}")
            for sid in members:
                m.Add(z[g] >= x[sid, k.id])
            m.Add(z[g] <= sum(x[sid, k.id] for sid in members))
        for sid in elig:
            g = soldiers[sid].gaf_id
            if fixed.get((sid, k.id)) == ROLE_RESERVE:
                continue  # a published reserve stays, whatever the gaf
            if problem.priority_only(k):
                # "רק לבעלי פטור" (3.7.0): from the performer's gaf when one can – else another gaf,
                # above every fairness term, below leaving the reserve empty
                c = m.NewBoolVar(f"cg_{sid}_{k.id}")
                m.Add(c >= r[sid, k.id] - z[g])
                strict_cross_gaf.append(c)
            elif soldiers[sid].service_type == SERVICE_MANDATORY and "gaf" not in relax:
                m.Add(r[sid, k.id] <= z[g])
            else:
                c = m.NewBoolVar(f"cg_{sid}_{k.id}")
                m.Add(c >= r[sid, k.id] - z[g])
                cross_gaf_terms.append((sid, c))

    # Monthly cap.
    if settings.duty_cap_per_month:
        per_month = defaultdict(list)
        for (sid, kid), v in x.items():
            k = slots[kid]
            if not k.is_penalty:
                per_month[sid, k.starts_at.year, k.starts_at.month].append(v)
        fixed_month = defaultdict(int)
        for (sid, kid), role in fixed.items():
            k = slots.get(kid)
            if k is not None and role == ROLE_PERFORMER and not k.is_penalty and (sid, kid) in x:
                fixed_month[sid, k.starts_at.year, k.starts_at.month] += 1
        for key, vars_ in per_month.items():
            # published duties already over the cap are facts: no new duty that month, but no failure
            if "cap" not in relax:
                m.Add(sum(vars_) <= max(settings.duty_cap_per_month, fixed_month[key]))

    # הת"ש 3–6: at most 7 − level nights on base a week (ת"ש 7 is already out of every night).
    if "tash" not in relax:
        tash_terms = defaultdict(list)
        tash_fixed = defaultdict(int)
        for (sid, kid), v in x.items():
            limit = max_base_nights(soldiers[sid])
            if not limit:
                continue
            k = slots[kid]
            for wk, n in nights_by_week(base_nights(k, tasks[k.task_type_id], settings)).items():
                tash_terms[sid, wk].append(n * v)
                if fixed.get((sid, kid)) == ROLE_PERFORMER:
                    tash_fixed[sid, wk] += n
        for (sid, wk), terms in tash_terms.items():
            # published duties already over the limit are facts: nothing new that week
            m.Add(sum(terms) <= max(max_base_nights(soldiers[sid]), tash_fixed[sid, wk]))

    # ---- fairness, per pool ---------------------------------------------------
    pools = defaultdict(list)
    for s in problem.soldiers:
        if s.id in by_soldier:  # only soldiers who can take part in this cycle are balanced
            pools[s.pool].append(s.id)
    credit = availability_credits(problem, prep)

    objective = []
    objective += [UNFILLED_PERFORMER_PENALTY * v for v in unfilled_p.values()]
    objective += [UNFILLED_RESERVE_PENALTY * v for v in unfilled_r.values()]

    def coef(weight: float, mult: float = 1) -> int:
        """Integer objective coefficient (weights keep one decimal of precision)."""
        return int(round(weight * 10 * mult))

    # Each soldier's average load-relief factor over the cycle, in tenths (1.0 → 10, כונן 0.7 → 7).
    cycle_days = [problem.cycle_start + timedelta(days=i) for i in range((problem.cycle_end - problem.cycle_start).days + 1)] or [problem.cycle_start]
    relief_weight = {
        s.id: max(1, round(10 * sum(s.factor_on(d) for d in cycle_days) / len(cycle_days))) for s in problem.soldiers
    }
    pool_of = {}
    expected = {}
    count_pools = []
    need = need_shares(problem, prep, credit) if w.duty_count else {}
    for pool, members in pools.items():
        n = len(members)
        for sid in members:
            pool_of[sid] = (pool, n)
        base = {sid: max(0, round(SCALE * soldiers[sid].baseline_score)) + credit.get(sid, (0, 0))[1] for sid in members}
        bound = {sid: base[sid] + sum(prep.pts[sid, kid] for kid in by_soldier[sid]) for sid in members}
        hi_bound = max(bound.values())
        for sid in members:
            e = m.NewIntVar(base[sid], bound[sid], f"E_{sid}")
            m.Add(e == base[sid] + sum(prep.pts[sid, kid] * x[sid, kid] for kid in by_soldier[sid]))
            expected[sid] = e
        e_max = m.NewIntVar(0, hi_bound, f"Emax_{pool}")
        for sid in members:
            m.Add(e_max >= expected[sid])
        objective.append(coef(w.max_score) * e_max)

        # Spread: a convex staircase cost Σ_j max(0, E_s − t_j) over thresholds one point apart.
        # Its slope grows with the score, so each extra point costs more for a soldier who is
        # already high – the solver fills from the bottom up ("water filling") without needing
        # the pool mean as a variable, which keeps the model light.
        thresholds = _thresholds(base, bound, _pool_load(prep, members, by_soldier, slots))
        for sid in members:
            # A load-relief role (כונן ×0.7) makes each of his duties raise E by 1/F: weighing his
            # staircase by F keeps the cost per duty-point the same as anyone's, so the balance aims at
            # an equal E – without it he stayed below the level with no duties at all (2.83.2).
            rw = relief_weight[sid]
            steps_below = 0
            for t in thresholds:
                if t <= base[sid]:
                    steps_below += 1  # max(0, E − t) = E − t: a linear term on E
                elif t < bound[sid]:
                    over = m.NewIntVar(0, bound[sid] - t, f"o_{sid}_{t}")
                    m.Add(over >= expected[sid] - t)
                    objective.append(coef(w.deviation, rw / 10) * over)
            if steps_below:
                objective.append(coef(w.deviation, rw / 10) * steps_below * expected[sid])

        # Weekend/holiday units and reserve roles: minimize the maximum in the pool.
        wk_max = m.NewIntVar(0, 10_000, f"WKmax_{pool}")
        res_max = m.NewIntVar(0, 10_000, f"RESmax_{pool}")
        for sid in members:
            s = soldiers[sid]
            m.Add(
                wk_max
                >= s.baseline_weekends + sum(prep.wk_units[kid] * x[sid, kid] for kid in by_soldier[sid] if prep.wk_units[kid])
            )
            m.Add(res_max >= s.baseline_reserves + sum(r[sid, kid] for kid in by_soldier[sid] if (sid, kid) in r))
        objective.append(coef(w.weekend * SCALE) * wk_max)
        objective.append(coef(w.reserve * SCALE) * res_max)

        # Duty count (2.87): beside the points, the number of duties. Each soldier's target is his
        # share of the pool's duties (need_shares: the points he needs, by his relief factor) on top
        # of the target of earlier months. Within ±1 it costs nothing; beyond, each duty costs as
        # much as a point on the pool's highest score, more for each further one. So the points are
        # balanced with heavier duties where they can be, and one who can do only light duties isn't
        # given many more of them. The pool's number of duties is estimated up front (as its load),
        # which keeps the target a constant and the model linear.
        if w.duty_count:
            if any(soldiers[sid].duty_share is not None for sid in members):
                a = {sid: max(0.0, soldiers[sid].duty_share or 0.0) for sid in members}
            else:
                a = {sid: need.get(sid, 0.0) for sid in members}
            total_a = sum(a.values())
            n_new = {sid: [x[sid, kid] for kid in by_soldier[sid] if counted(slots[kid])] for sid in members}
            t_est = _pool_count(prep, members, by_soldier, slots)
            if total_a > 0 and t_est > 0:
                per = coef(w.duty_count * SCALE / 100)  # per hundredth of a duty
                for sid in members:
                    s = soldiers[sid]
                    tgt = round(100 * (s.cycle_duty_target + a[sid] * t_est / total_a))
                    # never aimed above the load cap (3.2): the rest of his gap waits for the next cycles
                    cap = load_cap((sum(soldiers[x_].cycle_duties for x_ in members) + t_est) / len(members), settings)
                    if cap is not None:
                        tgt = min(tgt, round(100 * cap))
                    top = 100 * (s.cycle_duties + len(n_new[sid])) + abs(tgt)
                    d = 100 * (s.cycle_duties + sum(n_new[sid])) - tgt
                    for band in range(COUNT_FREE, COUNT_FREE + COUNT_BANDS):
                        if max(100 * (s.cycle_duties + len(n_new[sid])) - tgt, tgt - 100 * s.cycle_duties) <= 100 * band:
                            break  # can't be that far off
                        o = m.NewIntVar(0, top, f"cb_{sid}_{band}")
                        m.Add(o >= d - 100 * band)
                        m.Add(o >= -d - 100 * band)
                        objective.append(per * o)
                count_pools.append((members, a, total_a, n_new))

    # Spread: consecutive weekends and several duties in one week.
    for sid, kids in by_soldier.items():
        if sid not in pool_of:
            continue
        _, n = pool_of[sid]
        weekends = defaultdict(list)
        weeks = defaultdict(list)
        by_sunday = defaultdict(list)  # performer duties per week, keyed by the week's Sunday
        any_sunday = defaultdict(list)  # performer or reserve
        for kid in kids:
            k = slots[kid]
            if k.is_penalty:
                continue
            weeks[_week_key(k.starts_at.date())].append(x[sid, kid])
            sun = _sunday(k.starts_at.date())
            by_sunday[sun].append(x[sid, kid])
            any_sunday[sun].append(x[sid, kid])
            if (sid, kid) in r:
                any_sunday[sun].append(r[sid, kid])
            if prep.wk_units[kid]:
                weekends[_weekend_key(k.starts_at.date())].append(x[sid, kid])
        on = {}
        for fri, vars_ in weekends.items():
            on[fri] = m.NewBoolVar(f"wk_{sid}_{fri}")
            m.AddMaxEquality(on[fri], vars_)
        for fri in on:
            nxt = fri + timedelta(days=7)
            if nxt in on:
                b = m.NewBoolVar(f"cw_{sid}_{fri}")
                m.Add(b >= on[fri] + on[nxt] - 1)
                objective.append(coef(w.consecutive_weekends * SCALE) * b)
        # Two weeks in a row: spread a soldier's duties out as far as the balance allows.
        for weight, groups, tag in ((w.consecutive_weeks, by_sunday, "cp"), (w.consecutive_weeks_reserve, any_sunday, "ca")):
            if not weight:
                continue
            onw = {}
            for sun, vars_ in groups.items():
                onw[sun] = m.NewBoolVar(f"{tag}on_{sid}_{sun}")
                m.AddMaxEquality(onw[sun], vars_)
            for sun in onw:
                nxt = sun + timedelta(days=7)
                if nxt in onw:
                    b = m.NewBoolVar(f"{tag}_{sid}_{sun}")
                    m.Add(b >= onw[sun] + onw[nxt] - 1)
                    objective.append(coef(weight * SCALE) * b)
        for key, vars_ in weeks.items():
            if len(vars_) > 1:
                ex = m.NewIntVar(0, len(vars_), f"wx_{sid}_{key[0]}_{key[1]}")
                m.Add(ex >= sum(vars_) - 1)
                objective.append(coef(w.same_week * SCALE) * ex)
    for sid, c in cross_gaf_terms:
        n = pool_of.get(sid, ("", 1))[1]
        objective.append(coef(w.cross_gaf_reserve * SCALE) * c)
    # "ת"ש 7" slots: prefer soldiers who must be home nightly; anyone else costs a penalty.
    for k in problem.slots:
        if not k.prefer_home_nightly:
            continue
        for sid in prep.eligible[k.id]:
            if not soldiers[sid].home_nightly:
                objective.append(coef(w.home_nightly_preference * SCALE) * x[sid, k.id])
                if (sid, k.id) in r:
                    objective.append(coef(w.home_nightly_preference * SCALE) * r[sid, k.id])

    # "רק לבעלי פטור": a reserve from another gaf only when none of the performer's can.
    for c in strict_cross_gaf:
        objective.append(PRIORITY_ONLY_CROSS_GAF_PENALTY * c)

    # Qualifying duty: to one without priority only when no one with priority can take it.
    for sid, kid in prep.non_priority or ():
        if (sid, kid) in x:
            objective.append(NON_PRIORITY_PENALTY * x[sid, kid])
        if (sid, kid) in r:
            objective.append(NON_PRIORITY_PENALTY // 10 * r[sid, kid])

    # Holiday eves (2.98: a hard rule): one a year – at most one eve duty in the cycle, as performer
    # or reserve (a reserve counts as if activated); one who did an eve in the year before is not
    # eligible for any (eligibility). Fixed rows (published, manual) are kept as they are.
    holidays_set = problem.eve_days()  # holiday eves only (2.81)
    holiday_slots = [k for k in problem.slots if not k.is_penalty and is_holiday_slot(k, holidays_set)]
    fixed_keys = {(f.soldier_id, f.slot_id) for f in problem.fixed}
    if holiday_slots:
        for s in problem.soldiers:
            vs = [v for k in holiday_slots for v in (x.get((s.id, k.id)), r.get((s.id, k.id))) if v is not None]
            held = sum(1 for k in holiday_slots if (s.id, k.id) in fixed_keys)
            if len(vs) > 1 and not held:
                m.Add(sum(vs) <= 1)

    # Annual tasks (3.1): not twice within a year – a soft rule above every fairness term, broken
    # only when no one else fits – and among the rest, whoever did one longest ago (or never) first.
    annual = [k for k in problem.slots if k.id in set(problem.annual_slots) and not k.is_penalty]
    annual_rep = []  # the repeats – ranked above the anomalies by the anomaly stage too
    if annual:
        for s in problem.soldiers:
            mine = [(k, x[s.id, k.id]) for k in annual if (s.id, k.id) in x]
            if not mine:
                continue
            for k, v in mine:
                day = k.starts_at.date()
                if annual_recent(problem, s.id, day):
                    annual_rep.append(v)
                else:
                    last = problem.annual_last.get(s.id)
                    # 0 for never or two years ago and more, up to 10 just past a year
                    since = (day - last).days if last else 2 * ANNUAL_YEAR
                    lean = max(0, round(10 * (2 * ANNUAL_YEAR - since) / ANNUAL_YEAR))
                    if lean:
                        objective.append(coef(lean * SCALE) * v)
            if len(mine) > 1:  # two in the run (a cycle is shorter than a year)
                extra = m.NewIntVar(0, len(mine) - 1, f"annual_extra_{s.id}")
                m.Add(extra >= sum(v for _, v in mine) - 1)
                annual_rep.append(extra)
        objective += [ANNUAL_REPEAT_PENALTY * v for v in annual_rep]

    # The load cap (3.2): no one above his pool's mean + over (at least min) duties in the cycle –
    # one with a low score makes it up over several cycles, not all at once. Soft: only when no one
    # else can staff a slot. The mean is the pool's estimated duties (as the count targets'): a
    # constant cap keeps each soldier's bound his own – sparse and plain, which the search needs.
    load_rep = []
    load_hint = []  # (sid, excess var, his count so far, cap) – hinted from the start schedule below
    if settings.load_cap_over > 0:
        out_n = defaultdict(int)
        for (sid, kid), role in fixed.items():
            if role == ROLE_PERFORMER and kid in slots and (sid, kid) not in x and counted(slots[kid]):
                out_n[sid] += 1
        for pool, members in pools.items():
            n = len(members)
            if n < 2:
                continue
            est = (sum(soldiers[sid].cycle_duties for sid in members) + _pool_count(prep, members, by_soldier, slots)) / n
            cap = math.floor(load_cap(est, settings) + 1e-9)
            for sid in members:
                kids = [kid for kid in by_soldier[sid] if counted(slots[kid])]
                base = soldiers[sid].cycle_duties + out_n[sid]
                if base + len(kids) <= cap:
                    continue  # can't go over it
                e = m.NewIntVar(0, base + len(kids), f"load_{sid}")
                m.Add(base + sum(x[sid, kid] for kid in kids) - cap <= e)
                load_rep.append(e)
                load_hint.append((sid, e, base, cap))
        objective += [LOAD_CAP_PENALTY * v for v in load_rep]

    stage = _anomaly_terms(m, anomalies, problem, prep, x, fixed, pools, by_soldier, slots, unfilled_p, unfilled_r, expected) if anomalies else None
    if stage is not None and anomalies.floor is None:
        objective = [stage["objective"]] + [stage["top"] * v for v in annual_rep + load_rep]
    m.Minimize(sum(objective))

    # Start from a full, valid greedy schedule.
    from .greedy import greedy

    start = set(hint) if hint is not None else set(greedy(problem, prep))
    for key, v in x.items():
        m.AddHint(v, int((key[0], key[1], ROLE_PERFORMER) in start))
    for key, v in r.items():
        m.AddHint(v, int((key[0], key[1], ROLE_RESERVE) in start))
    # the load cap's excess, as the start schedule sets it (3.2)
    if load_hint:
        given = defaultdict(int)
        for sid, kid, role in start:
            if role == ROLE_PERFORMER and (sid, kid) in x and counted(slots[kid]):
                given[sid] += 1
        for sid, e, base, cap in load_hint:
            m.AddHint(e, max(0, base + given[sid] - cap))
    if anomalies is not None and hint is not None:
        _complete_hint(m, settings)

    solver = cp_model.CpSolver()
    solver.parameters.max_time_in_seconds = settings.time_limit_seconds
    solver.parameters.num_search_workers = max(1, min(settings.workers, os.cpu_count() or 1))
    solver.parameters.random_seed = settings.random_seed
    solver.parameters.log_search_progress = log
    if on_solution is not None:

        class _Progress(cp_model.CpSolverSolutionCallback):
            def __init__(self) -> None:
                super().__init__()
                self.found = 0

            def on_solution_callback(self) -> None:
                self.found += 1
                staffed = sum(1 for v in unfilled_p.values() if self.Value(v) == 0)
                try:
                    on_solution(staffed, self.found)
                except Exception:  # progress must never stop the solve
                    pass

        status = solver.Solve(m, _Progress())
    else:
        status = solver.Solve(m)
    status_name = solver.StatusName(status)

    sol = Solution(
        cycle_id=problem.cycle_id,
        status=status_name,
        objective=solver.ObjectiveValue() if status in (cp_model.OPTIMAL, cp_model.FEASIBLE) else None,
        wall_time_seconds=round(_time.time() - t0, 2),
        warnings=list(prep.warnings),
    )
    if stage is not None:
        anomalies.outcome = {"status": status_name}
        if status in (cp_model.OPTIMAL, cp_model.FEASIBLE):
            counts = tuple(sum(solver.Value(v) for v in stage[k]) for k in ("outliers", "off", "heavy", "consecutive"))
            anomalies.outcome.update(counts=counts, proven=status == cp_model.OPTIMAL
                                     or solver.BestObjectiveBound() >= solver.ObjectiveValue() - 0.5)
    if status not in (cp_model.OPTIMAL, cp_model.FEASIBLE):
        if status == cp_model.INFEASIBLE and not relax and anomalies is None:
            sol.diagnosis = diagnose(problem)
        return sol

    chosen = []
    for (sid, kid), v in x.items():
        if solver.Value(v):
            chosen.append((sid, kid, ROLE_PERFORMER))
    for (sid, kid), v in r.items():
        if solver.Value(v):
            chosen.append((sid, kid, ROLE_RESERVE))
    credits = {sid: v / SCALE for sid, (_, v) in credit.items()}
    sol.assignments = build_assignments(problem, prep, chosen, credits)
    # Why an unfilled slot stayed empty: besides who is not eligible at all (prep.reasons), say what
    # held back the eligible ones in this solution – busy then, at the monthly cap, the gaf rule.
    mine = defaultdict(list)
    for sid, kid, role in chosen:
        mine[sid].append((kid, role))
    for k in problem.slots:
        for role, var in ((ROLE_PERFORMER, unfilled_p.get(k.id)), (ROLE_RESERVE, unfilled_r.get(k.id))):
            if var is not None and solver.Value(var) > 0:
                why = dict(prep.reasons[k.id])
                perf_gafs = {soldiers[sid].gaf_id for sid, kid, rl in chosen if kid == k.id and rl == ROLE_PERFORMER}
                for sid in prep.eligible[k.id]:
                    others = [kid for kid, _ in mine[sid] if kid != k.id]
                    if any(kid == k.id for kid, _ in mine[sid]):
                        key = "other_role"
                    elif any(overlaps(k.id, kid) for kid in others):
                        key = "busy"
                    elif role == ROLE_PERFORMER and settings.duty_cap_per_month and sum(
                        1 for kid, rl in mine[sid] if rl == ROLE_PERFORMER and not slots[kid].is_penalty
                        and (slots[kid].starts_at.year, slots[kid].starts_at.month) == (k.starts_at.year, k.starts_at.month)
                    ) >= settings.duty_cap_per_month:
                        key = "at_cap"
                    elif role == ROLE_RESERVE and soldiers[sid].service_type == SERVICE_MANDATORY and soldiers[sid].gaf_id not in perf_gafs:
                        key = "gaf_rule"
                    else:
                        continue
                    why[key] = why.get(key, 0) + 1
                sol.unfilled.append(UnfilledOut(k.id, role, solver.Value(var), len(prep.eligible[k.id]), why))
    sol.pools = pool_stats(problem, prep, chosen, credits)
    sol.credits = [CreditOut(sid, d, round(v / SCALE, 2)) for sid, (d, v) in sorted(credit.items())]
    for members, a, total_a, n_new in count_pools:
        t = sum(solver.Value(v) for vs in n_new.values() for v in vs)
        cap = load_cap((sum(soldiers[sid].cycle_duties for sid in members) + t) / len(members), settings)
        for sid in members:
            tgt = soldiers[sid].cycle_duty_target + a[sid] * t / total_a
            sol.duty_targets[sid] = round(min(tgt, cap) if cap is not None else tgt, 2)
    return sol


def _complete_hint(m, settings) -> None:
    """Turn a hint of the duties into a hint of every variable (2.99). On a whole cycle the search
    did not get from the duties alone back to the schedule they describe – it started from scratch
    and ended far worse. Solved once with the duties fixed (seconds: the rest follows), the full
    values are a start every worker takes."""
    from ortools.sat.python import cp_model

    fixed = cp_model.CpSolver()
    fixed.parameters.fix_variables_to_their_hinted_value = True
    fixed.parameters.max_time_in_seconds = max(5.0, settings.time_limit_seconds / 4)
    fixed.parameters.num_search_workers = max(1, min(settings.workers, os.cpu_count() or 1))
    if fixed.Solve(m) not in (cp_model.OPTIMAL, cp_model.FEASIBLE):
        return  # the plain hint stays
    values = [fixed.Value(m.GetIntVarFromProtoIndex(i)) for i in range(len(m.Proto().variables))]
    m.ClearHints()
    for i, v in enumerate(values):
        m.AddHint(m.GetIntVarFromProtoIndex(i), v)


def _anomaly_terms(m, a: Anomalies, problem: Problem, prep: Prepared, x, fixed, pools, by_soldier, slots, unfilled_p, unfilled_r, expected) -> dict:
    """The board's balance, count and weekend anomalies as booleans, measured as quality() does."""
    soldiers = {s.id: s for s in problem.soldiers}
    tasks = {t.id: t for t in problem.task_types}
    # Balance (quality.balance_outliers): against the peers of his pool open to the same duty
    # categories; beyond both the tolerance (% of their mean, at least half a point) and the
    # heaviest duty of those categories. In SCALE units: n·E − ΣE against n·limit.
    cat_of = {k.id: (tasks[k.task_type_id].category_id or k.task_type_id) for k in problem.slots if k.task_type_id in tasks}
    open_cats: dict[str, set] = defaultdict(set)
    heaviest: dict[str, int] = defaultdict(int)
    for (sid, kid), pts in prep.pts.items():
        if kid in cat_of:
            open_cats[sid].add(cat_of[kid])
            heaviest[cat_of[kid]] = max(heaviest[cat_of[kid]], pts)
    end = max((k.ends_at.date() for k in problem.slots), default=None)
    peers: dict[tuple, list[str]] = defaultdict(list)
    for pool, members in pools.items():
        for sid in members:
            s = soldiers[sid]
            if sid in expected and not (s.release_date and end and s.release_date < end):
                peers[pool, frozenset(open_cats[sid])].append(sid)
    pct = max(0, round(problem.settings.fairness_tolerance_pct))
    outliers = []
    for (_pool, cats), members in peers.items():
        n = len(members)
        if n < 2:
            continue
        floor_ = max(SCALE // 2, max((heaviest[c] for c in cats), default=0))
        total_e = sum(expected[sid] for sid in members)
        for sid in members:
            d = n * expected[sid] - total_e
            out, by_tol, by_duty = m.NewBoolVar(f"abo_{sid}"), m.NewBoolVar(f"abt_{sid}"), m.NewBoolVar(f"abd_{sid}")
            m.Add(100 * d <= pct * total_e).OnlyEnforceIf(by_tol)
            m.Add(-100 * d <= pct * total_e).OnlyEnforceIf(by_tol)
            m.Add(d <= n * floor_).OnlyEnforceIf(by_duty)
            m.Add(-d <= n * floor_).OnlyEnforceIf(by_duty)
            m.AddBoolOr([out, by_tol, by_duty])
            outliers.append(out)
    m.Add(sum(unfilled_p.values()) <= a.max_unfilled_p)
    if unfilled_r:
        m.Add(sum(unfilled_r.values()) <= a.max_unfilled_r)
    # a published duty the model holds no variable for (no longer eligible) still counts
    out_n = defaultdict(int)
    out_wk = defaultdict(int)
    for (sid, kid), role in fixed.items():
        if role == ROLE_PERFORMER and kid in slots and (sid, kid) not in x:
            out_n[sid] += int(counted(slots[kid]))
            out_wk[sid] += prep.wk_units.get(kid, 0)
    off, heavy, consecutive = [], [], []
    for pool, members in pools.items():
        n = len(members)
        wk = {}
        for sid in members:
            kids = by_soldier[sid]
            # duty count: more than one away from the target
            t = a.targets.get(sid)
            if t is not None and t > 0:
                count = soldiers[sid].cycle_duties + out_n[sid] + sum(x[sid, kid] for kid in kids if counted(slots[kid]))
                lo, hi = math.ceil(t - 1 - 1e-9), math.floor(t + 1 + 1e-9)
                o = m.NewBoolVar(f"aoff_{sid}")
                m.Add(count >= lo).OnlyEnforceIf(o.Not())
                m.Add(count <= hi).OnlyEnforceIf(o.Not())
                off.append(o)
            wk[sid] = out_wk[sid] + sum(prep.wk_units[kid] * x[sid, kid] for kid in kids if prep.wk_units[kid])
            # weekends in two weeks in a row (by the week's Sunday, as the board)
            on = {}
            for kid in kids:
                if prep.wk_units[kid] and not slots[kid].is_penalty:
                    on.setdefault(_sunday(slots[kid].starts_at.date()), []).append(x[sid, kid])
            wkon = {}
            for sun, vs in on.items():
                wkon[sun] = m.NewBoolVar(f"aon_{sid}_{sun}")
                m.AddMaxEquality(wkon[sun], vs)
            for sun, v in wkon.items():
                nxt = wkon.get(sun + timedelta(days=7))
                if nxt is not None:
                    c = m.NewBoolVar(f"acw_{sid}_{sun}")
                    m.Add(c >= v + nxt - 1)
                    consecutive.append(c)
        # heavy weekends: 2 or more and at least 1.5 above the pool's mean
        total = sum(wk.values())
        for sid in members:
            if not isinstance(wk[sid], int) or wk[sid] >= 2:
                h = m.NewBoolVar(f"ahv_{sid}")
                few = m.NewBoolVar(f"ahf_{sid}")
                near = m.NewBoolVar(f"ahn_{sid}")
                m.Add(wk[sid] <= 1).OnlyEnforceIf(few)
                m.Add(2 * n * wk[sid] - 2 * total <= 3 * n - 1).OnlyEnforceIf(near)
                m.AddBoolOr([h, few, near])
                heavy.append(h)
    if a.floor is not None:
        for vs, cap in zip((outliers, off, heavy, consecutive), a.floor):
            m.Add(sum(vs) <= cap)
    # lexicographic, as the board ranks them: one more balance gap outweighs any number of
    # off-target soldiers, one more of those any number of weekend anomalies
    w_h = len(consecutive) + 1
    w_o = len(heavy) * w_h + w_h
    w_b = len(off) * w_o + w_o
    return {"outliers": outliers, "off": off, "heavy": heavy, "consecutive": consecutive,
            "top": len(outliers) * w_b + w_b,  # above them all: an annual task's repeat (3.1)
            "objective": w_b * sum(outliers) + w_o * sum(off) + w_h * sum(heavy) + sum(consecutive)}


def build_assignments(
    problem: Problem, prep: Prepared, chosen: list[tuple[str, str, str]], credits: Optional[dict[str, float]] = None
) -> list[AssignmentOut]:
    """Attach points and a short explanation to every chosen assignment.

    The explanation compares the soldier's running score just before the duty
    with the running mean of the soldier's pool at that moment.
    """
    soldiers = {s.id: s for s in problem.soldiers}
    slots = {k.id: k for k in problem.slots}
    credits = credits or {}
    running = {s.id: s.baseline_score + credits.get(s.id, 0.0) for s in problem.soldiers}
    active = {sid for sid, _ in prep.pts}  # same population basis as pool_stats
    pool_members = defaultdict(list)
    for s in problem.soldiers:
        if s.id in active:
            pool_members[s.pool].append(s.id)

    out = []
    for sid, kid, role in sorted(chosen, key=lambda c: (slots[c[1]].starts_at, c[2] != ROLE_PERFORMER, c[0])):
        k = slots[kid]
        s = soldiers[sid]
        pool = pool_members[s.pool]
        avg = mean(running[p] for p in pool)
        norm = prep.pts[sid, kid] / SCALE if role == ROLE_PERFORMER else 0.0
        if k.is_penalty:
            why = "משבצת קנס שהארגון הקצה – ללא ניקוד"
        elif (sid, kid) in (prep.non_priority or ()):
            why = "משימה מזכה – אין בעל זכאות פנוי" if role == ROLE_PERFORMER else "עתודה למשימה מזכה – אין בעל זכאות פנוי"
        elif role == ROLE_PERFORMER:
            why = f"שובץ כי הניקוד שלו {running[sid]:.1f} לעומת ממוצע האוכלוסייה {avg:.1f}"
        else:
            why = f"עתודה – הניקוד שלו {running[sid]:.1f} לעומת ממוצע האוכלוסייה {avg:.1f}"
        out.append(
            AssignmentOut(
                slot_id=kid,
                soldier_id=sid,
                role=role,
                points=round(prep.raw[kid], 2) if role == ROLE_PERFORMER else 0.0,
                normalized_points=round(norm, 2),
                explanation=why,
            )
        )
        running[sid] += norm
    return out


def pool_stats(
    problem: Problem, prep: Prepared, chosen: list[tuple[str, str, str]], credits: Optional[dict[str, float]] = None
) -> list[PoolStats]:
    credits = credits or {}
    after = {s.id: s.baseline_score + credits.get(s.id, 0.0) for s in problem.soldiers}
    weekends = {s.id: s.baseline_weekends for s in problem.soldiers}
    reserves = {s.id: s.baseline_reserves for s in problem.soldiers}
    active = {sid for sid, kid in prep.pts}
    for sid, kid, role in chosen:
        if role == ROLE_PERFORMER:
            after[sid] += prep.pts[sid, kid] / SCALE
            weekends[sid] += prep.wk_units[kid]
        else:
            reserves[sid] += 1
    pools = defaultdict(list)
    for s in problem.soldiers:
        if s.id in active:
            pools[s.pool].append(s)
    stats = []
    for pool, members in sorted(pools.items()):
        a = [after[s.id] for s in members]
        stats.append(
            PoolStats(
                population=pool,
                soldiers=len(members),
                mean_before=round(mean(s.baseline_score for s in members), 2),
                mean_after=round(mean(a), 2),
                min_after=round(min(a), 2),
                max_after=round(max(a), 2),
                stdev_after=round(pstdev(a), 2),
                max_weekends=max(weekends[s.id] for s in members),
                max_reserves=max(reserves[s.id] for s in members),
            )
        )
    return stats


def solution_from(problem: Problem, chosen: list[tuple[str, str, str]], status: str = "EXTERNAL") -> Solution:
    """Build a Solution from an externally supplied assignment list (used by tests and the verifier)."""
    prep = prepare(problem)
    missing = [c for c in chosen if (c[0], c[1]) not in prep.pts]
    if missing:
        raise ValueError(f"assignments to ineligible pairs: {missing[:5]}")
    return Solution(
        cycle_id=problem.cycle_id,
        status=status,
        objective=None,
        wall_time_seconds=0.0,
        assignments=build_assignments(problem, prep, chosen),
        pools=pool_stats(problem, prep, chosen),
        warnings=prep.warnings,
    )
