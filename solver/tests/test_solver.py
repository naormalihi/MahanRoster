"""End-to-end solver tests. Skipped when OR-Tools is not installed."""

from dataclasses import replace
from collections import defaultdict
from datetime import date, datetime

import pytest

pytest.importorskip("ortools")  # real CP-SAT, or the HiGHS shim from conftest

from mahanroster_solver import synthetic  # noqa: E402
from mahanroster_solver.models import FixedAssignment, Settings, TaskType  # noqa: E402
from statistics import pstdev  # noqa: E402

from mahanroster_solver.solver import prepare, solution_from, solve  # noqa: E402
from mahanroster_solver.verify import violations  # noqa: E402

from .conftest import USING_SHIM  # noqa: E402
from .helpers import problem, slot, soldier  # noqa: E402

FAST = Settings(time_limit_seconds=10, workers=2)


def test_lowest_score_gets_the_duty():
    p = problem(
        [soldier("A", baseline_score=10), soldier("B", baseline_score=2), soldier("C", baseline_score=6)],
        [slot("a", "guard", "2027-01-04T08:00", "2027-01-05T08:00", r=0)],
        settings=FAST,
    )
    sol = solve(p)
    assert sol.status == "OPTIMAL"
    assert [(a.soldier_id, a.role) for a in sol.assignments] == [("B", "performer")]


def test_tash7_slot_prefers_home_nightly_soldiers():
    day = ("2027-01-04T08:00", "2027-01-04T17:00")
    soldiers = [soldier("A", baseline_score=0), soldier("B", baseline_score=5, home_nightly=True), soldier("C", gaf="G1")]
    p = problem(soldiers, [slot("a", "guard", *day, r=0, prefer_home_nightly=True)], settings=FAST)
    assert [a.soldier_id for a in solve(p).assignments] == ["B"]  # despite the higher score
    # nobody home-nightly available -> still filled by someone else
    p = problem([soldier("A"), soldier("C")], [slot("a", "guard", *day, r=0, prefer_home_nightly=True)], settings=FAST)
    assert len(solve(p).assignments) == 1


def test_qualifying_duty_goes_first_to_the_qualifying_then_to_anyone():
    day = ("2027-01-04T08:30", "2027-01-04T16:30")
    # the parent, despite a much higher score
    soldiers = [soldier("A", baseline_score=0), soldier("P", baseline_score=50, qualifies_day_only=True)]
    sol = solve(problem(soldiers, [slot("d", "day", *day, r=0)], settings=FAST))
    assert [a.soldier_id for a in sol.assignments] == ["P"]
    # no one qualifying: filled anyway, and the explanation says why
    sol = solve(problem([soldier("A"), soldier("B", baseline_score=3)], [slot("d", "day", *day, r=0)], settings=FAST))
    assert [a.soldier_id for a in sol.assignments] == ["A"] and not sol.unfilled
    assert "אין בעל זכאות פנוי" in sol.assignments[0].explanation


def test_tash_level_limits_nights_on_base_a_week():
    # five evening duties in one week; A (הת"ש 5) may sleep on base only 2 nights of it
    evenings = [slot(f"e{i}", "towers", f"2027-01-{3 + i:02d}T20:00", f"2027-01-{3 + i:02d}T23:00", r=0) for i in range(5)]
    soldiers = [soldier("A", baseline_score=-50, tash_level=5), soldier("B", baseline_score=0), soldier("C", baseline_score=0)]
    p = problem(soldiers, evenings, settings=FAST)
    sol = solve(p)
    assert not sol.unfilled and violations(p, sol) == []
    assert sum(a.soldier_id == "A" for a in sol.assignments) == 2  # he is far behind, so he takes all he may


def test_holiday_duty_first_to_those_without_one_this_year():
    # 2027-04-22 is פסח: A is lowest but did a holiday duty in the past year
    soldiers = [soldier("A", baseline_score=0, recent_holiday=True), soldier("B", baseline_score=4), soldier("C", baseline_score=6)]
    hol = slot("p", "guard", "2027-04-22T08:00", "2027-04-23T08:00", r=0)
    p = problem(soldiers, [hol], settings=FAST, holidays=[date(2027, 4, 22)])
    assert [a.soldier_id for a in solve(p).assignments] == ["B"]
    # an ordinary day: the lowest score as usual
    p = problem(soldiers, [slot("d", "guard", "2027-04-25T08:00", "2027-04-26T08:00", r=0)], settings=FAST, holidays=[date(2027, 4, 22)])
    assert [a.soldier_id for a in solve(p).assignments] == ["A"]
    # two holidays in the cycle, nobody had one: two different soldiers
    two = [slot("p1", "guard", "2027-04-22T08:00", "2027-04-23T08:00", r=0), slot("p7", "guard", "2027-04-28T08:00", "2027-04-29T08:00", r=0)]
    p = problem([soldier("A"), soldier("B", baseline_score=20), soldier("C", baseline_score=20)], two, settings=FAST,
                holidays=[date(2027, 4, 22), date(2027, 4, 28)])
    got = [a.soldier_id for a in solve(p).assignments]
    assert len(got) == 2 and len(set(got)) == 2


def test_rest_and_roles_respected():
    slots = [
        slot(f"d{i}", "guard", f"2027-01-{4 + i:02d}T08:00", f"2027-01-{5 + i:02d}T08:00") for i in range(4)
    ]
    p = problem([soldier(x) for x in "ABCD"], slots, settings=FAST)
    sol = solve(p)
    assert sol.status in ("OPTIMAL", "FEASIBLE")
    assert not sol.unfilled
    assert violations(p, sol) == []


def test_unfilled_reported_instead_of_failing():
    p = problem(
        [soldier("A")],
        [slot("a", "guard", "2027-01-04T08:00", "2027-01-05T08:00", p=2, r=1)],
        settings=FAST,
    )
    sol = solve(p)
    roles = {(u.role, u.missing) for u in sol.unfilled}
    assert ("performer", 1) in roles and ("reserve", 1) in roles


def test_fixed_assignment_kept():
    p = problem(
        [soldier("A", baseline_score=50), soldier("B")],
        [slot("a", "guard", "2027-01-04T08:00", "2027-01-05T08:00", r=0)],
        fixed=[FixedAssignment("a", "A")],
        settings=FAST,
    )
    sol = solve(p)
    assert sol.assignments[0].soldier_id == "A"


def test_synthetic_slice_is_valid():
    """Runs on the shim too: a few days of a fictitious unit, checked by the independent verifier."""
    p = synthetic.generate(months=1, soldiers=80, seed=1)
    p.slots = p.slots[:20]
    p.settings.time_limit_seconds = 30
    sol = solve(p)
    assert sol.status in ("OPTIMAL", "FEASIBLE")
    assert sol.assignments
    assert violations(p, sol) == []


@pytest.mark.skipif(USING_SHIM, reason="full-size benchmark needs real CP-SAT")
def test_synthetic_month_is_fair_and_valid():
    p = synthetic.generate(months=1, soldiers=240, seed=1)
    p.settings.time_limit_seconds = 60
    sol = solve(p)
    assert sol.status in ("OPTIMAL", "FEASIBLE")
    assert violations(p, sol) == []
    active = {sid for sid, _ in prepare(p).pts}
    for pool in sol.pools:
        before = pstdev(s.baseline_score for s in p.soldiers if s.balance_population == pool.population and s.id in active)
        # the schedule must narrow the spread of scores inside each pool
        assert pool.stdev_after < before, pool


def test_rolling_keeps_rest_across_months():
    from mahanroster_solver.rolling import solve_rolling

    p = problem(
        [soldier("A", baseline_score=0), soldier("B", baseline_score=5)],
        [
            slot("jan", "towers", "2027-01-31T20:00", "2027-02-01T08:00", r=0),
            slot("feb", "towers", "2027-02-01T10:00", "2027-02-01T18:00", r=0),
        ],
        settings=FAST,
    )
    sol = solve_rolling(p)
    who = {a.slot_id: a.soldier_id for a in sol.assignments}
    assert who["jan"] == "A" and who["feb"] == "B"  # A is still resting on Feb 1st
    assert violations(p, sol) == []


def test_late_arrival_is_credited_instead_of_catching_up():
    from datetime import date, timedelta

    from mahanroster_solver.models import Period

    days = [date(2027, 1, 3) + timedelta(days=i) for i in range(28)]
    slots = [slot(f"d{d.day}", "towers", f"{d}T08:00", f"{d}T20:00", r=0) for d in days]
    late = soldier("D", enlistment_date=date(2027, 1, 17), credit_periods=[Period(date(2027, 1, 3), date(2027, 1, 16))])
    p = problem([soldier("A"), soldier("B"), soldier("C"), late], slots, settings=Settings(time_limit_seconds=20, workers=2))
    sol = solve(p)
    n = {s: sum(a.soldier_id == s and a.role == "performer" for a in sol.assignments) for s in "ABCD"}
    assert not sol.unfilled
    # 28 duties over 3 × 28 + 14 available days: about 8 each for A–C and 4 for D (not 7)
    assert n["D"] <= 5 and min(n["A"], n["B"], n["C"]) >= 7, n
    (c,) = sol.credits
    total = sum(a.normalized_points for a in sol.assignments)
    assert c.soldier_id == "D" and c.days == 14 and c.points == pytest.approx(total * 14 / 98, abs=0.05)


def test_pools_follow_fairness_groups():
    p = problem(
        [soldier("A", fairness_group="mandatory:x"), soldier("B", fairness_group="mandatory:x"), soldier("C", fairness_group="mandatory:y")],
        [slot("a", "towers", "2027-01-04T08:00", "2027-01-04T20:00", r=0)],
        settings=FAST,
    )
    assert sorted(ps.population for ps in solve(p).pools) == ["mandatory:x", "mandatory:y"]


def test_surprise_duty_scores_with_the_surprise_multiplier():
    s = Settings(time_limit_seconds=10, workers=2, surprise_multiplier=1.5)
    k = slot("a", "guard", "2027-01-04T08:00", "2027-01-05T08:00", r=0)
    k.is_surprise = True
    sol = solve(problem([soldier("A")], [k], settings=s))
    (a,) = sol.assignments
    assert a.points == 1.5 and a.normalized_points == 1.5


def test_published_facts_that_break_a_rule_do_not_block_new_duties():
    """Stability run: what is already published (fixed) may break a hard rule – two duties too
    close, a mandatory reserve from another gaf, over the monthly cap. Those are facts; the run
    still fills the new duty instead of failing as infeasible, and keeps them out of new choices."""
    A, B, C = soldier("A", gaf="G1"), soldier("B", gaf="G2"), soldier("C", gaf="G1")
    slots = [
        slot("f1", "guard", "2027-01-04T08:00", "2027-01-05T08:00"),
        slot("f2", "guard", "2027-01-05T10:00", "2027-01-06T10:00", r=0),  # A again, 2h after f1 (rest 12h)
        slot("new", "towers", "2027-01-05T12:00", "2027-01-06T12:00", r=0),
    ]
    fixed = [
        FixedAssignment("f1", "A"),
        FixedAssignment("f1", "B", "reserve"),  # mandatory reserve from another gaf
        FixedAssignment("f2", "A"),
    ]
    p = problem([A, B, C], slots, fixed=fixed, settings=Settings(time_limit_seconds=10, workers=2, duty_cap_per_month=1))
    sol = solve(p)
    assert sol.status in ("OPTIMAL", "FEASIBLE")
    got = {(a.slot_id, a.soldier_id, a.role) for a in sol.assignments}
    assert {("f1", "A", "performer"), ("f1", "B", "reserve"), ("f2", "A", "performer")} <= got
    new = [a.soldier_id for a in sol.assignments if a.slot_id == "new"]
    assert new and new[0] != "A"  # A is busy then; the new duty goes to someone else
    assert violations(p, sol) == []
    assert any("נשמרו כמו שהם" in w for w in sol.warnings)


def test_more_published_performers_than_needed_is_a_fact():
    """A reserve activated mid-duty: the original performer keeps the days he did and the reserve
    performs the rest – two published performers on a slot that needs one. Not a failure."""
    A, B, C = soldier("A"), soldier("B"), soldier("C")
    slots = [slot("k", "guard", "2027-01-04T08:00", "2027-01-06T08:00"), slot("new", "towers", "2027-01-10T08:00", "2027-01-11T08:00", r=0)]
    fixed = [FixedAssignment("k", "A"), FixedAssignment("k", "B")]
    sol = solve(problem([A, B, C], slots, fixed=fixed))
    assert sol.status in ("OPTIMAL", "FEASIBLE")
    got = {(a.slot_id, a.soldier_id, a.role) for a in sol.assignments}
    assert {("k", "A", "performer"), ("k", "B", "performer")} <= got
    assert [a for a in sol.assignments if a.slot_id == "new"]
    assert violations(problem([A, B, C], slots, fixed=fixed), sol) == []


def test_infeasible_run_carries_a_diagnosis():
    from mahanroster_solver.solver import diagnose

    A = soldier("A")
    # two fixed duties of A at the same time with the overlap rule on and fixed facts relaxed off:
    # force it through the penalty rule (a penalty slot for A overlapping a fixed duty is still a fact)
    slots = [slot("k1", "guard", "2027-01-04T08:00", "2027-01-05T08:00", r=0)]
    p = problem([A], slots, fixed=[FixedAssignment("k1", "A")])
    assert solve(p).status in ("OPTIMAL", "FEASIBLE")
    assert isinstance(diagnose(p), str)


def test_unfilled_slot_says_what_held_the_eligible_back():
    A = soldier("A")
    slots = [slot("k1", "guard", "2027-01-04T08:00", "2027-01-05T08:00", r=0), slot("k2", "guard", "2027-01-04T10:00", "2027-01-05T10:00", r=0)]
    sol = solve(problem([A], slots))
    assert len(sol.unfilled) == 1
    assert sol.unfilled[0].reasons.get("busy") == 1


def test_rolling_reports_duties_staffed_month_by_month():
    from mahanroster_solver.rolling import solve_rolling

    A, B = soldier("A"), soldier("B")
    slots = [slot("j", "guard", "2027-01-10T08:00", "2027-01-11T08:00", r=0), slot("f", "guard", "2027-02-10T08:00", "2027-02-11T08:00", r=0)]
    calls = []
    solve_rolling(problem([A, B], slots), on_progress=lambda *a: calls.append(a))
    assert calls[0] == (0, 2, 0, 2, "searching") and (2, 2, 2, 2, "searching") in calls
    # then the polish pass over the whole cycle
    assert calls[-1] == (2, 2, 2, 2, "polishing")
    # inside each month, better solutions report as they come
    assert any(c[4] == "improving" for c in calls)


def test_polish_evens_a_small_pool_that_month_by_month_left_uneven():
    """Six soldiers share 13 duties of different worth over six months (as מפקד תורן in 2027):
    each month alone is balanced, the cycle is not – the polish pass deals them out again."""
    from datetime import date

    from mahanroster_solver.models import TaskType
    from mahanroster_solver.rolling import solve_rolling
    from mahanroster_solver.verify import violations

    light, heavy, top = TaskType("l", "קל", 1.0, min_rest_hours=12), TaskType("h", "כבד", 2.0, min_rest_hours=12), TaskType("t", "חג", 2.5, min_rest_hours=12)
    plan = [("01-04", "l"), ("01-19", "l"), ("02-04", "l"), ("02-15", "h"), ("03-01", "l"), ("03-18", "l"), ("03-29", "h"),
            ("04-15", "l"), ("04-26", "h"), ("05-13", "t"), ("05-24", "h"), ("06-08", "l"), ("06-24", "l")]
    # weekdays only (Mon–Thu), so weekend units play no part
    slots = [slot(f"s{i}", t, f"2027-{d}T08:00", f"2027-{d}T20:00", r=0) for i, (d, t) in enumerate(plan)]
    team = [soldier(c) for c in "ABCDEF"]
    p = problem(team, slots, tasks=(light, heavy, top), settings=Settings(time_limit_seconds=30, workers=2))
    p.cycle_end = date(2027, 6, 30)
    sol = solve_rolling(p)
    assert not sol.unfilled and violations(p, sol) == []
    pts = {c: sum(a.normalized_points for a in sol.assignments if a.soldier_id == c) for c in "ABCDEF"}
    # 18.5 points: the best is five at 3.0 and one at 3.5
    assert max(pts.values()) - min(pts.values()) <= 1.0, pts


def test_moves_take_regular_duties_off_those_with_a_heavy_holiday_duty():
    """Three got two regular duties and a 6-point holiday one (8), three only two regular (2):
    the regular duties move from the first to the second."""
    from mahanroster_solver.models import TaskType
    from mahanroster_solver.rolling import _pool_state, move_duties
    from mahanroster_solver.solver import prepare

    light, heavy = TaskType("l", "רגיל", 1.0, min_rest_hours=12), TaskType("h", "חג", 6.0, min_rest_hours=12)
    days = [f"2027-01-{d:02d}" for d in (4, 5, 6, 7, 11, 12, 13, 14, 18, 19, 20, 21)]  # weekdays
    slots = [slot(f"l{i}", "l", f"{d}T08:00", f"{d}T20:00", r=0) for i, d in enumerate(days)]
    slots += [slot(f"h{i}", "h", f"2027-01-{d}T08:00", f"2027-01-{d}T20:00", r=0) for i, d in enumerate((25, 26, 27))]
    team = [soldier(c) for c in "ABCDEF"]
    p = problem(team, slots, tasks=(light, heavy), settings=FAST)
    chosen = [(c, f"l{i}", "performer") for i, c in enumerate("AABBCCDDEEFF")] + [(c, f"h{i}", "performer") for i, c in enumerate("ABC")]
    prep = prepare(p)
    before, _ = _pool_state(p, prep, chosen, {}, list("ABCDEF"))
    assert max(before.values()) == 8 and min(before.values()) == 2
    import time

    moved = move_duties(p, prep, chosen, {}, list("ABCDEF"), deadline=time.time() + 10)
    after, _ = _pool_state(p, prep, moved, {}, list("ABCDEF"))
    assert max(after.values()) == 6 and min(after.values()) == 4, after
    assert violations(p, solution_from(p, moved)) == []


def test_duties_spread_over_weeks_not_in_a_row():
    # a Wednesday guard in each of 4 weeks; A is behind and takes two of them – not in a row
    weds = ["2027-01-06", "2027-01-13", "2027-01-20", "2027-01-27"]
    slots = [slot(f"w{i}", "guard", f"{d}T13:00", f"{d}T20:00", r=0) for i, d in enumerate(weds)]
    p = problem([soldier("A", baseline_score=0), soldier("B", baseline_score=1), soldier("C", baseline_score=1)], slots, settings=FAST)
    got = {a.slot_id: a.soldier_id for a in solve(p).assignments}  # one run (the comprehension used to solve per week)
    order = [got[f"w{i}"] for i in range(4)]
    assert order.count("A") == 2
    assert all(order[i] != order[i + 1] for i in range(3)), order


def test_update_run_keeps_the_draft_where_it_holds_and_repairs_the_rest():
    from dataclasses import replace

    from mahanroster_solver.models import Absence, FixedAssignment
    from mahanroster_solver.rolling import solve_rolling

    days = [f"2027-01-{d:02d}" for d in range(4, 29, 3)] + [f"2027-02-{d:02d}" for d in range(1, 26, 3)]
    slots = [slot(f"g{i}", "guard", f"{d}T08:00", f"{d}T20:00", r=1) for i, d in enumerate(days)]
    p = problem([soldier(x) for x in "ABCDEF"], slots, settings=FAST)
    first = solve_rolling(p)
    assert not first.unfilled and violations(p, first) == []
    draft = [FixedAssignment(a.slot_id, a.soldier_id, a.role) for a in first.assignments]

    # A is away in February now: his February duties must go, January stays as it was
    from .helpers import dt

    away = Absence("A", dt("2027-02-01T00:00"), dt("2027-03-01T00:00"))
    upd = replace(p, absences=[away], start=draft)
    sol = solve_rolling(upd)
    assert not sol.unfilled and violations(upd, sol) == []
    jan = lambda s: {(a.slot_id, a.soldier_id, a.role) for a in s.assignments if a.slot_id in {k.id for k in slots[:9]}}  # noqa: E731
    assert jan(sol) == jan(first) or any("הועברו לאיזון" in w and not w.endswith(" 0 הועברו לאיזון") for w in sol.warnings)
    assert not any(a.soldier_id == "A" and a.slot_id in {k.id for k in slots[9:]} for a in sol.assignments)
    assert sol.warnings[0].startswith("עדכון שיבוץ:")


def test_holiday_fairness_looks_only_at_eves():
    # 2027-04-21 is ערב פסח, 2027-04-22 פסח. With the eves given, only the eve counts:
    # A (lowest) did an eve this year – he gets the holiday itself, not the eve
    soldiers = [soldier("A", baseline_score=0, recent_holiday=True), soldier("B", baseline_score=4), soldier("C", baseline_score=6)]
    eve = slot("e", "guard", "2027-04-21T08:00", "2027-04-21T20:00", r=0)
    day = slot("d", "guard", "2027-04-22T08:00", "2027-04-22T20:00", r=0)
    hol = [date(2027, 4, 21), date(2027, 4, 22)]
    p = problem(soldiers, [eve], settings=FAST, holidays=hol, holiday_eves=[date(2027, 4, 21)])
    assert [a.soldier_id for a in solve(p).assignments] == ["B"]
    p = problem(soldiers, [day], settings=FAST, holidays=hol, holiday_eves=[date(2027, 4, 21)])
    assert [a.soldier_id for a in solve(p).assignments] == ["A"]


def test_relief_soldier_below_the_level_still_gets_duties():
    """2.83.2: a כונן (×0.7) whose score is below the pool's level got no duty at all – the
    staircase charged his duties 1/0.7 more. He must end near the level like anyone else."""
    from datetime import timedelta

    from mahanroster_solver.models import LoadRolePeriod

    t = TaskType("t", "t", 4.0, min_rest_hours=12)
    ss = [soldier(f"S{i}", baseline_score=b) for i, b in enumerate([250, 250, 255, 260, 262, 265, 268, 270, 272, 275])]
    ss.append(soldier("R", baseline_score=277.7, load_roles=[LoadRolePeriod(0.7, date(2020, 1, 1))]))
    start = datetime(2027, 1, 3, 8)
    sl = []
    for i in range(56):
        a = start + timedelta(hours=24 * (i // 2) + (12 if i % 2 else 0))
        sl.append(slot(f"k{i}", "t", a.isoformat(), (a + timedelta(hours=4)).isoformat(), r=0))
    sol = solve(problem(ss, sl, tasks=(t,), settings=replace(FAST, time_limit_seconds=15)))
    e = {s.id: s.baseline_score for s in ss}
    for a in sol.assignments:
        e[a.soldier_id] += a.normalized_points
    others = [v for k, v in e.items() if k != "R"]
    assert e["R"] > 277.7  # he got duties
    assert e["R"] >= min(others) - 1  # and is not left below everyone


def _light_and_heavy(days: int, duty_count: float):
    """Six soldiers; only three may take the heavy duty, all may take the light one."""
    from collections import Counter
    from datetime import timedelta

    heavy = TaskType("h", "כבדה", 3.0, min_rest_hours=12, rank_min=3)
    light = TaskType("l", "קלה", 1.0, min_rest_hours=12)
    ss = [soldier(n, rank_order=3) for n in "ABC"] + [soldier(n, rank_order=2) for n in "DEF"]
    start = datetime(2027, 1, 3, 8)
    sl = []
    for i in range(days):
        a = start + timedelta(days=i)
        sl.append(slot(f"k{i}", "h" if i % 4 == 0 else "l", a.isoformat(), (a + timedelta(hours=8)).isoformat(), r=0))
    st = replace(FAST, time_limit_seconds=20)
    st = replace(st, weights=replace(st.weights, duty_count=duty_count))
    p = problem(ss, sl, tasks=(heavy, light), settings=st)
    return p, Counter


def test_duty_count_is_balanced_beside_the_points():
    """2.87: those who may take only the light duty got 5–6 duties against 2–3 of the others
    (equal points). The count is balanced too: within ±1 of each one's target."""
    p, Counter = _light_and_heavy(24, 0)
    sol = solve(p)
    n = Counter(a.soldier_id for a in sol.assignments)
    assert max(n.values()) - min(n.values()) >= 3  # points only: a wide count gap
    p, Counter = _light_and_heavy(24, 10)
    sol = solve(p)
    n = Counter(a.soldier_id for a in sol.assignments)
    assert violations(p, sol) == []
    assert max(n.values()) - min(n.values()) <= 2
    assert all(abs(n[s] - t) <= 1 for s, t in sol.duty_targets.items())


def test_duty_count_target_follows_the_points_needed():
    """One far behind in points still catches up: his target is higher, not the pool's average."""
    from collections import Counter
    from datetime import timedelta

    ss = [soldier("low", baseline_score=0)] + [soldier(f"S{i}", baseline_score=6) for i in range(4)]
    start = datetime(2027, 1, 3, 8)
    sl = [slot(f"k{i}", "towers", (start + timedelta(days=i)).isoformat(), (start + timedelta(days=i, hours=8)).isoformat(), r=0)
          for i in range(15)]
    sol = solve(problem(ss, sl, settings=replace(FAST, time_limit_seconds=15)))
    n = Counter(a.soldier_id for a in sol.assignments)
    assert sol.duty_targets["low"] > sol.duty_targets["S0"]
    assert n["low"] > max(n[f"S{i}"] for i in range(4))


def test_rolling_carries_the_duty_count():
    """Month by month, the count and its target carry over, and polishing keeps the counts."""
    from mahanroster_solver.rolling import solve_rolling

    p, Counter = _light_and_heavy(56, 10)
    sol = solve_rolling(p)
    n = Counter(a.soldier_id for a in sol.assignments)
    assert violations(p, sol) == []
    assert round(sum(sol.duty_targets.values())) == sum(n.values())
    assert max(n.values()) - min(n.values()) <= 3


def _two_types(on: bool):
    """Six soldiers, a daily duty and a rarer one on every fourth day – both open to all."""
    from datetime import timedelta

    a_t = TaskType("a", "אבטחה", 1.0, min_rest_hours=12)
    b_t = TaskType("b", "מטבח", 1.0, min_rest_hours=12)
    ss = [soldier(f"S{i}") for i in range(6)]
    start = datetime(2027, 1, 3, 8)
    sl = []
    for i in range(28):
        a = start + timedelta(days=i)
        sl.append(slot(f"a{i}", "a", a.isoformat(), (a + timedelta(hours=8)).isoformat(), r=0))
        if i % 4 == 1:
            sl.append(slot(f"b{i}", "b", (a + timedelta(hours=10)).isoformat(), (a + timedelta(hours=14)).isoformat(), r=0))
    st = replace(FAST, time_limit_seconds=15)
    if not on:
        st = replace(st, weights=replace(st.weights, type_missing=0, type_over=0, spacing=0))
    return problem(ss, sl, tasks=(a_t, b_t), settings=st)


def test_each_one_gets_of_every_type_open_to_him():
    """2.88: everyone did only the common duty. Each one now gets at least one of each type due to him
    (swaps after the solve that keep the balance)."""
    from collections import defaultdict

    from mahanroster_solver.rolling import solve_rolling

    p = _two_types(True)
    sol = solve_rolling(p)
    assert violations(p, sol) == []
    kinds = defaultdict(set)
    task = {k.id: k.task_type_id for k in p.slots}
    for a in sol.assignments:
        kinds[a.soldier_id].add(task[a.slot_id])
    assert all(kinds[s.id] == {"a", "b"} for s in p.soldiers)


def test_duties_are_spread_out():
    """2.88: a soldier's duties as far apart as his goal allows – no runs of days in a row."""
    from collections import defaultdict

    from mahanroster_solver.rolling import solve_rolling

    def closest(on):
        p = _two_types(on)
        sol = solve_rolling(p)
        days = defaultdict(list)
        start = {k.id: k.starts_at.date() for k in p.slots}
        for a in sol.assignments:
            days[a.soldier_id].append(start[a.slot_id])
        gaps = [(b - a).days for d in days.values() for a, b in zip(sorted(d), sorted(d)[1:])]
        return sum(1 for g in gaps if g <= 1)

    assert closest(True) < closest(False)


def test_never_back_to_back_even_without_rest():
    """2.89.3: a week-long duty with no rest in the catalog still may not be followed straight away
    by another one of the same soldier – also across months and in the independent check."""
    from mahanroster_solver.rolling import solve_rolling

    week = TaskType("wk", "אבטחה – שבוע", 7.0, min_rest_hours=0)
    p = problem(
        [soldier("A", baseline_score=0), soldier("B", baseline_score=30)],
        [
            slot("w1", "wk", "2027-01-27T08:00", "2027-02-03T08:00", r=0),
            slot("w2", "wk", "2027-02-03T08:00", "2027-02-10T08:00", r=0),
        ],
        tasks=(week,),
        settings=FAST,
    )
    sol = solve_rolling(p)
    who = {a.slot_id: a.soldier_id for a in sol.assignments}
    assert who["w1"] != who["w2"]
    assert violations(p, sol) == []
    # the checker itself flags the pair
    from mahanroster_solver.models import AssignmentOut  # noqa: F401
    bad = replace(sol, assignments=[replace(a, soldier_id="A") for a in sol.assignments])
    assert any("מנוחה" in v for v in violations(p, bad))


def test_min_gap_between_duties_holds_for_reserves_and_across_months():
    """2.92: with a minimum gap of 7 days, two duties (a reserve too) of one soldier are a week apart."""
    from mahanroster_solver.rolling import solve_rolling

    week = TaskType("wk", "אבטחה – שבוע", 7.0, min_rest_hours=0)
    s = replace(FAST, min_gap_days=7)
    p = problem(
        [soldier("A", baseline_score=0), soldier("B", baseline_score=30), soldier("C", baseline_score=60)],
        [
            slot("w1", "wk", "2027-01-27T08:00", "2027-02-03T08:00", r=0),
            slot("w2", "wk", "2027-02-06T08:00", "2027-02-13T08:00", r=1),
        ],
        tasks=(week,),
        settings=s,
    )
    sol = solve_rolling(p)
    by_slot = defaultdict(set)
    for a in sol.assignments:
        by_slot[a.slot_id].add(a.soldier_id)
    assert not by_slot["w1"] & by_slot["w2"]
    assert violations(p, sol) == []
    # 3 days apart is not enough – the checker flags it
    bad = replace(sol, assignments=[replace(a, soldier_id="A") if a.slot_id in ("w1", "w2") and a.role == "performer" else a for a in sol.assignments])
    assert any("מנוחה" in v for v in violations(p, bad))


def test_best_of_attempts_and_never_worse_than_the_draft():
    """2.94: a run keeps the best of its attempts by the draft checks' measures, and hands back the
    draft as it is when the draft is better than anything it found."""
    from mahanroster_solver.best import solve_best
    from mahanroster_solver.models import FixedAssignment
    from mahanroster_solver.quality import quality

    guard = TaskType("g", "שמירה", 1.0, min_rest_hours=12)
    sol_ids = [soldier(c, baseline_score=0) for c in "ABCD"]
    slots = [slot(f"k{i}", "g", f"2027-01-{3 + 2 * i:02d}T08:00", f"2027-01-{3 + 2 * i:02d}T20:00", r=0) for i in range(8)]
    p = problem(sol_ids, slots, tasks=(guard,), settings=replace(FAST, attempts=3, total_seconds=60))
    seen = []
    sol = solve_best(p, on_attempt=lambda i, n, b: seen.append((i, n)))
    q = quality(p, sol)
    assert q.violations == 0 and q.missing_performers == 0
    assert seen and seen[0] == (1, 3)
    if q.perfect():
        assert len(seen) == 1  # a perfect first attempt ends the run



def test_a_run_never_hands_back_worse_than_the_draft(monkeypatch):
    """2.94: when every attempt is worse than the draft (here: the engine leaves a duty empty), the
    draft comes back as it is, with a note; and the attempts stop at a perfect one."""
    from mahanroster_solver import best
    from mahanroster_solver.models import FixedAssignment

    guard = TaskType("g", "שמירה", 1.0, min_rest_hours=12)
    people = [soldier(c, baseline_score=0) for c in "ABCD"]
    slots = [slot(f"k{i}", "g", f"2027-01-{3 + 2 * i:02d}T08:00", f"2027-01-{3 + 2 * i:02d}T20:00", r=0) for i in range(4)]
    draft = [FixedAssignment(k.id, "ABCD"[i]) for i, k in enumerate(slots)]
    p = problem(people, slots, tasks=(guard,), settings=replace(FAST, attempts=3, total_seconds=60))
    p = replace(p, baseline=draft)
    real = best.solve_rolling
    calls = []

    def worse(prob, **kw):
        calls.append(prob.settings.random_seed)
        sol = real(prob, **kw)
        return replace(sol, assignments=[a for a in sol.assignments if a.slot_id != "k0"])  # one duty left empty

    monkeypatch.setattr(best, "solve_rolling", worse)
    # the anomaly stage (2.99) would repair the empty duty – here the attempts alone are measured
    monkeypatch.setattr(best, "_anomaly_stage", lambda prob, prep, b, q, *a: (b, q, None))
    out = best.solve_best(p)
    assert len(calls) == 3 and len(set(calls)) == 3  # three attempts, each another seed
    assert sorted((a.slot_id, a.soldier_id) for a in out.assignments) == sorted((f.slot_id, f.soldier_id) for f in draft)
    assert any("הטיוטה נשמרה" in w for w in out.warnings)
    # the run's own best stays at hand, to take anyway (2.96.1)
    assert out.alternative and out.alternative["status"] in ("OPTIMAL", "FEASIBLE")
    assert not any(a["slot_id"] == "k0" for a in out.alternative["assignments"])

    # the real engine on the same problem: perfect at once, so one attempt only
    monkeypatch.setattr(best, "solve_rolling", lambda prob, **kw: (calls.append(-1), real(prob, **kw))[1])
    calls.clear()
    out = best.solve_best(replace(p, baseline=[]))
    assert calls == [-1] and not any("הטיוטה נשמרה" in w for w in out.warnings)


def test_quality_balance_as_the_board():
    """2.96.1: a gap counts only beyond both the tolerance (% of the peers' mean) and one duty."""
    from mahanroster_solver.models import AssignmentOut, Solution
    from mahanroster_solver.quality import quality

    guard = TaskType("g", "שמירה", 1.0, min_rest_hours=0)
    people = [soldier("A", baseline_score=100), soldier("B", baseline_score=100), soldier("C", baseline_score=100)]
    k = [slot(f"k{i}", "g", f"2027-01-{3 + 2 * i:02d}T08:00", f"2027-01-{3 + 2 * i:02d}T20:00", r=0) for i in range(3)]
    p = problem(people, k, tasks=(guard,), settings=replace(FAST, fairness_tolerance_pct=20))

    def sol(who):
        return Solution("c", "FEASIBLE", 0, 0, assignments=[AssignmentOut(k[i].id, s, "performer", 10, 10, "") for i, s in enumerate(who)])

    # A: 130 vs mean 110 – 20 points off: within 20% of 110 (22)
    assert quality(p, sol("AAA")).balance_outliers == 0
    p5 = replace(p, settings=replace(p.settings, fairness_tolerance_pct=5))
    # with 5%: beyond 5.5 and beyond one duty (10) – A and the two at 100 (10 below… exactly 10: not beyond)
    assert quality(p5, sol("AAA")).balance_outliers == 1


def test_holiday_eve_once_a_year_is_a_hard_rule():
    """2.98: one who did an eve in the year before takes none; nobody takes two in the cycle – a
    reserve counts as if activated, across months too. Rather empty than broken."""
    from mahanroster_solver.rolling import solve_rolling
    from mahanroster_solver.models import AssignmentOut, Solution

    guard = TaskType("g", "שמירה", 1.0, min_rest_hours=0)
    people = [soldier("A", baseline_score=0, recent_holiday=True), soldier("B", baseline_score=50), soldier("C", baseline_score=50)]
    eves = [date(2027, 1, 10), date(2027, 2, 20)]
    k = [slot("e1", "g", "2027-01-10T08:00", "2027-01-10T20:00", r=1), slot("e2", "g", "2027-02-20T08:00", "2027-02-20T20:00", r=1)]
    p = problem(people, k, tasks=(guard,), settings=FAST, holiday_eves=eves)
    sol = solve_rolling(p)
    on = defaultdict(list)
    for a in sol.assignments:
        on[a.soldier_id].append(a.slot_id)
    assert not on["A"]  # did one in the past year
    assert all(len(v) <= 1 for v in on.values())  # B and C: one eve each, performer or reserve
    assert sum(u.missing for u in sol.unfilled) == 2  # two places stay empty rather than break the rule
    assert violations(p, sol) == []
    # the checker flags two eves of one soldier
    bad = Solution("t", "FEASIBLE", 0, 0, assignments=[AssignmentOut("e1", "B", "performer", 1, 1, ""), AssignmentOut("e2", "B", "reserve", 0, 0, "")])
    assert any("ערב חג" in v for v in violations(p, bad))


def test_a_draft_that_breaks_a_new_rule_is_not_kept():
    """2.98.1: the draft holds an eve duty of one who is no longer eligible for it (the rule became
    hard) – the run neither fails on scoring it nor keeps it."""
    from mahanroster_solver.best import solve_best
    from mahanroster_solver.models import FixedAssignment

    guard = TaskType("g", "שמירה", 1.0, min_rest_hours=0)
    people = [soldier("A", baseline_score=0, recent_holiday=True), soldier("B", baseline_score=50)]
    k = [slot("e1", "g", "2027-01-10T08:00", "2027-01-10T20:00", r=0)]
    p = problem(people, k, tasks=(guard,), settings=FAST, holiday_eves=[date(2027, 1, 10)], baseline=[FixedAssignment("e1", "A")])
    out = solve_best(p)
    assert [(a.slot_id, a.soldier_id) for a in out.assignments] == [("e1", "B")]
    assert not any("הטיוטה נשמרה" in w for w in out.warnings)


def test_anomaly_stage_reaches_the_floor_and_proves_it(monkeypatch):
    """2.99: when the attempts leave a soldier off his duty count, the last stage over the whole
    cycle finds the schedule with the fewest anomalies, and says it is proven."""
    from mahanroster_solver import best
    from mahanroster_solver.quality import quality

    guard = TaskType("g", "שמירה", 1.0, min_rest_hours=12)
    people = [soldier(c, baseline_score=0) for c in "ABCD"]
    slots = [slot(f"k{i}", "g", f"2027-01-{3 + 2 * i:02d}T08:00", f"2027-01-{3 + 2 * i:02d}T20:00", r=0) for i in range(8)]
    p = problem(people, slots, tasks=(guard,), settings=replace(FAST, attempts=1, total_seconds=60))
    real = best.solve_rolling

    def lopsided(prob, **kw):  # a valid schedule, but A does half the duties
        sol = real(prob, **kw)
        return replace(sol, assignments=[replace(a, soldier_id="A") if a.slot_id in ("k0", "k2", "k4", "k6") else
                                         replace(a, soldier_id="BCD"[int(a.slot_id[1]) // 2 % 3]) for a in sol.assignments])

    monkeypatch.setattr(best, "solve_rolling", lopsided)
    out = best.solve_best(p)
    q = quality(p, out)
    assert q.violations == 0 and q.count_off == 0
    assert out.anomaly_floor == {"proven": True, "balance_outliers": 0, "count_off": 0, "heavy_weekends": 0, "consecutive_weekends": 0, "reasons": {}}


def test_anomaly_floor_unavoidable_with_a_reason():
    """2.99: duties only one soldier can do keep him far above his target – the floor says so, and
    why, and the schedule has no more anomalies than it."""
    from mahanroster_solver.best import solve_best
    from mahanroster_solver.quality import quality

    guard = TaskType("g", "שמירה", 1.0, min_rest_hours=0)
    solo = TaskType("s", "שער", 1.0, min_rest_hours=0, service_restriction="career")
    people = [soldier("A", baseline_score=0, service_type="career")] + [soldier(c, baseline_score=0) for c in "BCD"]
    slots = [slot(f"s{i}", "s", f"2027-01-{3 + i:02d}T08:00", f"2027-01-{3 + i:02d}T12:00", r=0) for i in range(8)]
    slots += [slot(f"g{i}", "g", f"2027-01-{3 + i:02d}T14:00", f"2027-01-{3 + i:02d}T18:00", r=0) for i in range(4)]
    p = problem(people, slots, tasks=(guard, solo), settings=replace(FAST, attempts=1, total_seconds=60))
    out = solve_best(p)
    q = quality(p, out)
    f = out.anomaly_floor
    assert q.violations == 0 and q.missing_performers == 0
    if q.count_off:
        assert f and f["proven"] and f["count_off"] == q.count_off
        if "A" in out.duty_targets and abs(sum(1 for a in out.assignments if a.soldier_id == "A") - out.duty_targets["A"]) > 1:
            assert "רק הוא כשיר" in f["reasons"].get("A", "")


def test_annual_task_goes_to_who_did_it_longest_ago():
    """3.1: an annual task (אמ״ת/הגנ״ש) – not to one who did one within the year while another fits;
    among the rest, the one whose last was longest ago (or never) first."""
    from datetime import date
    from mahanroster_solver.best import solve_best
    from mahanroster_solver.quality import quality

    amat = TaskType("a", "אמ״ת", 4.0, min_rest_hours=0)
    people = [soldier(c, baseline_score=0) for c in "ABC"]
    k = slot("k1", "a", "2027-01-10T08:00", "2027-01-10T20:00", r=0)
    last = {"A": date(2026, 6, 1), "B": date(2025, 2, 1)}   # A: within the year; B: long ago; C: just past
    last["C"] = date(2025, 12, 1)
    p = problem(people, [k], tasks=(amat,), annual_slots=["k1"], annual_last=last,
                settings=replace(FAST, attempts=1, total_seconds=30))
    out = solve_best(p)
    who = [a.soldier_id for a in out.assignments if a.role == "performer"]
    assert who == ["B"], who
    assert quality(p, out).annual_repeats == 0


def test_annual_task_repeat_only_when_no_one_else_fits():
    """3.1: hard with a fallback – when the only one who fits did one within the year, he still gets
    it (the slot is not left empty), and the quality counts it."""
    from datetime import date
    from mahanroster_solver.best import solve_best
    from mahanroster_solver.quality import quality

    amat = TaskType("a", "אמ״ת", 4.0, min_rest_hours=0)
    k = slot("k1", "a", "2027-01-10T08:00", "2027-01-10T20:00", r=0)
    p = problem([soldier("A", baseline_score=0)], [k], tasks=(amat,), annual_slots=["k1"],
                annual_last={"A": date(2026, 9, 1)}, settings=replace(FAST, attempts=1, total_seconds=30))
    out = solve_best(p)
    assert [a.soldier_id for a in out.assignments] == ["A"] and not out.unfilled
    assert quality(p, out).annual_repeats == 1


def test_annual_task_twice_in_a_cycle_goes_to_two():
    """3.1: two annual tasks in one cycle go to two people, even when one is far behind in score."""
    from mahanroster_solver.best import solve_best

    amat = TaskType("a", "אמ״ת", 4.0, min_rest_hours=0)
    people = [soldier("A", baseline_score=0), soldier("B", baseline_score=50)]
    ks = [slot("k1", "a", "2027-01-05T08:00", "2027-01-05T20:00", r=0),
          slot("k2", "a", "2027-01-20T08:00", "2027-01-20T20:00", r=0)]
    p = problem(people, ks, tasks=(amat,), annual_slots=["k1", "k2"], settings=replace(FAST, attempts=1, total_seconds=30))
    out = solve_best(p)
    assert sorted(a.soldier_id for a in out.assignments if a.role == "performer") == ["A", "B"]


def test_load_cap_spreads_a_low_score_over_cycles():
    """3.2: one far below his group in score doesn't get all the duties at once – at most the group's
    mean + over (at least min); the rest of his gap waits for the next cycles."""
    from mahanroster_solver.best import solve_best
    from mahanroster_solver.quality import quality

    guard = TaskType("g", "שמירה", 1.0, min_rest_hours=0)
    people = [soldier("A", baseline_score=0)] + [soldier(c, baseline_score=40) for c in "BCDEF"]
    slots = [slot(f"k{i}", "g", f"2027-01-{3 + 2 * i:02d}T08:00", f"2027-01-{3 + 2 * i:02d}T20:00", r=0) for i in range(8)]
    base = replace(FAST, attempts=1, total_seconds=40)
    free = solve_best(problem(people, slots, tasks=(guard,), settings=base))
    a_free = sum(1 for x in free.assignments if x.soldier_id == "A")
    capped_p = problem(people, slots, tasks=(guard,), settings=replace(base, load_cap_over=1, load_cap_min=2))
    capped = solve_best(capped_p)
    a_cap = sum(1 for x in capped.assignments if x.soldier_id == "A")
    assert a_free > 3, a_free                     # without the cap he takes most of them
    assert a_cap <= max(8 / 6 + 1, 2), a_cap     # the group's mean (8/6) + 1
    q = quality(capped_p, capped)
    assert q.load_excess == 0 and q.missing_performers == 0
    assert capped.duty_targets["A"] <= max(8 / 6 + 1, 2) + 0.01  # his target is capped too


def test_a_duty_goes_to_the_lower_one_free_for_it():
    """3.4: the draft check's "out of turn" – a lower member of the pool, free and eligible, lower by
    more than the duty is worth – is closed after the run; not when he is at his duty target, nor when
    it would give him a weekend right after his."""
    from mahanroster_solver.rolling import close_gaps
    from mahanroster_solver.solver import prepare

    p = problem(
        [soldier("A", baseline_score=10), soldier("B", baseline_score=7), soldier("C", baseline_score=9)],
        [slot("d1", "towers", "2027-01-05T08:00", "2027-01-06T08:00", r=0),
         slot("d2", "towers", "2027-01-20T08:00", "2027-01-21T08:00", r=0)],
        settings=FAST,
    )
    prep = prepare(p)
    chosen = [("A", "d1", "performer"), ("C", "d2", "performer")]
    out, n = close_gaps(p, prep, chosen, {}, {}, deadline=1e18)
    # A (11) is above B (7) by more than the duty's 1 point: d1 moves to B
    assert ("B", "d1", "performer") in out and n >= 1
    # without it the one who has it drops more than one under his target – stays
    out, n = close_gaps(p, prep, chosen, {}, {"A": 2.0, "C": 2.0}, deadline=1e18)
    assert n == 0 and out == chosen
    # the gap no bigger than the duty: nothing to close
    q = replace(p, soldiers=[soldier("A", baseline_score=7), soldier("B", baseline_score=7), soldier("C", baseline_score=9)])
    out, n = close_gaps(q, prepare(q), [("A", "d1", "performer")], {}, {}, deadline=1e18)
    assert n == 0
    # 3.4.3: a qualifying duty does not pass from one with priority (A, a qualifying exemption) to one without (B)
    q = replace(p, soldiers=[soldier("A", baseline_score=10, qualifies_day_only=True), soldier("B", baseline_score=7), soldier("C", baseline_score=10.5, qualifies_day_only=True)],
                task_types=[replace(t, qualifying_duty=True) if t.id == "towers" else t for t in p.task_types])
    qp = prepare(q)
    assert ("B", "d1") in qp.non_priority and ("A", "d1") not in qp.non_priority
    out, n = close_gaps(q, qp, [("A", "d1", "performer")], {}, {}, deadline=1e18)
    assert n == 0
    # 3.4.2: just over the duty (8.3 against 7) would only turn them around – under 1.5 duties, kept
    q = replace(p, soldiers=[soldier("A", baseline_score=7.3), soldier("B", baseline_score=7), soldier("C", baseline_score=9)])
    out, n = close_gaps(q, prepare(q), [("A", "d1", "performer")], {}, {}, deadline=1e18)
    assert n == 0


def test_no_duty_out_of_turn_after_the_last_stage():
    """3.4.4: the last stage solves the cycle again as one model – the passes after the model run on
    its schedule too, so a full run hands back nothing out of turn."""
    import time

    from mahanroster_solver import best as B
    from mahanroster_solver.rolling import close_gaps
    from mahanroster_solver.solver import prepare

    soldiers = [soldier(f"S{i}", baseline_score=float(i % 5)) for i in range(8)]
    slots = [slot(f"d{i}", "towers", f"2027-01-{3 + 3 * i:02d}T08:00", f"2027-01-{4 + 3 * i:02d}T08:00", r=0) for i in range(9)]
    p = problem(soldiers, slots, settings=replace(FAST, attempts=1, total_seconds=20))
    sol = B.solve_best(p)
    prep = prepare(p)
    chosen = [(a.soldier_id, a.slot_id, a.role) for a in sol.assignments]
    _, n = close_gaps(p, prep, chosen, {c.soldier_id: c.points for c in sol.credits}, dict(sol.duty_targets), deadline=time.time() + 10)
    assert n == 0


def test_a_rank_list_is_by_rank():
    """3.4.8: two ranks with one order – a slot listing one does not open it to the other."""
    from mahanroster_solver.solver import prepare

    lt = soldier("LT", rank_order=10, rank_id="r-lt")
    ac = soldier("AC", rank_order=10, rank_id="r-ac")
    p = problem([lt, ac], [slot("d1", "towers", "2027-01-05T08:00", "2027-01-06T08:00", r=0,
                                allowed_ranks=[10], allowed_rank_ids=["r-lt"])], settings=FAST)
    prep = prepare(p)
    assert ("LT", "d1") in prep.pts and ("AC", "d1") not in prep.pts


def test_close_gaps_probe_says_what_stops_a_move():
    """3.4.11: the run's log says, for a duty the check still calls out of turn, what stopped the engine."""
    from mahanroster_solver.rolling import close_gaps
    from mahanroster_solver.solver import prepare

    p = problem([soldier("A", baseline_score=10), soldier("B", baseline_score=7)],
                [slot("d1", "towers", "2027-01-05T08:00", "2027-01-06T08:00", r=0)], settings=FAST)
    prep = prepare(p)
    chosen = [("A", "d1", "performer")]
    assert close_gaps(p, prep, chosen, {}, {}, deadline=1e18, probe=("d1", "A", "B")) == []
    why = close_gaps(p, prep, chosen, {}, {"A": 2.0}, deadline=1e18, probe=("d1", "A", "B"))
    assert any("giver under target" in w for w in why)


def test_priority_only_duty_reserve_only_with_priority_own_gaf_first():
    """"רק לבעלי פטור" (3.7.0): performer and reserve only from those with priority; the reserve from the
    performer's gaf when one can, else from another gaf (even mandatory); none – left empty."""
    day = ("2027-01-04T08:30", "2027-01-04T16:30")
    P1, P2 = soldier("P1", gaf="G1", qualifies_day_only=True), soldier("P2", gaf="G1", qualifies_day_only=True, baseline_score=4)
    Q = soldier("Q", gaf="G2", qualifies_day_only=True, baseline_score=2)
    A = soldier("A", gaf="G1", baseline_score=-20)  # lowest of all, same gaf – but no priority
    # two with priority in the gaf: both from it
    p = problem([P1, P2, Q, A], [slot("d", "day", *day)], settings=FAST, priority_only_tasks=["day"])
    sol = solve(p)
    roles = {a.soldier_id: a.role for a in sol.assignments}
    assert roles == {"P1": "performer", "P2": "reserve"} and violations(p, sol) == []
    # one in the gaf: the reserve from another gaf, not A
    p = problem([P1, Q, A], [slot("d", "day", *day)], settings=FAST, priority_only_tasks=["day"])
    sol = solve(p)
    assert {a.soldier_id for a in sol.assignments} == {"P1", "Q"} and violations(p, sol) == []
    # one with priority only: the reserve stays empty
    p = problem([P1, A], [slot("d", "day", *day)], settings=FAST, priority_only_tasks=["day"])
    sol = solve(p)
    assert [a.soldier_id for a in sol.assignments] == ["P1"] and sol.unfilled
    # the same duty without the switch: A, of the gaf, as reserve (as before)
    sol = solve(problem([P1, A], [slot("d", "day", *day)], settings=FAST))
    assert {a.soldier_id for a in sol.assignments} == {"P1", "A"}


def test_priority_only_duty_any_exemption_in_force_counts():
    """3.7.1: in a duty "רק לבעלי פטור", a holder of any exemption in force (here – from guard duty
    only) has priority; one whose exemption ended does not."""
    from mahanroster_solver.models import Exemption
    day = ("2027-01-04T08:30", "2027-01-04T16:30")
    E = soldier("E", gaf="G1", baseline_score=10)
    F = soldier("F", gaf="G1", baseline_score=5)
    A = soldier("A", gaf="G1", baseline_score=-20)
    ex = [Exemption("E", date(2027, 1, 1), date(2027, 1, 31), excluded_task_type_ids=["guard"]),
          Exemption("F", date(2027, 1, 4), date(2027, 1, 4), excluded_task_type_ids=["guard"]),
          Exemption("A", date(2026, 12, 1), date(2027, 1, 2), excluded_task_type_ids=["guard"])]
    p = problem([E, F, A], [slot("d", "day", *day)], settings=FAST, priority_only_tasks=["day"], exemptions=ex)
    sol = solve(p)
    assert {a.soldier_id: a.role for a in sol.assignments} == {"F": "performer", "E": "reserve"} and violations(p, sol) == []


def test_priority_only_duty_an_exemption_that_relieved_nothing_does_not_count():
    """3.7.2: an exemption gives priority only when it really relieved him of a duty he is fit for
    (the database marks it "relieves"); otherwise he does his duties like everyone."""
    from mahanroster_solver.models import Exemption
    day = ("2027-01-04T08:30", "2027-01-04T16:30")
    E = soldier("E", gaf="G1", baseline_score=-20)
    F = soldier("F", gaf="G1", baseline_score=10)
    ex = [Exemption("E", date(2027, 1, 1), date(2027, 1, 31), excluded_task_type_ids=["guard"], relieves=False),
          Exemption("F", date(2027, 1, 1), date(2027, 1, 31), excluded_task_type_ids=["guard"])]
    p = problem([E, F], [slot("d", "day", *day)], settings=FAST, priority_only_tasks=["day"], exemptions=ex)
    sol = solve(p)
    assert {a.soldier_id: a.role for a in sol.assignments if a.role == "performer"} == {"F": "performer"}
    assert "E" not in {a.soldier_id for a in sol.assignments}


def test_duty_target_follows_who_can_do_what():
    """3.8.0: two of eight may take the heavy duty. Each carries his part of it (target 3), not the
    pool's average (2), and the light duties go first to the others – so both of the two get the
    same target, and the card shows it by duty."""
    from collections import Counter
    from datetime import timedelta
    from mahanroster_solver.rolling import solve_rolling

    heavy = TaskType("h", "כבדה", 2.0, min_rest_hours=12, rank_min=3)
    light = TaskType("l", "קלה", 1.0, min_rest_hours=12)
    ss = [soldier(n, rank_order=3) for n in "AB"] + [soldier(n, rank_order=2) for n in "CDEFGH"]
    start = datetime(2027, 1, 3, 8)
    sl = []
    for i in range(16):
        a = start + timedelta(days=i)
        sl.append(slot(f"k{i}", "h" if i % 8 < 3 else "l", a.isoformat(), (a + timedelta(hours=8)).isoformat(), r=0))
    st = replace(FAST, time_limit_seconds=20)
    st = replace(st, weights=replace(st.weights, duty_count=10))
    p = problem(ss, sl, tasks=(heavy, light), settings=st)
    sol = solve_rolling(p)
    n = Counter(a.soldier_id for a in sol.assignments)
    assert violations(p, sol) == []
    assert sol.duty_targets["A"] == pytest.approx(3, abs=0.3) == sol.duty_targets["B"]
    assert sol.duty_target_parts["A"].get("h", 0) == pytest.approx(3, abs=0.3)
    assert all(sol.duty_targets[s] < 2 for s in "CDEFGH")
    assert abs(n["A"] - n["B"]) <= 1
