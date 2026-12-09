"""Data contract for the scheduling engine.

The engine receives one JSON document per run (a `Problem`) and returns one
JSON document (a `Solution`). Everything the engine needs is resolved before
the run by the database layer: computed rank (snapshot taken when the
potential was calculated), populations, baseline score in the rolling window,
approved exemptions, absences and date blocks. The engine holds no personal
numbers and no medical details – soldiers are identified by opaque ids only.

Times are local (Asia/Jerusalem) naive ISO strings, e.g. "2027-01-07T08:00".
"""

from __future__ import annotations

import json
from dataclasses import asdict, dataclass, field, fields, is_dataclass
from datetime import date, datetime, time, timedelta
from typing import Any, Optional, get_args, get_origin, get_type_hints

SERVICE_MANDATORY = "mandatory"
SERVICE_CAREER = "career"
ROLE_PERFORMER = "performer"
ROLE_RESERVE = "reserve"


# A duty may never start the moment another one of the same soldier ends (2.89.3): even a duty with no
# rest in the catalog keeps this gap, so two duties are never back to back (e.g. two week-long
# guard duties, one handing over to the next).
BACK_TO_BACK = timedelta(minutes=1)


def rest_after(min_rest_hours: int, min_gap_days: int = 0) -> timedelta:
    """The time after a duty in which the same soldier may not start another one: the duty's rest,
    and at least the unit's minimum gap between two duties (2.92: a week by default). A reserve
    counts like a duty – if he is called, the gap must still hold."""
    return max(timedelta(hours=min_rest_hours), timedelta(days=min_gap_days), BACK_TO_BACK)


@dataclass
class TaskType:
    id: str
    name: str
    weight: float
    min_rest_hours: int = 0
    # "any" | "mandatory" | "career"
    service_restriction: str = "any"
    requires_weapon: bool = False
    # A Shabbat variant has its own weight, so the weekend multiplier is not applied.
    is_weekend_type: bool = False
    # The weight already covers holidays (a week-long task): no holiday multiplier. Still a
    # holiday duty for who-did-a-holiday fairness.
    includes_holidays: bool = False
    shachar_compatible: bool = False
    # Only mandatory-service שח"ר soldiers may do it (implies shachar_compatible).
    shachar_only: bool = False
    # Open also to an employee in a second role (the military duties); the rest are closed to him (2.82).
    second_role_allowed: bool = False
    # "auto": a night on base when it covers night hours; "home": fit for הת"ש, never a night
    # on base; "closed": closed to anyone with הת"ש (any level) or ת"ש 7.
    tash_rule: str = "auto"
    # ממלכ"ת יום – the only duty open to parents and to holders of a qualifying exemption.
    qualifying_duty: bool = False
    # Empty list = open to every population.
    eligible_populations: list[str] = field(default_factory=list)
    rank_min: Optional[int] = None  # rank sort_order, inclusive
    rank_max: Optional[int] = None
    allowed_ranks: Optional[list[int]] = None  # rank sort_orders; None = any (checked before the range)
    gender: Optional[str] = None  # "male" | "female" | None
    category_id: Optional[str] = None
    # the ranks themselves (3.4.8): two ranks may share a sort_order (אקדמאי 1 = מוביל 2) – the list is by rank
    allowed_rank_ids: Optional[list[str]] = None


@dataclass
class LoadRolePeriod:
    """A load-relief role (e.g. team leader 0.5) valid for a date range."""

    factor: float
    valid_from: date
    valid_to: Optional[date] = None


@dataclass
class Period:
    """Inclusive date range."""

    start: date
    end: date


@dataclass
class Soldier:
    id: str
    gaf_id: str
    service_type: str  # "mandatory" | "career"
    rank_order: int  # computed rank (or appointment rank) frozen for the cycle
    populations: list[str] = field(default_factory=list)
    gender: Optional[str] = None
    enlistment_date: Optional[date] = None
    release_date: Optional[date] = None
    unit_join_date: Optional[date] = None
    range_valid_until: Optional[date] = None
    is_shachar: bool = False
    # Signed a second role (המשך קבע) on this date: from it on, only duty types open to a second role.
    second_role_from: Optional[date] = None
    # ת"ש 7: must be home every night, so no duty that covers night hours.
    home_nightly: bool = False
    # הת"ש 3–7: nights a week he must sleep at home – at most 7 − level nights on base a week.
    tash_level: Optional[int] = None
    # Parent, or holder of an exemption marked "qualifies for day duty only".
    qualifies_day_only: bool = False
    # Fairness pool: soldiers are compared only inside their pool.
    balance_population: str = SERVICE_MANDATORY
    # Finer pool inside the population: soldiers who can share load (connected duty
    # categories). None = the population is the pool.
    fairness_group: Optional[str] = None
    # Days the soldier is out of the unit not by choice (before enlistment, after release,
    # grace, full exemption, crediting absence): credited the pool's average daily load.
    credit_periods: list[Period] = field(default_factory=list)
    # Normalized score in the rolling window before the cycle, opening points included.
    baseline_score: float = 0.0
    baseline_weekends: int = 0
    baseline_reserves: int = 0
    # Performed a duty on a holiday eve in the year before the cycle (in the system, or entered by hand).
    recent_holiday: bool = False
    load_roles: list[LoadRolePeriod] = field(default_factory=list)
    # Duty count in this cycle (2.87): duties already held earlier in the cycle and the count target
    # they were measured against – carried month to month by the rolling solve, not from the database.
    cycle_duties: int = 0
    cycle_duty_target: float = 0.0
    # The soldier's weight in the pool's duty count (instead of his days in the unit × relief factor):
    # set by the polish pass, which deals again duties whose targets are already known.
    duty_share: Optional[float] = None

    @property
    def pool(self) -> str:
        return self.fairness_group or self.balance_population

    def credited_days(self, first: date, last: date) -> int:
        days = set()
        for p in self.credit_periods:
            a, b = max(p.start, first), min(p.end, last)
            while a <= b:
                days.add(a)
                a = date.fromordinal(a.toordinal() + 1)
        return len(days)

    def factor_on(self, day: date) -> float:
        active = [
            r.factor
            for r in self.load_roles
            if r.valid_from <= day and (r.valid_to is None or day <= r.valid_to)
        ]
        return min(active) if active else 1.0
    rank_id: Optional[str] = None  # that rank itself (3.4.8)


@dataclass
class Exemption:
    soldier_id: str
    start_date: date
    end_date: date
    # None = full exemption from every duty.
    excluded_task_type_ids: Optional[list[str]] = None
    # Partial exemption by hours, e.g. "18:00-06:00".
    restricted_hours: Optional[str] = None
    # Qualifying duties the holder may do while exempt (פטור רפואי → ממלכ"ת יום).
    qualifies_task_type_ids: list[str] = field(default_factory=list)
    # 3.7.2: it really relieved him of a duty he is fit for (or it is full) – only such an exemption
    # gives priority for a duty "לבעלי פטור בלבד".
    relieves: bool = True


@dataclass
class Absence:
    soldier_id: str
    starts_at: datetime
    ends_at: datetime


@dataclass
class SlotExclusion:
    slot_id: str
    soldier_id: str


@dataclass
class DateBlock:
    soldier_id: str
    date: date


@dataclass
class PersonalConstraint:
    soldier_id: str
    task_type_id: Optional[str] = None  # None = every duty
    time_window: Optional[str] = None  # "HH:MM-HH:MM", None = all day
    valid_until: Optional[date] = None


@dataclass
class Slot:
    id: str
    task_type_id: str
    starts_at: datetime
    ends_at: datetime
    performers_needed: int = 1
    reserves_needed: int = 1
    # Per-slot overrides of the task type.
    rank_min: Optional[int] = None
    rank_max: Optional[int] = None
    # Explicit rank orders allowed (the base lists e.g. "סמל - רס"ל, סג"מ - סגן"); overrides any range.
    allowed_ranks: Optional[list[int]] = None
    # The base marked the slot "ת"ש 7": soldiers who must be home nightly come first.
    prefer_home_nightly: bool = False
    # Multi-day slot worked only these hours each day ("08:00-17:00"); None = continuous.
    daily_hours: Optional[str] = None
    # Briefing before the duty (e.g. the day before at 13:00): the soldier must be
    # available from here – absences and date blocks are checked from this time.
    briefing_at: Optional[datetime] = None
    gender: Optional[str] = None
    is_penalty: bool = False
    penalty_soldier_id: Optional[str] = None
    # A special call-up (הקפצה מיוחדת): the points entered for the whole duty; no multiplier.
    fixed_points: Optional[float] = None
    # A duty added after publishing that caught its performer by surprise (הקפצה):
    # its points are multiplied by settings.surprise_multiplier.
    is_surprise: bool = False
    allowed_rank_ids: Optional[list[str]] = None  # (3.4.8) by rank, not by its order


@dataclass
class FixedAssignment:
    """An assignment the engine must keep (manual lock, published slot in stability mode)."""

    slot_id: str
    soldier_id: str
    role: str = ROLE_PERFORMER


@dataclass
class Weights:
    """Soft-objective weights. All terms are measured in normalized points."""

    max_score: float = 10.0  # minimize the highest expected score in each pool
    deviation: float = 1.0  # minimize the spread around the pool mean
    weekend: float = 3.0  # balance weekend/holiday units per soldier
    reserve: float = 1.0  # balance how often each soldier is a reserve
    consecutive_weekends: float = 2.0
    same_week: float = 1.0  # more than one duty in the same week
    # duties in two weeks in a row: a performer duty in both weeks, or a reserve in one of them
    consecutive_weeks: float = 3.0
    consecutive_weeks_reserve: float = 1.0
    cross_gaf_reserve: float = 5.0  # career reserve from another gaf
    # Duty count (2.87): each duty beyond ±1 of the soldier's target costs as much as one point on
    # the pool's highest score, the second beyond twice that, and so on – the count is balanced too, not only the points.
    duty_count: float = 10.0
    # Variety and spacing (2.88) – after the solve, by swapping duties of equal worth (rolling.diversify),
    # never against the balance. A task type due to him (≥ half a duty of his share) that he got none
    # of costs type_missing points; each duty of a type beyond his share of it, type_over.
    type_missing: float = 1.5
    type_over: float = 0.5
    # Two of his duties on the same day cost this many points, less the further apart they are, down
    # to nothing at his ideal gap (the cycle's days / his duty-count goal).
    spacing: float = 3.0
    home_nightly_preference: float = 100.0  # a "ת"ש 7" slot given to someone else (≈ 10 points of fairness)
    # A holiday duty for someone who already did one in the past year (or earlier in this cycle):
    # those who did not come first (≈ 10 points of fairness).
    holiday_repeat: float = 100.0


@dataclass
class Multiplier:
    """A user-defined scoring multiplier. It applies to a day unit when all its conditions hold."""

    name: str
    value: float
    day_types: list[str] = field(default_factory=list)  # calendar day types of the unit's day
    weekdays: list[int] = field(default_factory=list)  # Python weekdays (Monday = 0)
    time_window: Optional[str] = None  # duty < 24h with most of its hours in the window
    date_from: Optional[date] = None
    date_to: Optional[date] = None
    skip_shabbat_types: bool = False
    # Holidays by name (rosh_hashana, sukkot, …) and the day of them (eve / day / chol_hamoed).
    holidays: list[str] = field(default_factory=list)
    holiday_kinds: list[str] = field(default_factory=list)


@dataclass
class Settings:
    # When multipliers is given (from the database), points use them – the highest that applies.
    # Otherwise the three fixed multipliers below apply (night on top of the day multiplier).
    multipliers: Optional[list[Multiplier]] = None
    day_types: dict[str, str] = field(default_factory=dict)  # ISO date -> calendar day type
    day_holidays: dict[str, list[str]] = field(default_factory=dict)  # ISO date -> [holiday, kind]
    surprise_multiplier: float = 1.0
    weekend_multiplier: float = 1.5
    holiday_multiplier: float = 2.0
    night_multiplier: float = 1.25
    night_window: str = "22:00-06:00"
    weekend_weekdays: list[int] = field(default_factory=lambda: [4, 5])  # Fri, Sat
    grace_days: int = 30
    # the least time between the end of one duty of a soldier and the start of his next (2.92)
    min_gap_days: int = 0
    # The load cap (3.2): a soldier's duties in a cycle – at most his pool's mean + over, never
    # below min. 0 = no cap. Soft: broken only when no one else can staff the slot.
    load_cap_over: int = 0
    load_cap_min: int = 0
    duty_cap_per_month: Optional[int] = None
    weights: Weights = field(default_factory=Weights)
    time_limit_seconds: float = 60.0
    workers: int = 8
    random_seed: int = 0
    # A run makes up to this many attempts (each from another starting point) and keeps the best by
    # the draft checks' measures (2.94); a new attempt starts only while the total fits.
    attempts: int = 1
    total_seconds: Optional[float] = None
    # The draft checks' balance tolerance (% of the peers' mean), to score attempts as the board does
    fairness_tolerance_pct: float = 20.0


@dataclass
class Problem:
    cycle_id: str
    cycle_start: date
    cycle_end: date
    task_types: list[TaskType]
    soldiers: list[Soldier]
    slots: list[Slot]
    settings: Settings = field(default_factory=Settings)
    holidays: list[date] = field(default_factory=list)  # holidays and holiday eves
    # Holiday eves – the "one a year" fairness looks only at these (2.81). None (an older input):
    # every holiday and eve, as before.
    holiday_eves: Optional[list[date]] = None
    exemptions: list[Exemption] = field(default_factory=list)
    absences: list[Absence] = field(default_factory=list)
    date_blocks: list[DateBlock] = field(default_factory=list)
    personal_constraints: list[PersonalConstraint] = field(default_factory=list)
    fixed: list[FixedAssignment] = field(default_factory=list)
    # An update run: the current draft to start from. Months where it all still holds are kept
    # as they are; the others are solved again from it; then the whole cycle is balanced.
    start: list[FixedAssignment] = field(default_factory=list)
    # The draft the run would replace (the engine's part; manual ones are in fixed), for every kind
    # of run: the result is never worse than it by the draft checks' measures (2.94).
    baseline: list[FixedAssignment] = field(default_factory=list)
    # Periods a soldier is already committed outside this run (a duty from an earlier
    # window or an already-published duty), rest included. Treated like an absence.
    busy: list[Absence] = field(default_factory=list)
    # Soldiers taken off a duty (removed with a reason, replaced by an activated reserve, released
    # by an exemption): not proposed for that duty again.
    excluded: list[SlotExclusion] = field(default_factory=list)
    # Annual tasks (3.1, אמ״ת/הגנ״ש): the slots of a task marked "once a year", and each soldier's
    # last one before this run (the date entered for before the system, or any cycle's – the draft's
    # too). Not twice within a year unless no one else fits; whoever did one longest ago first.
    annual_slots: list[str] = field(default_factory=list)
    # "רק לבעלי פטור" (3.7.0): qualifying duties whose performers and reserves come only from those
    # with priority for them (see EligibilityIndex.priority); a reserve from the performer's gaf
    # when one can, else from another gaf – even a mandatory one.
    priority_only_tasks: list[str] = field(default_factory=list)

    def priority_only(self, slot: "Slot") -> bool:
        return slot.task_type_id in self.priority_only_tasks
    annual_last: dict[str, date] = field(default_factory=dict)

    def eve_days(self) -> set[date]:
        """The days the "one holiday a year" fairness looks at."""
        return set(self.holidays if self.holiday_eves is None else self.holiday_eves)


@dataclass
class AssignmentOut:
    slot_id: str
    soldier_id: str
    role: str
    points: float  # raw points (0 for a reserve and for a penalty slot)
    normalized_points: float
    explanation: str


@dataclass
class UnfilledOut:
    slot_id: str
    role: str
    missing: int
    eligible_count: int
    reasons: dict[str, int]  # ineligibility reason -> number of soldiers


@dataclass
class PoolStats:
    population: str
    soldiers: int
    mean_before: float
    mean_after: float
    min_after: float
    max_after: float
    stdev_after: float
    max_weekends: int
    max_reserves: int


@dataclass
class CreditOut:
    soldier_id: str
    days: int
    points: float  # normalized points credited for those days


@dataclass
class Solution:
    cycle_id: str
    status: str  # OPTIMAL | FEASIBLE | INFEASIBLE | MODEL_INVALID | UNKNOWN
    objective: Optional[float]
    wall_time_seconds: float
    assignments: list[AssignmentOut] = field(default_factory=list)
    unfilled: list[UnfilledOut] = field(default_factory=list)
    pools: list[PoolStats] = field(default_factory=list)
    credits: list[CreditOut] = field(default_factory=list)
    # Per soldier: the duty count he is measured against in the cycle (2.87).
    duty_targets: dict[str, float] = field(default_factory=dict)
    # 3.8.0: each one's target by task type – his fair share of each type he can do
    duty_target_parts: dict[str, dict[str, float]] = field(default_factory=dict)
    warnings: list[str] = field(default_factory=list)
    diagnosis: Optional[str] = None  # on INFEASIBLE: which rule family blocks, in words
    # When the run kept the draft because it scored better (2.96.1): the run's own best schedule,
    # so the coordinator can still take it ("להחליף בכל זאת"). A full Solution, as JSON.
    alternative: Optional[dict] = None
    # The fewest count and weekend anomalies any schedule can have (2.99): proven, the three counts
    # and, where plain, why a soldier stays off his target. The board marks what is left as
    # unavoidable when the draft has no more than these.
    anomaly_floor: Optional[dict] = None


# ---------------------------------------------------------------------------
# JSON (de)serialization
# ---------------------------------------------------------------------------


def _to_jsonable(value: Any) -> Any:
    if is_dataclass(value):
        return {k: _to_jsonable(v) for k, v in asdict(value).items()}
    if isinstance(value, dict):
        return {k: _to_jsonable(v) for k, v in value.items()}
    if isinstance(value, (list, tuple)):
        return [_to_jsonable(v) for v in value]
    if isinstance(value, datetime):
        return value.isoformat(timespec="minutes")
    if isinstance(value, (date, time)):
        return value.isoformat()
    return value


def _from_jsonable(tp: Any, value: Any) -> Any:
    if value is None:
        return None
    origin = get_origin(tp)
    if origin is not None and type(None) in get_args(tp):  # Optional[X]
        inner = [a for a in get_args(tp) if a is not type(None)][0]
        return _from_jsonable(inner, value)
    if origin is list:
        (inner,) = get_args(tp)
        return [_from_jsonable(inner, v) for v in value]
    if origin is dict:
        _, vt = get_args(tp)
        return {k: _from_jsonable(vt, v) for k, v in value.items()}
    if is_dataclass(tp):
        hints = get_type_hints(tp)
        known = {f.name for f in fields(tp)}
        unknown = set(value) - known
        if unknown:
            raise ValueError(f"{tp.__name__}: unknown fields {sorted(unknown)}")
        return tp(**{k: _from_jsonable(hints[k], v) for k, v in value.items()})
    if tp is datetime:
        return datetime.fromisoformat(value)
    if tp is date:
        return date.fromisoformat(value)
    if tp is float:
        return float(value)
    return value


def dumps(obj: Any) -> str:
    return json.dumps(_to_jsonable(obj), ensure_ascii=False, indent=2)


def load_problem(text: str) -> Problem:
    return _from_jsonable(Problem, json.loads(text))


def load_solution(text: str) -> Solution:
    return _from_jsonable(Solution, json.loads(text))
