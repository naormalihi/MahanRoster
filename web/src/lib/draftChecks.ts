/**
 * Draft checks board (2.90): the measures that show a draft is good before it is published.
 * Pure functions over the draft – the assignments, the slots and the catalog – so they run on
 * the screen. A reserve counts as if activated: if he is called, the rules must still hold.
 */
import { countOff, performs, type DraftAssignment, type SoldierLoad } from "./draft";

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
  /** the rest the catalog asks after the first */
  restHours: number;
}

/**
 * Two duties of one soldier one right after the other: "adjacent" (the second starts when the
 * first ends, or before) or "short" (less rest than the catalog asks). Reserves count as performers.
 */
export function restPairs(bySoldier: Map<string, Duty[]>, restOf: (taskTypeId: string) => number) {
  const adjacent: DutyPair[] = [];
  const short: DutyPair[] = [];
  for (const [soldier_id, list] of bySoldier) {
    for (let i = 1; i < list.length; i++) {
      const first = list[i - 1];
      const second = list[i];
      const gapHours = (Date.parse(second.k.starts_at) - Date.parse(first.k.ends_at)) / HOUR;
      const restHours = restOf(first.k.task_type_id);
      const p = { soldier_id, first, second, gapHours, restHours };
      if (gapHours <= 0) adjacent.push(p);
      else if (gapHours < restHours) short.push(p);
    }
  }
  return { adjacent, short };
}

/** Two duties of one soldier closer than `days` (end to start) – legal, but bunched. */
export function closePairs(bySoldier: Map<string, Duty[]>, restOf: (taskTypeId: string) => number, days = 3): DutyPair[] {
  const out: DutyPair[] = [];
  for (const [soldier_id, list] of bySoldier) {
    for (let i = 1; i < list.length; i++) {
      const first = list[i - 1];
      const second = list[i];
      const gapHours = (Date.parse(second.k.starts_at) - Date.parse(first.k.ends_at)) / HOUR;
      const restHours = restOf(first.k.task_type_id);
      if (gapHours > 0 && gapHours >= restHours && gapHours < days * 24) out.push({ soldier_id, first, second, gapHours, restHours });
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
}

/** Duties per soldier in each fairness group: min, mean, max, and who is off his target. */
export function countStats(ls: SoldierLoad[]): CountStats[] {
  const pools = new Map<string, SoldierLoad[]>();
  // a soldier the engine aimed at no duty (nothing open to him, out all cycle) is not compared
  for (const l of ls) if (l.dutyTarget == null || l.dutyTarget > 0 || l.duties > 0) pools.set(l.pool, [...(pools.get(l.pool) ?? []), l]);
  const out: CountStats[] = [];
  for (const [pool, list] of pools) {
    const n = list.map((l) => l.duties);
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
    });
  }
  return out.sort((a, b) => b.off.length - a.off.length || b.soldiers - a.soldiers);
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

/** An assignment the rules no longer allow (from the server). */
export interface InvalidAssignment {
  assignment_id: string;
  slot_id: string;
  soldier_id: string;
  role: string;
  source: string;
  reasons: string[];
}
