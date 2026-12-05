"""How good a schedule is, the way the draft checks board measures it (2.94).

A run can make several attempts and keep the best, and never hands back something worse than the
draft it replaces – both need one yardstick. ``quality`` scores a Solution into a tuple that is
compared lexicographically: hard rules first, then staffing, then the board's balance measures.
Smaller is better; a tuple of zeros (but the last, a tiebreak) is a perfect schedule.
"""
from __future__ import annotations

import math

from collections import defaultdict
from dataclasses import dataclass
from datetime import date, timedelta

from .models import ROLE_PERFORMER, ROLE_RESERVE, Problem, Solution
from .solver import Prepared, counted, load_cap, prepare
from .verify import violations


@dataclass(frozen=True)
class Quality:
    violations: int
    missing_performers: int
    missing_reserves: int
    balance_outliers: int  # as the board: beyond the tolerance and one duty from his peers' mean
    count_off: int  # more than one duty from the engine's count target
    heavy_weekends: int  # 2+ weekends and at least 1.5 above the pool's mean
    consecutive_weekends: int  # weekend duties in two weeks in a row
    spread: float  # tiebreak: total distance from the pool means
    annual_repeats: int = 0  # an annual task to one who did one within the year (3.1)
    load_excess: int = 0  # duties above the load cap – the pool's mean + over (3.2)

    def key(self) -> tuple:
        return (self.violations, self.missing_performers, self.missing_reserves, self.annual_repeats, self.load_excess, self.balance_outliers,
                self.count_off, self.heavy_weekends, self.consecutive_weekends, self.spread)

    def perfect(self) -> bool:
        return self.key()[:-1] == (0,) * 9

    def better_than(self, other: "Quality") -> bool:
        return self.key() < other.key()

    def text(self) -> str:
        """In the coordinator's words – for the run's progress and its notes."""
        parts = []
        if self.violations:
            parts.append(f"{self.violations} הפרות")
        missing = self.missing_performers + self.missing_reserves
        if missing:
            parts.append(f"{missing} חסרים")
        if self.annual_repeats:
            parts.append(f"{self.annual_repeats} משימה שנתית שוב")
        if self.load_excess:
            parts.append(f"{self.load_excess} מעל תקרת העומס")
        if self.balance_outliers:
            parts.append(f"{self.balance_outliers} עם פער")
        if self.count_off:
            parts.append(f"{self.count_off} חורגים מהיעד")
        if self.heavy_weekends or self.consecutive_weekends:
            parts.append(f"{self.heavy_weekends + self.consecutive_weekends} בסופי שבוע")
        return " · ".join(parts) or "מושלם"


def _sunday(d: date) -> date:
    return d - timedelta(days=(d.weekday() + 1) % 7)


def quality(problem: Problem, solution: Solution, prep: Prepared | None = None,
            targets: dict[str, float] | None = None, credits: dict[str, float] | None = None) -> Quality:
    """Score a schedule. targets / credits default to the solution's own – pass the new run's when
    scoring the draft it may replace, so both are measured the same way."""
    prep = prep or prepare(problem)
    targets = solution.duty_targets if targets is None else targets
    credits = {c.soldier_id: c.points for c in solution.credits} if credits is None else credits
    slots = {k.id: k for k in problem.slots}
    soldiers = {s.id: s for s in problem.soldiers}

    # staffing
    have = defaultdict(int)
    for a in solution.assignments:
        have[a.slot_id, a.role] += 1
    miss_p = sum(max(0, k.performers_needed - have[k.id, ROLE_PERFORMER]) for k in problem.slots)
    miss_r = sum(max(0, k.reserves_needed - have[k.id, ROLE_RESERVE]) for k in problem.slots if not k.is_penalty)

    # As the draft checks board (web/src/lib/fairness.ts, 2.96.1): each soldier against the peers of
    # his pool open to the same duty categories; a gap counts when beyond both the tolerance (% of
    # their mean, at least half a point) and the heaviest duty open to him this cycle. Soldiers open
    # to nothing, alone in their profile, or leaving during the cycle are not compared.
    tasks = {t.id: t for t in problem.task_types}
    cat_of = {k.id: (tasks[k.task_type_id].category_id or k.task_type_id) for k in problem.slots if k.task_type_id in tasks}
    open_cats: dict[str, set[str]] = defaultdict(set)
    for sid, kid in prep.pts:
        if kid in cat_of:
            open_cats[sid].add(cat_of[kid])
    active = {sid for sid in open_cats}
    end = max((k.ends_at.date() for k in problem.slots), default=None)
    leaving = {s.id for s in problem.soldiers if s.release_date and end and s.release_date < end}

    total = {sid: soldiers[sid].baseline_score + credits.get(sid, 0.0) for sid in active}
    count = {sid: soldiers[sid].cycle_duties for sid in active}
    wk = {sid: 0 for sid in active}
    heaviest: dict[str, float] = defaultdict(float)  # category -> the heaviest duty given in it
    wk_days: dict[str, list[date]] = defaultdict(list)
    for a in solution.assignments:
        k = slots.get(a.slot_id)
        if k is None or a.role != ROLE_PERFORMER:
            continue
        if k.id in cat_of:
            heaviest[cat_of[k.id]] = max(heaviest[cat_of[k.id]], a.normalized_points)
        if a.soldier_id not in total:
            continue
        total[a.soldier_id] += a.normalized_points
        if counted(k):
            count[a.soldier_id] += 1
        units = prep.wk_units.get(k.id, 0)
        if units:
            wk[a.soldier_id] += units
            wk_days[a.soldier_id].append(_sunday(k.starts_at.date()))

    pools: dict[str, list[str]] = defaultdict(list)
    peers: dict[tuple, list[str]] = defaultdict(list)
    for sid in active:
        pools[soldiers[sid].pool].append(sid)
        if sid not in leaving:
            peers[soldiers[sid].pool, frozenset(open_cats[sid])].append(sid)
    tol = problem.settings.fairness_tolerance_pct / 100

    outliers = off = heavy = 0
    spread_sum = 0.0
    for (_pool, cats), members in peers.items():
        ref = sum(total[m] for m in members) / len(members)
        one_duty = max((heaviest[c] for c in cats), default=0.0) or max(heaviest.values(), default=0.0)
        limit = max(abs(ref) * tol, 0.5, one_duty)
        for m in members:
            d = total[m] - ref
            spread_sum += abs(d)
            if len(members) > 1 and abs(d) > limit + 1e-9:
                outliers += 1
    load_excess = 0
    for pool, members in pools.items():
        if len(members) > 1:
            cap = load_cap(sum(count[m] for m in members) / len(members), problem.settings)
            if cap is not None:
                load_excess += sum(max(0, math.ceil(count[m] - cap - 1e-9)) for m in members)
        for m in members:
            t = targets.get(m)
            if t is not None and t > 0 and abs(count[m] - t) > 1:
                off += 1
        wmean = sum(wk[m] for m in members) / len(members)
        heavy += sum(1 for m in members if wk[m] >= 2 and wk[m] - wmean >= 1.5)

    consecutive = 0
    for days in wk_days.values():
        weeks = sorted(set(days))
        consecutive += sum(1 for a, b in zip(weeks, weeks[1:]) if (b - a).days == 7)

    # annual tasks (3.1): one within a year of his last – before the run or in it
    annual = set(problem.annual_slots)
    repeats = 0
    last = dict(problem.annual_last)
    for a in sorted((a for a in solution.assignments if a.role == ROLE_PERFORMER and a.slot_id in annual and a.slot_id in slots),
                    key=lambda a: slots[a.slot_id].starts_at):
        day = slots[a.slot_id].starts_at.date()
        prev = last.get(a.soldier_id)
        if prev is not None and 0 <= (day - prev).days < 365:
            repeats += 1
        last[a.soldier_id] = day

    return Quality(
        annual_repeats=repeats,
        load_excess=load_excess,
        violations=len(violations(problem, solution)),
        missing_performers=miss_p,
        missing_reserves=miss_r,
        balance_outliers=outliers,
        count_off=off,
        heavy_weekends=heavy,
        consecutive_weekends=consecutive,
        spread=round(spread_sum, 1),
    )
