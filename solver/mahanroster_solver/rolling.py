"""Solve a long cycle month by month.

A half-year cycle is too large for one CP-SAT model on a small machine, and
nothing is gained by solving it at once: fairness is carried forward through
the running score. Each month is solved with the scores, weekend counts and
reserve counts left by the months before it, and duties near the boundary are
passed on as busy periods so rest rules hold across months.

Month by month is short-sighted where a pool is small and its duties are few and of
different worth: each month is balanced as it stands, but the months to come cannot be
seen, and a pool can end the cycle uneven (all level by April, May's two heavy duties go
to two of them, June's two light ones to two others). So a polish pass follows: for each
pool whose scores still spread, the duties its own members hold are dealt out again among
them over the whole cycle, everything else kept as it is. A large pool is too big a model
for that in the time there is, so then single duties are moved instead, one at a time, from
the highest of the pool to the lowest who may take them (rest, cap, gaf rule kept) – e.g.
a regular duty from a soldier who also got a 6-point holiday duty to one left behind. A
polished schedule is kept only if the pool is more even and no hard rule is broken.
"""

from __future__ import annotations

import time as _time
from collections import defaultdict
from dataclasses import replace
from datetime import timedelta

from .eligibility import is_holiday_slot
from .models import ROLE_PERFORMER, ROLE_RESERVE, Absence, rest_after, CreditOut, FixedAssignment, Problem, Solution
from .scoring import weekend_units
from .solver import SCALE, build_assignments, count_penalty, counted, cycle_goals, fair_allocation, load_cap, need_shares, pool_stats, prepare, solve, type_shares
from .verify import violations

STATUS_RANK = {"OPTIMAL": 0, "FEASIBLE": 1, "UNKNOWN": 2, "INFEASIBLE": 3, "MODEL_INVALID": 4}



def _priority_only_gaf_ok(problem, soldiers, holders_kid, fixed_res, kid, giver, taker) -> bool:
    """"רק לבעלי פטור" (3.7.0): a reserve may be from another gaf than the performers' – but a move must
    not take one out of his performers' gaf that was in it."""
    before = {soldiers[sid].gaf_id for sid, r in holders_kid if r == ROLE_PERFORMER}
    after = {soldiers[sid].gaf_id for sid, r in holders_kid if r == ROLE_PERFORMER and sid != giver} | {soldiers[taker].gaf_id}
    return all(soldiers[sid].gaf_id in after or soldiers[sid].gaf_id not in before
               for sid, r in holders_kid if r == ROLE_RESERVE and not fixed_res(sid))

def windows(problem: Problem) -> list[list]:
    by_month = defaultdict(list)
    for k in problem.slots:
        by_month[k.starts_at.year, k.starts_at.month].append(k)
    return [by_month[key] for key in sorted(by_month)]


def solve_rolling(problem: Problem, log: bool = False, on_progress=None) -> Solution:
    """on_progress(done_windows, total_windows, staffed_slots, total_slots, phase) is called before
    the first month, on each better solution inside a month and after each month, if given: how far
    the run is, in months and in duties staffed. phase: "searching" until a month has a first
    solution, then "improving" (balancing the load) until it is done."""
    t0 = _time.time()
    groups = windows(problem)
    if not groups:
        return solve(problem, log=log)
    if problem.start:
        return _solve_months(problem, groups, log, on_progress, t0)
    return _solve_months(problem, groups, log, on_progress, t0)


# An update run: time for a month whose draft must be repaired, as a share of a full run's, and
# for a month kept as it is (the model only checks it).
UPDATE_TIME_SHARE = 0.4
KEPT_MONTH_SECONDS = 10.0


def _month_start(sub: Problem, start: list[FixedAssignment]):
    """The draft of one month, the part of it that still holds, and whether that part staffs the
    whole month (so the month is kept as it is)."""
    ids = {k.id for k in sub.slots}
    mine = [f for f in start if f.slot_id in ids]
    prep = prepare(sub)
    slots = {k.id: k for k in sub.slots}
    gap = rest_after(0, sub.settings.min_gap_days)
    rest = {t.id: rest_after(t.min_rest_hours, sub.settings.min_gap_days) for t in sub.task_types}
    busy = defaultdict(list)  # duties of the months before (repaired ones too) and published ones
    for b in sub.busy:
        busy[b.soldier_id].append(b)

    def free(f) -> bool:
        k = slots[f.slot_id]
        end = k.ends_at + rest[k.task_type_id]
        return not any(b.starts_at < end and k.starts_at < b.ends_at + gap for b in busy[f.soldier_id])

    valid = [f for f in mine if f.soldier_id in prep.eligible.get(f.slot_id, ()) and free(f)]
    have = defaultdict(int)
    for f in valid:
        have[f.slot_id, f.role] += 1
    for f in sub.fixed:
        have[f.slot_id, f.role] += 1
    full = all(
        have[k.id, ROLE_PERFORMER] >= k.performers_needed
        and (k.is_penalty or have[k.id, ROLE_RESERVE] >= k.reserves_needed)
        for k in sub.slots
    )
    return mine, valid, full and len(valid) == len(mine)


def _solve_months(problem: Problem, groups, log, on_progress, t0) -> Solution:
    update = bool(problem.start)
    kept = removed = 0
    tasks = {t.id: t for t in problem.task_types}
    per_window_time = max(10.0, problem.settings.time_limit_seconds / len(groups))
    state = {s.id: (s.baseline_score, s.baseline_weekends, s.baseline_reserves) for s in problem.soldiers}
    # duty count (2.87): duties so far in the cycle, and the target they are measured against
    n_duties = {s.id: s.cycle_duties for s in problem.soldiers}
    n_target = {s.id: s.cycle_duty_target for s in problem.soldiers}
    # each one's share of the pool's duties is set once for the whole cycle: month by month it would
    # follow the points again (one behind after January gets more in February)
    share = {s.id: s.duty_share for s in problem.soldiers if s.duty_share is not None}
    full_prep = prepare(problem)
    # 3.8.0: each one's fair share of every duty, by who can do what – the cycle's goal, and each
    # month's target is his share of that month's duties (not the cycle's share of the month's count)
    alloc = fair_allocation(problem, full_prep) if problem.settings.weights.duty_count else {}
    given = dict(share)
    if problem.settings.weights.duty_count and len(share) < len(problem.soldiers):
        share = {**need_shares(problem, full_prep, alloc=alloc), **share}
    # variety and spacing (2.88) look at the whole cycle too: his goal, the types open to him
    goals = cycle_goals(problem, full_prep, share) if share else {}
    t_shares = type_shares(problem, full_prep)
    carried: list[Absence] = []
    chosen: list[tuple[str, str, str]] = []
    # a holiday eve taken in an earlier month counts as "in the past year" for the later ones (2.98)
    eves = problem.eve_days()
    had_eve = {s.id for s in problem.soldiers if s.recent_holiday}
    # an annual task taken in an earlier month is his last one for the later months (3.1)
    annual_set = set(problem.annual_slots)
    annual_last = dict(problem.annual_last)
    unfilled, warnings, statuses = [], [], []
    diagnoses: list = []
    credit_days: dict[str, int] = defaultdict(int)
    credit_pts: dict[str, float] = defaultdict(float)

    total_slots = sum(len(g) for g in groups)
    staffed = 0
    if on_progress:
        on_progress(0, len(groups), 0, total_slots, "searching")
    for i, slots in enumerate(groups):
        ids = {k.id for k in slots}
        window_start = min(k.starts_at for k in slots)
        sub = replace(
            problem,
            soldiers=[
                replace(s, baseline_score=state[s.id][0], baseline_weekends=state[s.id][1], baseline_reserves=state[s.id][2],
                        cycle_duties=n_duties[s.id], cycle_duty_target=n_target[s.id],
                        duty_share=(given[s.id] if s.id in given
                                    else sum(alloc.get(s.id, {}).get(k.id, 0.0) for k in slots) if alloc
                                    else share.get(s.id, 0.0) if share else None),
                        recent_holiday=s.id in had_eve)
                for s in problem.soldiers
            ],
            slots=slots,
            annual_last=dict(annual_last),
            fixed=[f for f in problem.fixed if f.slot_id in ids],
            busy=list(problem.busy) + [b for b in carried if b.ends_at > window_start],
            settings=replace(problem.settings, time_limit_seconds=per_window_time),
        )
        before = staffed
        hint = None
        if update:
            mine, valid, whole = _month_start(sub, problem.start)
            removed += len(mine) - len(valid)
            if whole:
                # every duty of the month still holds: kept as it is
                kept += len(valid)
                sub = replace(sub, fixed=list(sub.fixed) + valid,
                              settings=replace(sub.settings, time_limit_seconds=KEPT_MONTH_SECONDS))
            else:
                hint = {(f.soldier_id, f.slot_id, f.role) for f in valid}
                sub = replace(sub, settings=replace(sub.settings, time_limit_seconds=max(10.0, per_window_time * UPDATE_TIME_SHARE)))
        sol = solve(
            sub,
            log=log,
            on_solution=(lambda s, _f, i=i, before=before: on_progress(i, len(groups), before + s, total_slots, "improving")) if on_progress else None,
            hint=hint,
        )
        # a duty counts as staffed once it has all its performers
        got = defaultdict(int)
        for a in sol.assignments:
            if a.role == ROLE_PERFORMER:
                got[a.slot_id] += 1
        staffed += sum(1 for k in slots if got[k.id] >= k.performers_needed)
        if on_progress:
            on_progress(i + 1, len(groups), staffed, total_slots, "searching")
        statuses.append(sol.status)
        unfilled += sol.unfilled
        warnings += sol.warnings
        diagnoses.append(sol.diagnosis)
        slot_by_id = {k.id: k for k in slots}
        n_target.update(sol.duty_targets)
        # availability credits of this month go into the running score like points
        for c in sol.credits:
            credit_days[c.soldier_id] += c.days
            credit_pts[c.soldier_id] += c.points
            score, wk, res = state[c.soldier_id]
            state[c.soldier_id] = (score + c.points, wk, res)
        for a in sol.assignments:
            chosen.append((a.soldier_id, a.slot_id, a.role))
            score, wk, res = state[a.soldier_id]
            k = slot_by_id[a.slot_id]
            if a.role == ROLE_PERFORMER:
                score += a.normalized_points
                n_duties[a.soldier_id] += counted(k)
                wk += 0 if k.is_penalty else weekend_units(k.starts_at, k.ends_at, problem.settings, set(problem.holidays))
            elif a.role == ROLE_RESERVE:
                res += 1
            state[a.soldier_id] = (score, wk, res)
            rest = rest_after(tasks[k.task_type_id].min_rest_hours, problem.settings.min_gap_days)
            carried.append(Absence(a.soldier_id, k.starts_at, k.ends_at + rest))
            if not k.is_penalty and is_holiday_slot(k, eves):
                had_eve.add(a.soldier_id)
            if a.role == ROLE_PERFORMER and k.id in annual_set:
                day = k.starts_at.date()
                annual_last[a.soldier_id] = max(annual_last.get(a.soldier_id, day), day)

    if on_progress:
        on_progress(len(groups), len(groups), staffed, total_slots, "polishing")
    budget = max(20.0, problem.settings.time_limit_seconds * 0.2)
    before_polish = set(chosen)
    chosen, polished = polish(problem, chosen, credit_pts, budget, log=log, targets=n_target, goals=goals, t_shares=t_shares)
    if polished:
        warnings.append(f"ליטוש האיזון: {polished} קבוצות חולקו מחדש על פני כל המחזור")
    # variety and spacing (2.88), then duties out of turn (3.4) – also after the run's last stage (3.4.4)
    chosen, notes = finish(problem, full_prep, chosen, credit_pts, n_target, goals, t_shares)
    warnings += notes
    if update:
        draft = {(f.soldier_id, f.slot_id, f.role) for f in problem.start}
        now = set(chosen)
        warnings.insert(0, (
            f"עדכון שיבוץ: {len(draft & now)} שיבוצים נשארו, {removed} הוסרו כי כבר לא חוקיים, "
            f"{len(now - draft)} שובצו מחדש, {len(before_polish - now)} הועברו לאיזון"
        ))

    prep = full_prep
    worst = max(statuses, key=lambda s: STATUS_RANK.get(s, 9))
    return Solution(
        cycle_id=problem.cycle_id,
        status=worst,
        objective=None,
        wall_time_seconds=round(_time.time() - t0, 2),
        assignments=build_assignments(problem, prep, chosen, credit_pts),
        unfilled=unfilled,
        pools=pool_stats(problem, prep, chosen, credit_pts),
        credits=[CreditOut(sid, credit_days[sid], round(credit_pts[sid], 2)) for sid in sorted(credit_days)],
        duty_targets={sid: round(t, 2) for sid, t in n_target.items() if t},
        duty_target_parts=_target_parts(problem, alloc, n_target),
        warnings=warnings,
        diagnosis=next((d for d in diagnoses if d), None),
    )


def _target_parts(problem: Problem, alloc: dict[str, dict[str, float]], targets: dict[str, float]) -> dict[str, dict[str, float]]:
    """Each one's target by task type (3.8.0): his fair share of each type, scaled to his target – what
    the soldier's card shows ("מוביל תורן 2.4 · חיליות 0.2")."""
    kind = {k.id: k.task_type_id for k in problem.slots}
    out = {}
    for sid, by_slot in alloc.items():
        total = sum(by_slot.values())
        t = targets.get(sid, 0.0)
        if total <= 0 or not t:
            continue
        per = defaultdict(float)
        for kid, v in by_slot.items():
            per[kind[kid]] += v
        out[sid] = {tt: round(v * t / total, 2) for tt, v in per.items() if v * t / total >= 0.05}
    return out


# A pool is polished when its scores spread by more than this many points.
POLISH_SPREAD = 1.0
# Above this many slots a pool is not solved again as a model, only moved duty by duty.
POLISH_MODEL_SLOTS = 120
OK = ("OPTIMAL", "FEASIBLE")


class _TooBig(Exception):
    pass


def _pool_state(problem: Problem, prep, chosen, credit_pts, members):
    """Final score and weekend units of each member."""
    score = {sid: next(s for s in problem.soldiers if s.id == sid).baseline_score + credit_pts.get(sid, 0.0) for sid in members}
    wk = {sid: next(s for s in problem.soldiers if s.id == sid).baseline_weekends for sid in members}
    for sid, kid, role in chosen:
        if sid in score and role == ROLE_PERFORMER:
            score[sid] += prep.pts[sid, kid] / SCALE
            wk[sid] += prep.wk_units[kid]
    return score, wk


def _counts(problem: Problem, chosen, members) -> dict[str, int]:
    """Each member's duty count in the cycle (performer, not penalty) – 2.87."""
    slots = {k.id: k for k in problem.slots}
    base = {s.id: s.cycle_duties for s in problem.soldiers if s.id in set(members)}
    for sid, kid, role in chosen:
        if sid in base and role == ROLE_PERFORMER and counted(slots[kid]):
            base[sid] += 1
    return base


def _count_cost(counts: dict[str, int], targets: dict[str, float]) -> float:
    return round(sum(count_penalty(c, targets.get(sid, c)) for sid, c in counts.items()), 3)


def _unevenness(score: dict[str, float]) -> tuple[float, float]:
    """(highest score, total distance from the mean) – smaller is more even."""
    v = list(score.values())
    m = sum(v) / len(v)
    return round(max(v), 2), round(sum(abs(x - m) for x in v), 2)


def _annual_last(problem: Problem, slots, chosen) -> dict:
    """Each one's last annual task: before the run, or among these duties (3.1)."""
    out = dict(problem.annual_last)
    annual = set(problem.annual_slots)
    for sid, kid, role in chosen:
        if role == ROLE_PERFORMER and kid in annual:
            day = slots[kid].starts_at.date()
            out[sid] = max(out.get(sid, day), day)
    return out


def polish(problem: Problem, chosen: list[tuple[str, str, str]], credit_pts: dict[str, float], budget: float, log: bool = False,
           targets: dict[str, float] | None = None, goals: dict[str, float] | None = None,
           t_shares: dict[str, dict[str, float]] | None = None):
    """Deal again, over the whole cycle, the duties a pool's members hold among themselves.

    For each uneven pool: its "own" slots – those all of whose holders are its members – are
    solved again with the members only; their other duties count as score and as busy time.
    Returns the (possibly) improved schedule and how many pools were improved. targets: each
    soldier's duty-count target (2.87) – a polished schedule may not spread the counts more.
    """
    annual_set = set(problem.annual_slots)
    targets = targets or {}
    goals = goals or {}
    t_shares = t_shares or {}
    t_end = _time.time() + budget
    prep = prepare(problem)
    soldiers = {s.id: s for s in problem.soldiers}
    slots = {k.id: k for k in problem.slots}
    tasks = {t.id: t for t in problem.task_types}
    active = {sid for sid, _ in prep.pts}
    pools: dict[str, list[str]] = defaultdict(list)
    for s in problem.soldiers:
        if s.id in active:
            pools[s.pool].append(s.id)

    def broken(ch) -> int:
        sol = Solution(cycle_id=problem.cycle_id, status="X", objective=None, wall_time_seconds=0,
                       assignments=build_assignments(problem, prep, ch, credit_pts))
        return len(violations(problem, sol))

    base_broken = None
    improved = 0
    # the most uneven pools first, while time lasts
    order = sorted(
        (p for p in pools.items() if len(p[1]) > 1),
        key=lambda p: -(lambda sc: max(sc.values()) - min(sc.values()))(_pool_state(problem, prep, chosen, credit_pts, p[1])[0]),
    )
    for pool, members in order:
        left = t_end - _time.time()
        if left < 2:
            break
        score, wk = _pool_state(problem, prep, chosen, credit_pts, members)
        if max(score.values()) - min(score.values()) <= POLISH_SPREAD:
            continue
        cost = _count_cost(_counts(problem, chosen, members), targets)
        mine = set(members)
        holders: dict[str, list[tuple[str, str]]] = defaultdict(list)
        for sid, kid, role in chosen:
            holders[kid].append((sid, role))
        own = {kid for kid, hs in holders.items() if all(sid in mine for sid, _ in hs) and not slots[kid].is_penalty}
        if len(own) < 2:
            continue
        # the members' other duties: part of their score, and time they are taken
        add_pts, add_wk, add_res = defaultdict(float), defaultdict(int), defaultdict(int)
        busy = list(problem.busy)
        for sid, kid, role in chosen:
            if sid in mine and kid not in own:
                k = slots[kid]
                if role == ROLE_PERFORMER:
                    add_pts[sid] += prep.pts[sid, kid] / SCALE
                    add_wk[sid] += prep.wk_units[kid]
                else:
                    add_res[sid] += 1
                busy.append(Absence(sid, k.briefing_at or k.starts_at, k.ends_at + rest_after(tasks[k.task_type_id].min_rest_hours, problem.settings.min_gap_days)))
        # duty count: the members' other duties are counted already; the own ones are dealt again
        # toward each one's target (his share = his target, the rest of it is already "before")
        other_n = defaultdict(int)
        for sid, kid, role in chosen:
            if sid in mine and kid not in own and role == ROLE_PERFORMER and counted(slots[kid]):
                other_n[sid] += 1
        taking = {sid for sid in members if any((sid, kid) in prep.pts for kid in own)}
        own_n = sum(1 for kid in own for _, role in holders[kid] if role == ROLE_PERFORMER)
        total_t = sum(targets.get(sid, 0.0) for sid in taking)
        count = defaultdict(int)
        for kid in own:
            for _, role in holders[kid]:
                count[kid, role] += 1
        sub = replace(
            problem,
            soldiers=[
                replace(
                    soldiers[sid],
                    baseline_score=soldiers[sid].baseline_score + credit_pts.get(sid, 0.0) + add_pts[sid],
                    baseline_weekends=soldiers[sid].baseline_weekends + add_wk[sid],
                    baseline_reserves=soldiers[sid].baseline_reserves + add_res[sid],
                    credit_periods=[],  # the credit is already in the score
                    cycle_duties=soldiers[sid].cycle_duties + other_n[sid],
                    cycle_duty_target=targets.get(sid, 0.0) * (1 - own_n / total_t) if total_t else 0.0,
                    duty_share=targets.get(sid, 0.0) if total_t else 0.0,
                )
                for sid in members
            ],
            slots=[
                replace(slots[kid], performers_needed=count[kid, ROLE_PERFORMER], reserves_needed=count[kid, ROLE_RESERVE])
                for kid in sorted(own)
            ],
            fixed=[f for f in problem.fixed if f.slot_id in own],
            busy=busy,
            # his annual task outside these slots is his last one here (3.1)
            annual_last=_annual_last(problem, slots, [c for c in chosen if c[1] not in own]),
            settings=replace(problem.settings, time_limit_seconds=min(left, max(5.0, budget / 4))),
        )
        hint = {c for c in chosen if c[1] in own}
        candidates = []
        try:
            if len(own) > POLISH_MODEL_SLOTS:
                raise _TooBig  # a large pool: single moves only
            sol = solve(sub, log=log, hint=hint)
            if sol.status in OK and not sol.unfilled:
                candidates.append([c for c in chosen if c[1] not in own] + [(a.soldier_id, a.slot_id, a.role) for a in sol.assignments])
        except Exception:  # polishing must never cost the schedule itself
            pass
        # then single moves, on top of the best so far
        start_from = chosen
        if candidates:
            ns, nw = _pool_state(problem, prep, candidates[0], credit_pts, members)
            if _unevenness(ns) < _unevenness(score) and max(nw.values()) <= max(wk.values()):
                start_from = candidates[0]
        moved = move_duties(problem, prep, start_from, credit_pts, members, deadline=min(t_end, _time.time() + max(3.0, budget / 4)),
                            targets=targets, goals=goals, t_shares=t_shares)
        candidates.append(moved)
        best = None
        for candidate in candidates:
            new_score, new_wk = _pool_state(problem, prep, candidate, credit_pts, members)
            if _unevenness(new_score) >= _unevenness(score) or max(new_wk.values()) > max(wk.values()):
                continue
            if _count_cost(_counts(problem, candidate, members), targets) > cost:
                continue  # more even in points, but the duty counts spread (2.87)
            if best is None or _unevenness(new_score) < best[0]:
                best = (_unevenness(new_score), candidate)
        if best is None:
            continue
        if base_broken is None:
            base_broken = broken(chosen)
        if broken(best[1]) > base_broken:
            continue
        chosen = best[1]
        improved += 1
    return chosen, improved


def move_duties(problem: Problem, prep, chosen: list[tuple[str, str, str]], credit_pts: dict[str, float], members: list[str], deadline: float,
                targets: dict[str, float] | None = None, goals: dict[str, float] | None = None,
                t_shares: dict[str, dict[str, float]] | None = None):
    """Move single performer duties from the highest of a pool to the lowest who may take them.

    A move is made only when it lowers the pool's unevenness; the receiver must be eligible,
    free with rest on both sides, under the monthly cap, not above the pool's weekend maximum,
    and a mandatory reserve on the slot must still share a performer's gaf. Published, manual
    and penalty duties, and slots the base marked ת"ש 7, stay where they are. A move may not take
    either soldier's duty count further outside ±1 of his target (2.87), leave the giver with none of
    a task type due to him, or put the duty within half his ideal gap of another of the taker's (2.88).
    """
    annual_set = set(problem.annual_slots)
    targets = targets or {}
    goals = goals or {}
    t_shares = t_shares or {}
    n_days = (problem.cycle_end - problem.cycle_start).days + 1
    soldiers = {s.id: s for s in problem.soldiers}
    slots = {k.id: k for k in problem.slots}
    rest = {t.id: rest_after(t.min_rest_hours, problem.settings.min_gap_days) for t in problem.task_types}
    fixed = {(f.soldier_id, f.slot_id, f.role) for f in problem.fixed}
    cap = problem.settings.duty_cap_per_month
    chosen = list(chosen)

    def window(kid):
        k = slots[kid]
        return k.briefing_at or k.starts_at, k.ends_at + rest[k.task_type_id]

    held: dict[str, set[str]] = defaultdict(set)  # soldier → slots he holds (any role)
    holders: dict[str, list[tuple[str, str]]] = defaultdict(list)
    for sid, kid, role in chosen:
        held[sid].add(kid)
        holders[kid].append((sid, role))
    score, wk = _pool_state(problem, prep, chosen, credit_pts, members)
    wk_max = max(wk.values())
    n = _counts(problem, chosen, members)

    def varied_ok(h, l, kid) -> bool:
        k = slots[kid]
        t = k.task_type_id
        if goals.get(h, 0) * t_shares.get(h, {}).get(t, 0) >= 0.5:
            if not any(slots[j].task_type_id == t for j in held[h] if j != kid and (h, ROLE_PERFORMER) in holders[j] and counted(slots[j])):
                return False  # his only duty of a type due to him
        g = goals.get(l, 0)
        if g > 1:
            half = max(2, int(n_days / g)) // 2
            day = k.starts_at.date()
            if any(abs((slots[j].starts_at.date() - day).days) < half for j in held[l] if (l, ROLE_PERFORMER) in holders[j]):
                return False
        return True

    def count_ok(h, l) -> bool:
        before = count_penalty(n[h], targets.get(h, n[h])) + count_penalty(n[l], targets.get(l, n[l]))
        after = count_penalty(n[h] - 1, targets.get(h, n[h])) + count_penalty(n[l] + 1, targets.get(l, n[l]))
        return after <= before

    def free(sid, kid) -> bool:
        a0, a1 = window(kid)
        for j in held[sid]:
            b0, b1 = window(j)
            if a0 < b1 and b0 < a1:
                return False
        return True

    def under_cap(sid, kid) -> bool:
        if not cap or slots[kid].is_penalty:
            return True
        k = slots[kid]
        n = sum(1 for j in held[sid] for s2, r2 in holders[j] if s2 == sid and r2 == ROLE_PERFORMER
                and not slots[j].is_penalty and (slots[j].starts_at.year, slots[j].starts_at.month) == (k.starts_at.year, k.starts_at.month))
        return n < cap

    def gaf_ok(kid, giver, taker) -> bool:
        if problem.priority_only(slots[kid]):
            return _priority_only_gaf_ok(problem, soldiers, holders[kid], lambda sid: (sid, kid, ROLE_RESERVE) in fixed, kid, giver, taker)
        perf = [sid for sid, r in holders[kid] if r == ROLE_PERFORMER and sid != giver] + [taker]
        gafs = {soldiers[sid].gaf_id for sid in perf}
        for sid, r in holders[kid]:
            if r == ROLE_RESERVE and (sid, kid, r) not in fixed and soldiers[sid].service_type == "mandatory" and soldiers[sid].gaf_id not in gafs:
                return False
        return True

    while _time.time() < deadline:
        before = _unevenness(score)
        best = None
        high = sorted(members, key=lambda s: -score[s])[: max(3, len(members) // 4)]
        low = sorted(members, key=lambda s: score[s])
        for h in high:
            for kid in held[h]:
                if (h, kid, ROLE_PERFORMER) in fixed or (h, ROLE_PERFORMER) not in holders[kid]:
                    continue
                k = slots[kid]
                if k.is_penalty or k.prefer_home_nightly or kid in annual_set:  # an annual task stays (3.1)
                    continue
                for l in low:
                    if l == h or score[l] >= score[h] or (l, kid) not in prep.pts or kid in held[l]:
                        continue
                    trial = dict(score)
                    trial[h] -= prep.pts[h, kid] / SCALE
                    trial[l] += prep.pts[l, kid] / SCALE
                    after = _unevenness(trial)
                    if after >= before or (best and after >= best[0]):
                        continue
                    if wk[l] + prep.wk_units[kid] > wk_max:
                        continue
                    if not (free(l, kid) and under_cap(l, kid) and gaf_ok(kid, h, l)) or not count_ok(h, l) or not varied_ok(h, l, kid):
                        continue
                    best = (after, h, l, kid)
        if best is None:
            break
        _, h, l, kid = best
        chosen.remove((h, kid, ROLE_PERFORMER))
        chosen.append((l, kid, ROLE_PERFORMER))
        holders[kid].remove((h, ROLE_PERFORMER))
        holders[kid].append((l, ROLE_PERFORMER))
        held[h].discard(kid)
        held[l].add(kid)
        score[h] -= prep.pts[h, kid] / SCALE
        score[l] += prep.pts[l, kid] / SCALE
        n[h] -= 1
        n[l] += 1
        wk[h] -= prep.wk_units[kid]
        wk[l] += prep.wk_units[kid]
    return chosen


def _spread_cost(problem: Problem, w, goal: float, shares: dict[str, float], kids: list, slots) -> float:
    """A soldier's variety and spacing cost (2.88) for the duties he performs, in points – as the model."""
    if goal <= 0:
        return 0.0
    cost = 0.0
    by_type: dict[str, int] = defaultdict(int)
    for kid in kids:
        by_type[slots[kid].task_type_id] += 1
    for tid, f in shares.items():
        due = goal * f
        if due >= 0.5 and by_type.get(tid, 0) == 0:
            cost += w.type_missing
    for tid, n in by_type.items():
        cost += w.type_over * max(0, n - max(1, int(goal * shares.get(tid, 0.0) + 0.5)))
    if goal > 1 and w.spacing:
        n_days = (problem.cycle_end - problem.cycle_start).days + 1
        gap = min(60, max(4, int(n_days / goal)))
        days = sorted(slots[kid].starts_at.date() for kid in kids)
        for i, a in enumerate(days):
            for b in days[i + 1 :]:
                d = (b - a).days
                if d >= gap:
                    break
                cost += w.spacing * (1 - d / gap)
    return cost


def diversify(problem: Problem, prep, chosen: list[tuple[str, str, str]], credit_pts: dict[str, float],
              goals: dict[str, float], t_shares: dict[str, dict[str, float]], deadline: float):
    """Swap performer duties between two soldiers of a pool for variety and spacing (2.88).

    The model weighs them below the balance, and in a large cycle its search hardly reaches them.
    Here one duty of each is exchanged when both may take the other's (eligible, free with rest on
    both sides, monthly cap, ת"ש nights, a mandatory reserve still with a performer of his gaf, no
    more weekend units than the pool's highest) and the sum of their variety and spacing cost and
    the pool's distance from its mean score goes down – the highest score in the pool never rises.
    Published, manual and penalty duties, holiday duties and ת"ש 7 slots stay where they are.
    Returns the schedule and how many swaps were made.
    """
    annual_set = set(problem.annual_slots)
    from .eligibility import base_nights, is_holiday_slot, max_base_nights, nights_by_week

    w = problem.settings.weights
    if not (w.type_missing or w.type_over or w.spacing) or not goals:
        return chosen, 0
    soldiers = {s.id: s for s in problem.soldiers}
    slots = {k.id: k for k in problem.slots}
    tasks = {t.id: t for t in problem.task_types}
    rest = {t.id: rest_after(t.min_rest_hours, problem.settings.min_gap_days) for t in problem.task_types}
    fixed = {(f.soldier_id, f.slot_id) for f in problem.fixed}
    cap = problem.settings.duty_cap_per_month
    eves = problem.eve_days()
    chosen = list(chosen)
    held: dict[str, set[str]] = defaultdict(set)
    perf: dict[str, set[str]] = defaultdict(set)
    holders: dict[str, list[tuple[str, str]]] = defaultdict(list)
    for sid, kid, role in chosen:
        held[sid].add(kid)
        holders[kid].append((sid, role))
        if role == ROLE_PERFORMER:
            perf[sid].add(kid)
    active = {sid for sid, _ in prep.pts}
    pools: dict[str, list[str]] = defaultdict(list)
    for s in problem.soldiers:
        if s.id in active and s.id in goals:
            pools[s.pool].append(s.id)

    def window(kid):
        k = slots[kid]
        return k.briefing_at or k.starts_at, k.ends_at + rest[k.task_type_id]

    def free(sid, kid, without) -> bool:
        a0, a1 = window(kid)
        for j in held[sid]:
            if j == without:
                continue
            b0, b1 = window(j)
            if a0 < b1 and b0 < a1:
                return False
        return True

    def cap_ok(sid, kid, without) -> bool:
        if not cap:
            return True
        k = slots[kid]
        n = sum(1 for j in perf[sid] if j != without and not slots[j].is_penalty
                and (slots[j].starts_at.year, slots[j].starts_at.month) == (k.starts_at.year, k.starts_at.month))
        return n < cap

    def tash_ok(sid, kid, without) -> bool:
        limit = max_base_nights(soldiers[sid])
        if limit is None:
            return True
        nights = []
        for j in (perf[sid] - {without}) | {kid}:
            nights += base_nights(slots[j], tasks[slots[j].task_type_id], problem.settings)
        return all(n <= limit for n in nights_by_week(nights).values())

    def gaf_ok(kid, giver, taker) -> bool:
        if problem.priority_only(slots[kid]):
            return _priority_only_gaf_ok(problem, soldiers, holders[kid], lambda sid: (sid, kid) in fixed, kid, giver, taker)
        p = [sid for sid, r in holders[kid] if r == ROLE_PERFORMER and sid != giver] + [taker]
        gafs = {soldiers[sid].gaf_id for sid in p}
        for sid, r in holders[kid]:
            if r == ROLE_RESERVE and (sid, kid) not in fixed and soldiers[sid].service_type == "mandatory" and soldiers[sid].gaf_id not in gafs:
                return False
        return True

    def movable(sid, kid) -> bool:
        k = slots[kid]
        return (sid, kid) not in fixed and not k.is_penalty and not k.prefer_home_nightly and not is_holiday_slot(k, eves) \
            and kid not in annual_set  # an annual task stays where the model put it (3.1)

    def spread(sid, kids) -> float:
        return _spread_cost(problem, w, goals.get(sid, 0.0), t_shares.get(sid, {}), [j for j in kids if not slots[j].is_penalty], slots)

    swaps = 0
    for members in pools.values():
        if len(members) < 2:
            continue
        score, wk = _pool_state(problem, prep, chosen, credit_pts, members)
        wk_max = max(wk.values())
        cost = {sid: spread(sid, perf[sid]) for sid in members}
        improved = True
        while improved and _time.time() < deadline:
            improved = False
            for h in sorted(members, key=lambda s: -cost[s]):
                if cost[h] <= 0 or _time.time() >= deadline:
                    break
                best = None
                for k1 in list(perf[h]):
                    if not movable(h, k1):
                        continue
                    for l in members:
                        if l == h or (l, k1) not in prep.pts or k1 in held[l]:
                            continue
                        for k2 in perf[l]:
                            if k2 in held[h] or (h, k2) not in prep.pts or not movable(l, k2):
                                continue
                            dh = (prep.pts[h, k2] - prep.pts[h, k1]) / SCALE
                            dl = (prep.pts[l, k1] - prep.pts[l, k2]) / SCALE
                            top = max(score.values())
                            if score[h] + dh > top + 1e-9 or score[l] + dl > top + 1e-9:
                                continue
                            mean = sum(score.values()) / len(score)
                            dev = abs(score[h] + dh - mean) + abs(score[l] + dl - mean) - abs(score[h] - mean) - abs(score[l] - mean)
                            new_h = spread(h, (perf[h] - {k1}) | {k2})
                            new_l = spread(l, (perf[l] - {k2}) | {k1})
                            gain = cost[h] + cost[l] - new_h - new_l - max(0.0, dev)
                            if gain <= 0.01 or (best and gain <= best[0]):
                                continue
                            if wk[h] - prep.wk_units[k1] + prep.wk_units[k2] > wk_max or wk[l] - prep.wk_units[k2] + prep.wk_units[k1] > wk_max:
                                continue
                            if not (free(h, k2, k1) and free(l, k1, k2) and cap_ok(h, k2, k1) and cap_ok(l, k1, k2)
                                    and tash_ok(h, k2, k1) and tash_ok(l, k1, k2) and gaf_ok(k1, h, l) and gaf_ok(k2, l, h)):
                                continue
                            best = (gain, k1, l, k2, dh, dl, new_h, new_l)
                if best is None:
                    continue
                _, k1, l, k2, dh, dl, new_h, new_l = best
                for sid, give, take in ((h, k1, k2), (l, k2, k1)):
                    chosen.remove((sid, give, ROLE_PERFORMER))
                    chosen.append((sid, take, ROLE_PERFORMER))
                    held[sid].discard(give)
                    held[sid].add(take)
                    perf[sid].discard(give)
                    perf[sid].add(take)
                    holders[give].remove((sid, ROLE_PERFORMER))
                    holders[take].append((sid, ROLE_PERFORMER))
                    wk[sid] += prep.wk_units[take] - prep.wk_units[give]
                score[h] += dh
                score[l] += dl
                cost[h], cost[l] = new_h, new_l
                swaps += 1
                improved = True
    return chosen, swaps


# a duty is out of turn when the gap is at least this many times what it is worth (3.4.2) – the same
# in public.order_inversions: a swap then brings the two closer by at least the duty's worth
OUT_OF_TURN_FACTOR = 1.5
# the engine closes a little below the check's threshold (3.4.5): the two sum the scores apart
# (credits, rounding), and a gap right on the threshold was flagged by the check and left by the engine
OUT_OF_TURN_MARGIN = 0.1


def close_gaps(problem: Problem, prep, chosen: list[tuple[str, str, str]], credit_pts: dict[str, float],
               targets: dict[str, float], deadline: float, probe: tuple[str, str, str] | None = None):
    """Give a duty to the lower one who should have had it (3.4) – the draft check "שלא לפי התור".

    The balance terms measure a pool as a whole (its highest score, its distance from the mean), so
    swapping a duty between two members on the same side of the mean gains them nothing, and the
    search leaves it. The draft check compares pairs: a duty is out of turn when a member of the same
    pool was free and eligible and lower by at least 1.5 times what the duty is worth (3.4.2). Here each such duty moves to
    the lowest one free for it, under the same rules the check keeps before the points: the taker
    stays under the load cap and within one of his duty target, the giver within one of his, a
    qualifying duty does not pass from one with priority for it to one without (3.4.3), and a
    weekend duty gives the taker no weekend in the week before or after his, nor a heavy share. Rest
    and the gap between duties (both sides, reserves counted), the monthly cap, ת"ש nights and a
    mandatory reserve's gaf hold as in every move; published, manual, penalty, holiday and annual
    duties stay. Every move lowers the pool's sum of squares, so it ends. Returns (schedule, moves).
    """
    from .eligibility import base_nights, max_base_nights, nights_by_week, week_of

    soldiers = {s.id: s for s in problem.soldiers}
    slots = {k.id: k for k in problem.slots}
    tasks = {t.id: t for t in problem.task_types}
    rest = {t.id: rest_after(t.min_rest_hours, problem.settings.min_gap_days) for t in problem.task_types}
    fixed = {(f.soldier_id, f.slot_id) for f in problem.fixed}
    annual_set = set(problem.annual_slots)
    eves = problem.eve_days()
    cap = problem.settings.duty_cap_per_month
    chosen = list(chosen)
    held: dict[str, set[str]] = defaultdict(set)
    perf: dict[str, set[str]] = defaultdict(set)
    holders: dict[str, list[tuple[str, str]]] = defaultdict(list)
    for sid, kid, role in chosen:
        held[sid].add(kid)
        holders[kid].append((sid, role))
        if role == ROLE_PERFORMER:
            perf[sid].add(kid)
    active = {sid for sid, _ in prep.pts}
    pools: dict[str, list[str]] = defaultdict(list)
    for s in problem.soldiers:
        if s.id in active:
            pools[s.pool].append(s.id)

    def window(kid):
        k = slots[kid]
        return k.briefing_at or k.starts_at, k.ends_at + rest[k.task_type_id]

    def free(sid, kid) -> bool:
        a0, a1 = window(kid)
        return not any(a0 < b1 and b0 < a1 for b0, b1 in (window(j) for j in held[sid]))

    def cap_ok(sid, kid) -> bool:
        if not cap:
            return True
        k = slots[kid]
        n = sum(1 for j in perf[sid] if not slots[j].is_penalty
                and (slots[j].starts_at.year, slots[j].starts_at.month) == (k.starts_at.year, k.starts_at.month))
        return n < cap

    def tash_ok(sid, kid) -> bool:
        limit = max_base_nights(soldiers[sid])
        if limit is None:
            return True
        nights = []
        for j in perf[sid] | {kid}:
            nights += base_nights(slots[j], tasks[slots[j].task_type_id], problem.settings)
        return all(n <= limit for n in nights_by_week(nights).values())

    def gaf_ok(kid, giver, taker) -> bool:
        if problem.priority_only(slots[kid]):
            return _priority_only_gaf_ok(problem, soldiers, holders[kid], lambda sid: (sid, kid) in fixed, kid, giver, taker)
        p = [sid for sid, r in holders[kid] if r == ROLE_PERFORMER and sid != giver] + [taker]
        gafs = {soldiers[sid].gaf_id for sid in p}
        return all(not (r == ROLE_RESERVE and (sid, kid) not in fixed and soldiers[sid].service_type == "mandatory"
                        and soldiers[sid].gaf_id not in gafs) for sid, r in holders[kid])

    def movable(sid, kid) -> bool:
        k = slots[kid]
        return (sid, kid) not in fixed and not k.is_penalty and not k.prefer_home_nightly and not is_holiday_slot(k, eves) \
            and kid not in annual_set

    if probe is not None:
        return _probe(problem, prep, chosen, credit_pts, targets, probe, pools, perf, held, slots,
                      movable, free, cap_ok, tash_ok, gaf_ok)

    moves = 0
    for members in pools.values():
        if len(members) < 2:
            continue
        score, _ = _pool_state(problem, prep, chosen, credit_pts, members)
        n = _counts(problem, chosen, members)
        # the cycle's weekend units, as the check counts them (no carried baseline)
        wk = {sid: sum(prep.wk_units[j] for j in perf[sid]) for sid in members}
        changed = True
        while changed and _time.time() < deadline:
            changed = False
            # the cap and the weekend share as the check measures them: over those who take duties
            counted_in = [m for m in members if targets.get(m, 1) > 0 or n[m] > 0]
            lcap = load_cap(sum(n[m] for m in counted_in) / len(counted_in), problem.settings) if counted_in else None
            wk_mean = sum(wk.values()) / len(members)
            for h in sorted(members, key=lambda x: -score[x]):
                for kid in sorted(perf[h], key=lambda j: slots[j].starts_at):
                    if not movable(h, kid) or not counted(slots[kid]):
                        continue
                    worth = prep.pts[h, kid] / SCALE
                    if worth <= 0:
                        continue
                    # the giver may not drop more than one under his target
                    if h in targets and n[h] - 1 - targets[h] < -1:
                        continue
                    units = prep.wk_units[kid]
                    week = week_of(slots[kid].starts_at.date())
                    for l in sorted(members, key=lambda x: score[x]):
                        # 3.4.2: only a swap that brings them closer by at least the duty's worth –
                        # a gap just over it would only turn them around (the check's own threshold)
                        if score[h] - score[l] < OUT_OF_TURN_FACTOR * worth - OUT_OF_TURN_MARGIN:
                            break
                        if l == h or (l, kid) not in prep.pts or kid in held[l]:
                            continue
                        gain = prep.pts[l, kid] / SCALE
                        if score[l] + gain >= score[h]:
                            continue  # would only turn the gap around
                        if lcap is not None and n[l] + 1 > lcap + 1e-9:
                            continue
                        if l in targets and n[l] + 1 - targets[l] > 1:
                            continue
                        # 3.4.3: a qualifying duty stays with one who has priority for it
                        non_priority = prep.non_priority or ()
                        if (l, kid) in non_priority and (h, kid) not in non_priority:
                            continue
                        if units > 0:
                            weeks = {week_of(slots[j].starts_at.date()) for j in perf[l] if prep.wk_units[j] > 0}
                            if week - timedelta(days=7) in weeks or week + timedelta(days=7) in weeks:
                                continue
                            if wk[l] + units >= 2 and wk[l] + units - wk_mean >= 1.5:
                                continue
                        if not (free(l, kid) and cap_ok(l, kid) and tash_ok(l, kid) and gaf_ok(kid, h, l)):
                            continue
                        chosen.remove((h, kid, ROLE_PERFORMER))
                        chosen.append((l, kid, ROLE_PERFORMER))
                        for sid, a, b in ((h, kid, None), (l, None, kid)):
                            if a:
                                held[sid].discard(a)
                                perf[sid].discard(a)
                            if b:
                                held[sid].add(b)
                                perf[sid].add(b)
                        holders[kid].remove((h, ROLE_PERFORMER))
                        holders[kid].append((l, ROLE_PERFORMER))
                        score[h] -= worth
                        score[l] += gain
                        n[h] -= 1
                        n[l] += 1
                        wk[h] -= units
                        wk[l] += units
                        moves += 1
                        changed = True
                        break
                    if changed:
                        break
                if changed:
                    break
    return chosen, moves


def _probe(problem, prep, chosen, credit_pts, targets, probe, pools, perf, held, slots,
           movable, free, cap_ok, tash_ok, gaf_ok) -> list[str]:
    """Why close_gaps leaves one duty with its holder rather than give it to one lower (3.4.11) –
    the same tests, in its order; [] = nothing stops it. For the run's log, against the draft check."""
    from .eligibility import week_of

    kid, h, l = probe
    sol = {s.id: s for s in problem.soldiers}
    if h not in sol or l not in sol:
        return ["not in the problem"]
    members = pools.get(sol[h].pool, [])
    if l not in members:
        return [f"other pool ({sol[h].pool} / {sol[l].pool})"]
    if (h, kid) not in prep.pts or kid not in perf[h]:
        return ["not his performer duty in the run"]
    out = []
    if not movable(h, kid):
        out.append("not movable (manual/penalty/ת\"ש 7/holiday/annual)")
    if not counted(slots[kid]):
        out.append("not counted")
    score, _ = _pool_state(problem, prep, chosen, credit_pts, members)
    n = _counts(problem, chosen, members)
    worth = prep.pts[h, kid] / SCALE
    out_gap = score[h] - score[l]
    if out_gap < OUT_OF_TURN_FACTOR * worth - OUT_OF_TURN_MARGIN:
        out.append(f"gap {out_gap:.2f} < {OUT_OF_TURN_FACTOR} x {worth:.2f} (engine scores {score[h]:.2f} / {score[l]:.2f})")
    if h in targets and n[h] - 1 - targets[h] < -1:
        out.append(f"giver under target ({n[h]} vs {targets[h]:.2f})")
    if (l, kid) not in prep.pts:
        out.append("taker not eligible in the engine")
        return out
    if kid in held[l]:
        out.append("taker holds the slot")
    gain = prep.pts[l, kid] / SCALE
    if score[l] + gain >= score[h]:
        out.append("would turn the gap around")
    counted_in = [m for m in members if targets.get(m, 1) > 0 or n[m] > 0]
    lcap = load_cap(sum(n[m] for m in counted_in) / len(counted_in), problem.settings) if counted_in else None
    if lcap is not None and n[l] + 1 > lcap + 1e-9:
        out.append(f"taker at load cap ({n[l]} vs {lcap:.2f})")
    if l in targets and n[l] + 1 - targets[l] > 1:
        out.append(f"taker over target ({n[l]} vs {targets[l]:.2f})")
    non_priority = prep.non_priority or ()
    if (l, kid) in non_priority and (h, kid) not in non_priority:
        out.append("qualifying duty – giver has priority")
    units = prep.wk_units[kid]
    if units > 0:
        wk = {sid: sum(prep.wk_units[j] for j in perf[sid]) for sid in members}
        week = week_of(slots[kid].starts_at.date())
        weeks = {week_of(slots[j].starts_at.date()) for j in perf[l] if prep.wk_units[j] > 0}
        if week - timedelta(days=7) in weeks or week + timedelta(days=7) in weeks:
            out.append("weekend next to his")
        if wk[l] + units >= 2 and wk[l] + units - sum(wk.values()) / len(members) >= 1.5:
            out.append("weekend share")
    for name, ok in (("not free (rest/gap)", free(l, kid)), ("monthly cap", cap_ok(l, kid)),
                     ("ת\"ש nights", tash_ok(l, kid)), ("reserve frame", gaf_ok(kid, h, l))):
        if not ok:
            out.append(name)
    return out


def spread_goals(problem: Problem, prep):
    """Each one's duty goal for the cycle and the share of each task type open to him (2.88) – what
    variety and spacing are measured against."""
    share = {s.id: s.duty_share for s in problem.soldiers if s.duty_share is not None}
    if problem.settings.weights.duty_count and len(share) < len(problem.soldiers):
        share = {**need_shares(problem, prep), **share}
    return (cycle_goals(problem, prep, share) if share else {}), type_shares(problem, prep)


def finish(problem: Problem, prep, chosen: list[tuple[str, str, str]], credit_pts: dict[str, float],
           targets: dict[str, float], goals: dict[str, float], t_shares: dict[str, dict[str, float]]):
    """The passes after the model: variety and spacing swaps (2.88), then duties out of turn closed
    (3.4). Each is undone when it would add a hard-rule violation. Run at the end of every attempt
    and on the last stage's schedule too (3.4.4) – that stage solves the cycle again as one model,
    and without them its duties out of turn came back. Returns the schedule and the run's notes."""
    notes: list[str] = []
    seconds = max(10.0, problem.settings.time_limit_seconds * 0.1)

    def check(ch) -> int:
        return len(violations(problem, Solution(cycle_id=problem.cycle_id, status="X", objective=None, wall_time_seconds=0,
                                                assignments=build_assignments(problem, prep, ch, credit_pts))))

    if goals:
        before = chosen
        chosen, swapped = diversify(problem, prep, chosen, credit_pts, goals, t_shares, deadline=_time.time() + seconds)
        if swapped and check(chosen) > check(before):
            chosen, swapped = before, 0  # never at the cost of a hard rule
        if swapped:
            notes.append(f"גיוון ופיזור: {swapped} החלפות בין עובדים, בלי לשנות את האיזון")
    before = chosen
    chosen, closed = close_gaps(problem, prep, chosen, credit_pts, targets, deadline=_time.time() + seconds)
    if closed and check(chosen) > check(before):
        chosen, closed = before, 0
    if closed:
        notes.append(f"לפי התור: {closed} משימות עברו לעובד נמוך יותר מאותה קבוצה")
    return chosen, notes
