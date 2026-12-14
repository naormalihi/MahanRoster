/** "הפרטים שלי": what the system knows about the employee and uses to schedule them. */

export interface FixRequest {
  id: string;
  field: string;
  requested: string;
  status: "open" | "fixed" | "dismissed";
  reply: string | null;
  created_at: string;
  handled_at: string | null;
}

/** staff's view of a request */
export interface StaffFixRequest extends FixRequest {
  soldier_id: string;
  current: string | null;
}

/** The employee's own published cycle (3.0, my_cycle): null before the board is published. */
export interface MyCycle {
  cycle: { id: string; name: string };
  before: number;
  credit: number;
  points: number;
  target: number | null;
  counted: number;
  weekends: number;
  tolerance_pct: number;
  min_gap_days: number;
  duties: {
    slot_id: string;
    assignment_id: string;
    starts_at: string;
    ends_at: string;
    task: string;
    reserve: boolean;
    activated: boolean;
    penalty: boolean;
    points: number;
    weight: number;
    added: number | null;
    added_name: string | null;
    added_day: string | null;
    fixed: boolean;
    surprise: boolean;
    weekend: boolean;
  }[];
  holiday_last: { day: string; name: string | null; task: string } | null;
  /** only from 3 people up */
  group?: { label: string; size: number; avg: number; weekends_avg: number };
}

/** within the fair range of the group: the tolerance, at least half a point */
export function inFairRange(total: number, avg: number, pct: number): boolean {
  return Math.abs(total - avg) <= Math.max((Math.abs(avg) * pct) / 100, 0.5);
}

export interface MyProfile {
  full_name: string;
  gaf: string | null;
  rank: string | null;
  appointed: boolean;
  phone: string | null;
  service: "mandatory" | "career";
  career_start_date: string | null;
  enlistment_date: string | null;
  release_date: string | null;
  unit_join_date: string | null;
  grace_until: string | null;
  tash_level: number;
  home_nightly: boolean;
  parent: boolean;
  shachar: boolean;
  second_role_signed_at: string | null;
  relief: { name: string; factor: number; until: string | null } | null;
  range_valid_until: string | null;
  away: { kind: "exemption" | "absence"; name: string | null; from: string; to: string; status: string; partial: boolean }[];
  fixes: FixRequest[];
  cycle?: { id: string; name: string; start_date: string; end_date: string; published: boolean };
  tasks?: { name: string; ok: boolean; reason: string | null }[];
  score?: {
    earlier: number;
    /** of `earlier`: availability credits of earlier cycles (2.86) */
    earlier_credit?: number | null;
    group: string;
    /** the population he is measured with (an academic in חובה: career) */
    population?: string;
    group_size: number;
    group_avg: number | null;
    switch: { at: string; to: string; score: number } | null;
    opening: number | null;
    corrections: { points: number; note: string | null; at: string; by: string | null }[];
    cycle_points: number | null;
    cycle_duties: number | null;
    /** availability credit of this cycle, once published (2.86) */
    cycle_credit?: number | null;
    cycle_credit_days?: number | null;
  };
}

export const dmy = (iso: string | null | undefined) => (iso ? iso.slice(0, 10).split("-").reverse().join("/") : "—");

/** זכאות לינה in words */
export function tashText(level: number, homeNightly: boolean): { value: string; means: string } {
  if (homeNightly || level >= 7) return { value: "לינה בבית", means: "לא משובץ למשימות עם שעות לילה" };
  if (!level) return { value: "אין", means: "בלי הגבלת לילות" };
  return { value: `סוג ${level}`, means: `עד ${7 - level} לילות בשבוע בארגון` };
}

/** the score's parts, for the breakdown (the earlier score = switch/opening + corrections + duties before + credits before) */
export function scoreTotal(s: NonNullable<MyProfile["score"]>): number {
  return Number(s.earlier) + Number(s.cycle_credit ?? 0) + Number(s.cycle_points ?? 0);
}

/** the credit for days out of the unit not by choice, earlier cycles and this one (2.86) – shown apart from the duties */
export function scoreCredit(s: NonNullable<MyProfile["score"]>): number {
  return Math.round((Number(s.earlier_credit ?? 0) + Number(s.cycle_credit ?? 0)) * 10) / 10;
}

/** the request fields the employee picks from */
export const FIX_FIELDS = [
  "שם",
  "מסגרת",
  "דרגה",
  "טלפון",
  "סוג שירות · כניסה לקבע",
  "תחילת העסקה · סיום העסקה",
  "תאריך קליטה",
  "זכאות לינה",
  "הורה",
  "הקלה בעומס",
  "תפקיד שני",
  "המשימות שלי",
  "הניקוד",
  "אחר",
] as const;

/** Where the score stands against the group's average, in words (2.73). */
export function scoreWords(total: number, avg: number | null): string | null {
  if (avg == null) return null;
  const d = total - avg;
  const near = Math.max(Math.abs(avg) * 0.02, 0.05);
  if (Math.abs(d) < near) return "בדיוק בממוצע – המנוע ישבץ אותך כמו את כולם.";
  const slight = Math.abs(d) <= Math.max(Math.abs(avg) * 0.1, 1);
  return d > 0
    ? `${slight ? "מעט " : ""}מעל הממוצע – המנוע ישבץ אותך ${slight ? "קצת " : ""}פחות בהמשך.`
    : `${slight ? "מעט " : ""}מתחת לממוצע – סביר שתשובץ ${slight ? "קצת " : ""}יותר בהמשך.`;
}
