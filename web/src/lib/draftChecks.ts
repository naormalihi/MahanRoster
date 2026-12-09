/**
 * Draft checks board (2.90): the measures that show a draft is good before it is published.
 * Pure functions over the draft – the assignments, the slots and the catalog – so they run on
 * the screen. A reserve counts as if activated: if he is called, the rules must still hold.
 */
import { TZ } from "./dates";
import { countOff, performs, type DraftAssignment, type SoldierLoad } from "./draft";

const wallFmt = new Intl.DateTimeFormat("en-US", {
  timeZone: TZ,
  hourCycle: "h23",
  year: "numeric",
  month: "numeric",
  day: "numeric",
  hour: "numeric",
  minute: "numeric",
});
/**
 * A time as on the unit's wall clock, in ms (2.96.3): gaps are counted as the engine counts them –
 * 7 days is the same hour a week later, also across the change to or from summer time (an hour
 * less or more in real time).
 */
export function wallMs(iso: string): number {
  const p = Object.fromEntries(wallFmt.formatToParts(new Date(iso)).map((x) => [x.type, x.value]));
  return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute);
}

const GONE = new Set(["dropped", "cancelled_approved", "swapped_out"]);
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

export interface CheckSlot {
  id: string;
  task_type_id: string;
  starts_at: string;
  ends_at: string;
}

export interface Duty {
  a: DraftAssignment;
  k: CheckSlot;
}

/** Each soldier's live duties (performer and reserve), in time order. */
export function dutiesBySoldier(assignments: DraftAssignment[], slots: CheckSlot[]): Map<string, Duty[]> {
  const byId = new Map(slots.map((k) => [k.id, k]));
  const m = new Map<string, Duty[]>();
  for (const a of assignments) {
    const k = byId.get(a.slot_id);
    if (!k || GONE.has(a.status)) continue;
    m.set(a.soldier_id, [...(m.get(a.soldier_id) ?? []), { a, k }]);
  }
  for (const list of m.values()) list.sort((x, y) => Date.parse(x.k.starts_at) - Date.parse(y.k.starts_at));
  return m;
}

export interface DutyPair {
  soldier_id: string;
  first: Duty;
  second: Duty;
  /** hours from the end of the first to the start of the second (≤ 0: back to back or overlapping) */
  gapHours: number;
  /** the least the rules allow: the catalog's rest after the first, and the unit's minimum gap */
  needHours: number;
}

/**
 * Two duties of one soldier closer than the rules allow (2.92): less than the unit's minimum gap
 * between duties or the catalog's rest after the first – and never back to back. Reserves count
 * as performers (if he is called, the gap must still hold).
 */
export function closePairs(bySoldier: Map<string, Duty[]>, restOf: (taskTypeId: string) => number, minGapDays: number): DutyPair[] {
  const out: DutyPair[] = [];
  for (const [soldier_id, list] of bySoldier) {
    for (let i = 1; i < list.length; i++) {
      const first = list[i - 1];
      const second = list[i];
      const gapHours = (wallMs(second.k.starts_at) - wallMs(first.k.ends_at)) / HOUR;
      const needHours = Math.max(restOf(first.k.task_type_id), minGapDays * 24);
      if (gapHours <= 0 || gapHours < needHours) out.push({ soldier_id, first, second, gapHours, needHours });
    }
  }
  return out;
}

export interface CountStats {
  pool: string;
  soldiers: number;
  min: number;
  mean: number;
  max: number;
  minIds: string[];
  maxIds: string[];
  /** soldiers more than one duty off the engine's target, most off first */
  off: { soldier_id: string; duties: number; target: number; off: number }[];
  /** the lowest and highest target in the group (3.8.0) – by who can do what, so not all alike; null before a run */
  targets: [number, number] | null;
}

/** Duties per soldier in each fairness group: min, mean, max, and who is off his target. */
export function countStats(ls: SoldierLoad[]): CountStats[] {
  const pools = new Map<string, SoldierLoad[]>();
  // a soldier the engine aimed at no duty (nothing open to him, out all cycle) is not compared
  for (const l of ls) if (l.dutyTarget == null || l.dutyTarget > 0 || l.duties > 0) pools.set(l.pool, [...(pools.get(l.pool) ?? []), l]);
  const out: CountStats[] = [];
  for (const [pool, list] of pools) {
    const n = list.map((l) => l.duties);
    const ts = list.filter((l) => l.dutyTarget != null).map((l) => l.dutyTarget!);
    const min = Math.min(...n);
    const max = Math.max(...n);
    const off = list
      .map((l) => ({ l, o: countOff(l) }))
      .filter((x) => x.o !== null)
      .map(({ l, o }) => ({ soldier_id: l.soldier_id, duties: l.duties, target: l.dutyTarget!, off: o! }))
      .sort((x, y) => Math.abs(y.off) - Math.abs(x.off));
    out.push({
      pool,
      soldiers: list.length,
      min,
      max,
      mean: Math.round((n.reduce((s, x) => s + x, 0) / list.length) * 10) / 10,
      minIds: list.filter((l) => l.duties === min).map((l) => l.soldier_id),
      maxIds: list.filter((l) => l.duties === max).map((l) => l.soldier_id),
      off,
      targets: ts.length ? [Math.round(Math.min(...ts) * 10) / 10, Math.round(Math.max(...ts) * 10) / 10] : null,
    });
  }
  return out.sort((a, b) => b.off.length - a.off.length || b.soldiers - a.soldiers);
}

export interface LoadStats {
  pool: string;
  mean: number;
  max: number;
  /** the most duties one may get: the group's mean + "over", never below "min" */
  cap: number;
  above: { soldier_id: string; duties: number; score: number }[];
}

/**
 * The load cap (3.2): a soldier's duties in the cycle against his group's mean + "over" (at least
 * "min") – as the engine holds it. A low score is made up over several cycles, not in one.
 */
export function loadChecks(ls: SoldierLoad[], over: number, min: number): LoadStats[] {
  if (over <= 0) return [];
  const pools = new Map<string, SoldierLoad[]>();
  for (const l of ls) if (l.dutyTarget == null || l.dutyTarget > 0 || l.duties > 0) pools.set(l.pool, [...(pools.get(l.pool) ?? []), l]);
  const out: LoadStats[] = [];
  for (const [pool, list] of pools) {
    if (list.length < 2) continue;
    const mean = list.reduce((s, l) => s + l.duties, 0) / list.length;
    const cap = Math.max(mean + over, min);
    out.push({
      pool,
      mean: Math.round(mean * 10) / 10,
      max: Math.max(...list.map((l) => l.duties)),
      cap: Math.floor(cap + 1e-9),
      above: list
        .filter((l) => l.duties > cap + 1e-9)
        .map((l) => ({ soldier_id: l.soldier_id, duties: l.duties, score: l.baseline }))
        .sort((a, b) => b.duties - a.duties),
    });
  }
  return out.sort((a, b) => b.above.length - a.above.length);
}

/** Sunday (local) of the week a time falls in, as YYYY-MM-DD. */
function weekOf(iso: string): string {
  const d = new Date(iso);
  d.setHours(12, 0, 0, 0);
  d.setDate(d.getDate() - d.getDay());
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export interface WeekendStats {
  pool: string;
  soldiers: number;
  mean: number;
  max: number;
  /** at least 1.5 weekends above the group's average (and 2 or more) */
  heavy: { soldier_id: string; weekends: number }[];
}

/**
 * Weekends: per group the average and the most, who is well above the average, and who has
 * weekend duties in two weeks in a row (performer, as reserves are not counted in the weekends).
 */
export function weekendChecks(ls: SoldierLoad[], bySoldier: Map<string, Duty[]>) {
  const pools = new Map<string, SoldierLoad[]>();
  for (const l of ls) pools.set(l.pool, [...(pools.get(l.pool) ?? []), l]);
  const stats: WeekendStats[] = [];
  for (const [pool, list] of pools) {
    const mean = list.reduce((s, l) => s + l.weekends, 0) / list.length;
    const max = Math.max(...list.map((l) => l.weekends));
    const heavy = list
      .filter((l) => l.weekends >= 2 && l.weekends - mean >= 1.5)
      .map((l) => ({ soldier_id: l.soldier_id, weekends: l.weekends }))
      .sort((a, b) => b.weekends - a.weekends);
    stats.push({ pool, soldiers: list.length, mean: Math.round(mean * 10) / 10, max, heavy });
  }
  const consecutive: { soldier_id: string; first: Duty; second: Duty }[] = [];
  for (const [soldier_id, list] of bySoldier) {
    const wk = list.filter((d) => performs(d.a) && d.a.weekend_units > 0);
    for (let i = 1; i < wk.length; i++) {
      const gap = Date.parse(weekOf(wk[i].k.starts_at)) - Date.parse(weekOf(wk[i - 1].k.starts_at));
      if (Math.round(gap / DAY) === 7) consecutive.push({ soldier_id, first: wk[i - 1], second: wk[i] });
    }
  }
  return { stats: stats.sort((a, b) => b.heavy.length - a.heavy.length), consecutive };
}

/**
 * The fewest anomalies any schedule of the cycle can have, from the last full run (2.99): the
 * engine proved it can't do with fewer. What the draft has up to these is unavoidable.
 */
export interface AnomalyFloor {
  proven: boolean;
  balance_outliers: number;
  count_off: number;
  heavy_weekends: number;
  consecutive_weekends: number;
  /** why a soldier stays off his duty target, where it is plain */
  reasons: Record<string, string>;
}

/** A holiday-eve duty of someone who did another eve in the year before it (2.97, from the server). */
export interface HolidayRepeat {
  soldier_id: string;
  slot_id: string;
  role: string;
  day: string;
  day_name: string | null;
  task_name: string;
  prev_day: string;
  prev_name: string | null;
  prev_task: string;
}

/** An assignment the rules no longer allow (from the server). */
export interface InvalidAssignment {
  assignment_id: string;
  slot_id: string;
  soldier_id: string;
  role: string;
  source: string;
  reasons: string[];
}
