/**
 * "הבקשות שלי" as one list: every request of the soldier – exemption, date block, absence –
 * the coming ones first, the ones whose days passed folded under "קודמות". Plain functions,
 * tested without a browser.
 */
import { dayKey } from "./dates";
import type { InputCycle, MyRequests } from "./me";

export type RequestKind = "exemption" | "block" | "absence";
export const KIND_LABEL: Record<RequestKind, string> = {
  exemption: "פטור",
  block: "חסימת תאריך",
  absence: "היעדרות",
};

export interface RequestItem {
  key: string;
  id: string;
  kind: RequestKind;
  /** the exemption or absence type; empty for a block */
  type: string;
  from: string; // yyyy-mm-dd
  to: string; // yyyy-mm-dd, inclusive
  /** exemptions: pending / approved / …; blocks and absences take effect at once */
  status:
    "pending" | "approved" | "rejected" | "expired" | "cancelled" | "active";
  urgent: boolean;
  /** entered by אחראי השיבוצים, not by the soldier */
  byStaff: boolean;
  reason: string | null;
  /** the soldier may cancel it */
  cancellable: boolean;
  past: boolean;
}

export function requestItems(
  mine: MyRequests,
  today: string,
): { current: RequestItem[]; past: RequestItem[] } {
  const all: RequestItem[] = [
    ...mine.exemptions.map((e) => ({
      key: `e${e.id}`,
      id: e.id,
      kind: "exemption" as const,
      type: e.type,
      from: e.start_date.slice(0, 10),
      to: e.end_date.slice(0, 10),
      status: e.status,
      urgent: e.is_urgent,
      byStaff: !e.mine,
      reason: e.status === "approved" ? null : e.decision_reason,
      cancellable: e.can_cancel ?? (e.mine && e.status === "pending"),
      past: false,
    })),
    ...mine.blocks.map((b) => ({
      key: `b${b.id}`,
      id: b.id,
      kind: "block" as const,
      type: "",
      from: b.day,
      to: b.day,
      status: "active" as const,
      urgent: false,
      byStaff: !b.mine,
      reason: b.reason ?? null,
      cancellable: b.can_cancel ?? (b.mine && b.open),
      past: false,
    })),
    ...mine.absences.map((a) => ({
      key: `a${a.id}`,
      id: a.id,
      kind: "absence" as const,
      type: a.type,
      from: dayKey(a.starts_at),
      to: dayKey(new Date(Date.parse(a.ends_at) - 1)),
      // over the cap, it waits for אחראי השיבוצים (2.91); a rejection shows why
      status:
        a.status === "pending" || a.status === "rejected"
          ? a.status
          : ("active" as const),
      urgent: false,
      byStaff: !a.mine,
      reason:
        a.status === "rejected"
          ? (a.decision_reason ?? null)
          : (a.reason ?? null),
      cancellable: a.can_cancel ?? (a.mine && a.open && a.status !== "rejected"),
      past: false,
    })),
  ].map((r) => ({ ...r, past: r.to < today }));
  const current = all
    .filter((r) => !r.past)
    .sort(
      (a, b) => a.from.localeCompare(b.from) || a.kind.localeCompare(b.kind),
    );
  const past = all
    .filter((r) => r.past)
    .sort((a, b) => b.to.localeCompare(a.to));
  return { current, past };
}

/** Blocks the soldier himself put in a month (yyyy-mm), against the monthly quota. */
export const blocksInMonth = (mine: MyRequests, month: string) =>
  mine.blocks.filter((b) => b.mine && b.day.slice(0, 7) === month).length;

/** The cycle a day falls in. */
export const cycleOf = (day: string, cycles: InputCycle[]) =>
  cycles.find((c) => c.start_date <= day && day <= c.end_date);

/**
 * When the cycle of the coming days has closed its deadline: one sentence on what can be done
 * now, and the next cycle still open, if any.
 */
export function closedNotice(
  cycles: InputCycle[],
  today: string,
): { closed: InputCycle; next: InputCycle | null } | null {
  const sorted = [...cycles].sort((a, b) =>
    a.start_date.localeCompare(b.start_date),
  );
  const closed = sorted.find((c) => !c.open && c.end_date >= today);
  if (!closed) return null;
  return {
    closed,
    next:
      sorted.find((c) => c.open && c.start_date > closed.start_date) ?? null,
  };
}

const isoDay = (s: string) =>
  Date.UTC(+s.slice(0, 4), +s.slice(5, 7) - 1, +s.slice(8, 10)) / 86400000;
/** yyyy-mm-dd plus n days */
export const isoPlus = (s: string, n: number) =>
  new Date((isoDay(s) + n) * 86400000).toISOString().slice(0, 10);

/**
 * When an absence type caps its length ("אחר" – a week, 2.79): the error for a range that is too long, the
 * last day included; null when it fits or there is no cap.
 */
export function maxDaysError(
  from: string,
  to: string,
  type:
    | { name: string; max_days?: number | null; approval_over_max?: boolean }
    | undefined,
): string | null {
  if (!type?.max_days || type.approval_over_max || !from || !to) return null;
  const days = isoDay(to) - isoDay(from) + 1;
  return days > type.max_days
    ? `היעדרות מסוג "${type.name}" – עד ${type.max_days} ימים (בחרת ${days})`
    : null;
}

/** Over the cap of a type that allows it with approval ("אחר" over 7 days, 2.91): the note to show, else null. */
export function needsApproval(
  from: string,
  to: string,
  type: { max_days?: number | null; approval_over_max?: boolean } | undefined,
): string | null {
  if (!type?.max_days || !type.approval_over_max || !from || !to) return null;
  const days = isoDay(to) - isoDay(from) + 1;
  return days > type.max_days
    ? `מעל ${type.max_days} ימים (${days}) – דורש אישור אחראי השיבוצים. עד שיאושר, ההיעדרות לא נלקחת בחשבון בשיבוץ`
    : null;
}

/**
 * How many absences of a type the employee already has in the half-year of a day – the cycle it falls
 * in, or else the calendar half-year (as the database counts, 2.84) – for "מבחן": up to 6.
 */
export function absencesInHalf(
  mine: MyRequests,
  typeName: string,
  day: string,
  cycles: InputCycle[],
): number {
  const c = cycleOf(day, cycles);
  const y = day.slice(0, 4);
  const [a, b] = c
    ? [c.start_date, c.end_date]
    : +day.slice(5, 7) <= 6
      ? [`${y}-01-01`, `${y}-06-30`]
      : [`${y}-07-01`, `${y}-12-31`];
  return mine.absences.filter(
    (x) =>
      x.type === typeName &&
      a <= dayKey(x.starts_at) &&
      dayKey(x.starts_at) <= b,
  ).length;
}
