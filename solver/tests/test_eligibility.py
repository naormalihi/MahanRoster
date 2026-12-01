from datetime import date

from mahanroster_solver.eligibility import EligibilityIndex
from mahanroster_solver.models import Absence, DateBlock, SlotExclusion, Exemption, PersonalConstraint, TaskType

from .helpers import DAYDUTY, GUARD, NIGHT, dt, problem, slot, soldier

MON = ("2027-01-04T08:00", "2027-01-05T08:00")


def reasons(s, k, **kw):
    p = problem([s], [k], **kw)
    return EligibilityIndex(p).check(s, k)


def priority(s, k, **kw):
    p = problem([s], [k], **kw)
    return EligibilityIndex(p).priority(s, k)


def test_eligible_by_default():
    assert reasons(soldier("A"), slot("k", "guard", *MON)) == []


def test_service_restriction():
    assert "service" in reasons(soldier("A", service_type="career", populations=["career"]), slot("k", "guard", *MON))


def test_population_rank_gender():
    officer_only = TaskType("ko", "קצין תורן", 1.0, eligible_populations=["officer"], rank_max=11, gender="male")
    tasks = (officer_only,)
    k = slot("k", "ko", *MON)
    assert "population" in reasons(soldier("A"), k, tasks=tasks)
    major = soldier("B", service_type="career", populations=["career", "officer"], rank_order=12)
    assert "rank" in reasons(major, k, tasks=tasks)
    woman = soldier("C", service_type="career", populations=["officer"], rank_order=10, gender="female")
    assert "gender" in reasons(woman, k, tasks=tasks)


def test_slot_rank_override():
    k = slot("k", "guard", *MON, rank_min=3)
    assert "rank" in reasons(soldier("A", rank_order=2), k)


def test_slot_rank_list_overrides_ranges():
    k = slot("k", "guard", *MON, rank_max=1, allowed_ranks=[2, 4])  # the list wins over the range
    assert reasons(soldier("A", rank_order=2), k) == []
    assert "rank" in reasons(soldier("B", rank_order=3), k)
    assert reasons(soldier("C", rank_order=4), k) == []


def test_task_rank_list():
    officers = TaskType("ko", "קצין תורן", 1.0, allowed_ranks=[10, 11])
    k = slot("k", "ko", *MON)
    assert reasons(soldier("A", rank_order=10), k, tasks=(officers,)) == []
    assert "rank" in reasons(soldier("B", rank_order=4), k, tasks=(officers,))
    # a slot's own list (from the base schedule) still wins
    k2 = slot("k2", "ko", *MON, allowed_ranks=[4])
    assert reasons(soldier("B", rank_order=4), k2, tasks=(officers,)) == []


def test_medical_exemption_permits_the_day_duty_while_in_force():
    day = slot("d", "day", "2027-01-04T08:30", "2027-01-04T16:30", r=0)
    s = soldier("A")
    assert reasons(s, day) == [] and not priority(s, day)  # open to him, without priority
    med = Exemption("A", date(2027, 1, 1), date(2027, 1, 10), excluded_task_type_ids=["guard"], qualifies_task_type_ids=["day"])
    assert reasons(s, day, exemptions=[med]) == [] and priority(s, day, exemptions=[med])
    assert "exemption" in reasons(s, slot("k", "guard", *MON), exemptions=[med])
    later = slot("d2", "day", "2027-01-12T08:30", "2027-01-12T16:30", r=0)
    assert not priority(s, later, exemptions=[med])  # after the exemption ends


def test_briefing_day_must_be_free():
    k = slot("k", "guard", "2027-01-06T13:00", "2027-01-13T13:00", briefing_at=dt("2027-01-05T13:00"))
    away = Absence("A", dt("2027-01-03T00:00"), dt("2027-01-06T00:00"))  # back on the start day
    assert "absence" in reasons(soldier("A"), k, absences=[away])
    assert reasons(soldier("A"), slot("k", "guard", "2027-01-06T13:00", "2027-01-13T13:00"), absences=[away]) == []
    assert "date_block" in reasons(soldier("A"), k, date_blocks=[DateBlock("A", date(2027, 1, 5))])


def test_home_nightly_only_daytime_duties():
    s = soldier("A", home_nightly=True)
    assert "home_nightly" in reasons(s, slot("k", "guard", *MON))  # 24 hours
    assert reasons(s, slot("k", "guard", "2027-01-04T08:00", "2027-01-04T17:00")) == []
    assert "home_nightly" in reasons(s, slot("k", "guard", "2027-01-04T15:00", "2027-01-04T23:00"))
    # a week worked 08:00-17:00 each day: no night hours
    week = slot("k", "guard", "2027-01-04T08:00", "2027-01-08T17:00", daily_hours="08:00-17:00")
    assert reasons(s, week) == []
    assert "home_nightly" in reasons(s, slot("k", "guard", "2027-01-04T08:00", "2027-01-08T17:00"))


def test_qualifying_duty_open_to_all_with_priority_to_the_qualifying():
    parent = soldier("P", qualifies_day_only=True)
    day = slot("d", "day", "2027-01-04T08:30", "2027-01-04T16:30", r=0)
    assert "qualifying_only" in reasons(parent, slot("k", "guard", *MON))  # he still does only qualifying duties
    assert reasons(parent, day) == [] and priority(parent, day)
    assert reasons(soldier("A"), day) == [] and not priority(soldier("A"), day)
    assert priority(soldier("A"), slot("k", "guard", *MON))  # any other duty: everyone alike


def test_shachar_mandatory_only_compatible_types():
    s = soldier("A", is_shachar=True)
    assert "shachar" in reasons(s, slot("k", "guard", *MON))


def test_shachar_only_duty_is_closed_to_everyone_else():
    kitchen = TaskType("kitchen", "מטבח", 1.0, shachar_compatible=True, shachar_only=True)
    tasks = (kitchen, GUARD)
    k = slot("k", "kitchen", *MON)
    shachar = soldier("A", is_shachar=True)
    assert reasons(shachar, k, tasks=tasks) == []
    assert "shachar_only" in reasons(soldier("B"), k, tasks=tasks)
    # שח"ר is mandatory service only: a career soldier flagged שח"ר is not one
    assert "shachar_only" in reasons(soldier("C", is_shachar=True, service_type="career", populations=["career"]), k, tasks=tasks)
    # the שח"ר soldier keeps the other duties marked for שח"ר
    also = TaskType("office", "משרד", 1.0, shachar_compatible=True)
    assert reasons(shachar, slot("o", "office", *MON), tasks=(kitchen, also)) == []


def test_tash_rules_by_duty_and_level():
    eased = TaskType("eased", "רס\"ר הקלת ת\"ש", 1.0, tash_rule="home")
    closed = TaskType("closed", "סגורה", 1.0, tash_rule="closed")
    tasks = (GUARD, eased, closed)
    night = slot("n", "guard", *MON)
    week = slot("w", "guard", "2027-01-03T08:00", "2027-01-10T08:00")  # Sunday to Sunday: 7 nights
    t7 = soldier("A", home_nightly=True)
    assert "home_nightly" in reasons(t7, night, tasks=tasks)
    assert reasons(soldier("A7", tash_level=7), night, tasks=tasks) == ["home_nightly"]
    # a duty fit for הת"ש keeps no one on base
    assert reasons(t7, slot("e", "eased", *MON), tasks=tasks) == []
    # closed to any level
    assert "tash_closed" in reasons(soldier("B", tash_level=3), slot("c", "closed", *MON), tasks=tasks)
    assert reasons(soldier("C"), slot("c", "closed", *MON), tasks=tasks) == []
    # level 3 = at most 4 nights on base a week: one night is fine, a whole week is not
    assert reasons(soldier("D", tash_level=3), night, tasks=tasks) == []
    assert "tash_nights" in reasons(soldier("D", tash_level=3), week, tasks=tasks)
    assert reasons(soldier("E"), week, tasks=tasks) == []


def test_weapon_range_never_blocks():
    # 2.89: an expired (or missing) range doesn't keep him off armed duties
    for until in (date(2027, 1, 4), date(2026, 1, 1), None):
        s = soldier("A", range_valid_until=until)
        assert "weapon_range" not in reasons(s, slot("k", "guard", "2027-01-04T08:00", "2027-01-05T09:00"))


def test_service_dates_and_grace():
    assert "released" in reasons(soldier("A", release_date=date(2027, 1, 4)), slot("k", "guard", *MON))
    assert "not_enlisted" in reasons(soldier("A", enlistment_date=date(2027, 1, 5)), slot("k", "guard", *MON))
    assert "grace" in reasons(soldier("A", unit_join_date=date(2026, 12, 20)), slot("k", "guard", *MON))
    assert reasons(soldier("A", unit_join_date=date(2026, 12, 1)), slot("k", "guard", *MON)) == []


def test_full_and_partial_exemptions():
    s = soldier("A")
    k = slot("k", "guard", *MON)
    full = [Exemption("A", date(2027, 1, 1), date(2027, 1, 4))]
    assert "exemption" in reasons(s, k, exemptions=full)
    other_type = [Exemption("A", date(2027, 1, 1), date(2027, 2, 1), excluded_task_type_ids=["towers"])]
    assert reasons(s, k, exemptions=other_type) == []
    by_hours = [Exemption("A", date(2027, 1, 1), date(2027, 2, 1), restricted_hours="22:00-06:00")]
    assert "exemption" in reasons(s, k, exemptions=by_hours)
    day_slot = slot("d", "guard", "2027-01-04T08:00", "2027-01-04T16:00")
    assert reasons(s, day_slot, exemptions=by_hours) == []


def test_absence_block_and_personal_constraint():
    s = soldier("A")
    k = slot("k", "guard", *MON)
    assert "absence" in reasons(s, k, absences=[Absence("A", dt("2027-01-05T07:00"), dt("2027-01-06T07:00"))])
    assert reasons(s, k, absences=[Absence("A", dt("2027-01-05T08:00"), dt("2027-01-06T07:00"))]) == []
    assert "date_block" in reasons(s, k, date_blocks=[DateBlock("A", date(2027, 1, 5))])
    dark = [PersonalConstraint("A", "guard", "18:00-06:00")]
    assert "personal_constraint" in reasons(s, k, personal_constraints=dark)
    expired = [PersonalConstraint("A", "guard", None, valid_until=date(2027, 1, 1))]
    assert reasons(s, k, personal_constraints=expired) == []


def test_penalty_slot_only_for_named_soldier():
    k = slot("p", "guard", *MON, r=0, is_penalty=True, penalty_soldier_id="B")
    assert reasons(soldier("A"), k) == ["penalty_other"]
    assert reasons(soldier("B", service_type="career"), k) == []


def test_qualifying_duty_priority_to_listed_population_within_rank_range():
    day = TaskType("day", "ממלכ\"ת יום", 0.75, qualifying_duty=True, eligible_populations=["major"], rank_max=13)
    k = slot("d", "day", "2027-01-04T08:00", "2027-01-04T17:00", r=0)
    major = soldier("M", service_type="career", populations=["career", "officer", "major"], rank_order=13)
    colonel = soldier("C", service_type="career", populations=["career", "officer", "major"], rank_order=14)
    captain = soldier("K", service_type="career", populations=["career", "officer"], rank_order=12)
    parent = soldier("P", service_type="career", populations=["career"], rank_order=6, qualifies_day_only=True)
    assert reasons(major, k, tasks=(day,)) == []
    assert "rank" in reasons(colonel, k, tasks=(day,))
    assert reasons(captain, k, tasks=(day,)) == [] and not priority(captain, k, tasks=(day,))
    assert priority(major, k, tasks=(day,))
    assert reasons(parent, k, tasks=(day,)) == [] and priority(parent, k, tasks=(day,))


def test_removed_from_this_duty_only():
    k, other = slot("k", "guard", *MON), slot("m", "guard", "2027-01-06T08:00", "2027-01-07T08:00")
    assert "removed" in reasons(soldier("A"), k, excluded=[SlotExclusion("k", "A")])
    assert "removed" not in reasons(soldier("A"), other, excluded=[SlotExclusion("k", "A")])


def test_second_role_only_military_duties_from_the_date_signed():
    amat = TaskType("amat", 'אמ"ת', 1.0, second_role_allowed=True)
    tasks = (amat, NIGHT)
    s = soldier("A", second_role_from=date(2020, 1, 1))
    assert "second_role" in reasons(s, slot("k", "towers", *MON), tasks=tasks)
    assert reasons(s, slot("a", "amat", *MON), tasks=tasks) == []
    # signed after the duty – not yet
    later = soldier("B", second_role_from=date(2100, 1, 1))
    assert "second_role" not in reasons(later, slot("k", "towers", *MON), tasks=tasks)


def test_min_gap_against_busy_time_both_ways():
    # 2.92: a duty of another cycle (published) – the minimum gap holds before it and after it
    from mahanroster_solver.models import Settings

    s = soldier("A")
    busy = [Absence("A", dt("2027-01-10T08:00"), dt("2027-01-11T08:00"))]
    k_before = slot("b", "guard", "2027-01-06T08:00", "2027-01-07T08:00")
    k_after = slot("a", "guard", "2027-01-13T08:00", "2027-01-14T08:00")
    k_far = slot("f", "guard", "2027-01-19T08:00", "2027-01-20T08:00")
    st = Settings(min_gap_days=7)
    assert "busy" in reasons(s, k_before, busy=busy, settings=st)
    assert "busy" in reasons(s, k_after, busy=busy, settings=st)
    assert "busy" not in reasons(s, k_far, busy=busy, settings=st)
    assert "busy" not in reasons(s, k_after, busy=busy)  # no gap set: only the duty's own rest
