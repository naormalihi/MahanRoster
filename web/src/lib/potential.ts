import { frameworkName } from "./gafName";

/** Potential matrix (מטריצת הפוטנציאל): soldier × duty category. */

export interface PotentialCell {
  soldier_id: string;
  category_id: string;
  value: number; // computed: 1, 0 or a share of the cycle days
  best_task_type_id: string;
  reasons: string[]; // why the cell is 0
  available_days: number;
  cycle_days: number;
  override_value: number | null;
  override_reason: string | null;
}

export interface SnapshotSoldier {
  soldier_id: string;
  rank_name: string;
  service_type: "mandatory" | "career";
  is_parent: boolean;
  qualifies_day_only: boolean;
  balance_population: string;
  baseline_score: number;
  /** of baseline_score: availability credits of earlier cycles (2.86) */
  baseline_credit?: number;
  /** Soldiers who can share load inside the population (connected duty categories). */
  fairness_group?: string | null;
  fairness_label?: string | null;
  /** Availability credit of the last run: days out of the unit not by choice, and their points. */
  credit_days?: number;
  credit?: number;
  /** The duty count the last run aimed at for him in the cycle (2.87). */
  duty_target?: number | null;
  /** 3.8.0: the target by task type – his fair share of each duty he can do */
  duty_target_parts?: Record<string, number> | null;
}

export interface DailyAvailability {
  day: string;
  category_id: string;
  available: number;
}

export const REASON_LABEL: Record<string, string> = {
  service: "המשימה מוגבלת לחובה או לקבע",
  population: "האוכלוסייה לא זכאית",
  rank: "הדרגה מחוץ לטווח",
  gender: "מגדר",
  qualifying_only: "משרת הורה או פטור מזכה – רק ממלכת יום",
  not_priority: "לא בעל פטור – המשימה רק לבעלי פטור",
  not_qualifying: "ממלכת יום – רק לאוכלוסיות שהוגדרו לה, למשרתי הורה ולבעלי פטור מזכה",
  shachar: "שח\"ר – המשימה לא מסומנת מתאימה",
  shachar_only: "המשימה רק לשח\"ר",
  second_role: "תפקיד שני – רק משימות חיליות",
  tash_closed: "המשימה לא מתאימה לבעלי זכאות לינה",
  tash_nights: "מגבלת לינה – יותר לילות בארגון בשבוע ממה שמותר לו",
  home_nightly: "לינה בבית – והמשימה כוללת לילה",
  unavailable: "לא זמין בכל המחזור (היעדרות, פטור, תחילת/סיום העסקה, מעבר לקבע או תקופת הכשרה)",
  weapon_range: "מטווח לא בתוקף ביום המשימה",
  not_enlisted: "לפני תאריך תחילת ההעסקה",
  released: "אחרי תאריך סיום ההעסקה",
  before_career: "לפני הכניסה לקבע (במחזור הזה נחשב קבע)",
  after_career: "אחרי המעבר לקבע (במחזור הזה נחשב חובה)",
  grace: "חדש ביחידה (תקופת חסד)",
  exemption: "פטור מאושר",
  absence: "היעדרות",
  date_block: "חסימת תאריך",
  removed: "הוסר מהמשימה הזו",
  personal_constraint: "אילוץ אישי",
  penalty_other: "משבצת קנס של עובד אחר",
  busy: "משובץ במשימה סמוכה (כולל מנוחה)",
  holiday_eve: "עשה ערב חג בשנה האחרונה",
  at_cap: "בתקרה החודשית",
  gaf_rule: "עתודת חובה – רק ממסגרת המבצע",
  other_role: "כבר משובץ במשימה הזו בתפקיד אחר",
};

export const reasonText = (reasons: string[]) => reasons.map((r) => REASON_LABEL[r] ?? r).join(" · ");

export const effective = (c: Pick<PotentialCell, "value" | "override_value">) => c.override_value ?? c.value;

/** How a cell is shown: "1", "" (not eligible) or "0.67". */
export const cellText = (v: number) => (v === 0 ? "" : v === 1 ? "1" : v.toFixed(2));

export interface CategorySummary {
  category_id: string;
  total: number; // sum of the cells (soldier-equivalents for the whole cycle)
  full: number; // cells equal to 1
  partial: number; // 0 < cell < 1
  overrides: number;
}

export function summarize(cells: PotentialCell[], categoryIds: string[]): CategorySummary[] {
  const by = new Map<string, CategorySummary>(categoryIds.map((id) => [id, { category_id: id, total: 0, full: 0, partial: 0, overrides: 0 }]));
  for (const c of cells) {
    const s = by.get(c.category_id);
    if (!s) continue;
    const v = effective(c);
    s.total += v;
    if (v === 1) s.full++;
    else if (v > 0) s.partial++;
    if (c.override_value !== null) s.overrides++;
  }
  for (const s of by.values()) s.total = Math.round(s.total * 100) / 100;
  return categoryIds.map((id) => by.get(id)!);
}

export function overrideProblems(value: number, reason: string): string | null {
  if (!(value >= 0 && value <= 1)) return "ערך בין 0 ל-1";
  if (Math.round(value * 100) !== value * 100) return "עד שתי ספרות אחרי הנקודה";
  if (!reason.trim()) return "חובה לכתוב נימוק";
  return null;
}

// ---------------------------------------------------------------------------
// Export to the base: a summary per category and a list of names
// ---------------------------------------------------------------------------

export interface ExportSoldier {
  id: string;
  full_name: string;
  gaf_name: string;
  rank_name: string;
}

export function exportSheets(
  soldiers: ExportSoldier[],
  categories: { id: string; name: string }[],
  cells: PotentialCell[],
  cycleName: string,
) {
  const at = new Map(cells.map((c) => [`${c.soldier_id}|${c.category_id}`, effective(c)]));
  const summary = summarize(cells, categories.map((c) => c.id));
  const summaryRows: (string | number)[][] = [
    [`פוטנציאל – ${cycleName}`],
    [],
    ["קטגוריה", "סה\"כ פוטנציאל", "זמינים לכל המחזור", "זמינים חלקית"],
    ...categories.map((c, i) => [c.name, summary[i].total, summary[i].full, summary[i].partial]),
  ];
  const names = soldiers
    .filter((s) => categories.some((c) => (at.get(`${s.id}|${c.id}`) ?? 0) > 0))
    .sort((a, b) => a.gaf_name.localeCompare(b.gaf_name, "he") || a.full_name.localeCompare(b.full_name, "he"));
  const nameRows: (string | number | null)[][] = [
    ["שם מלא", "מסגרת", "דרגה", ...categories.map((c) => c.name)],
    ...names.map((s) => [
      s.full_name,
      frameworkName(s.gaf_name),
      s.rank_name,
      ...categories.map((c) => {
        const v = at.get(`${s.id}|${c.id}`) ?? 0;
        return v === 0 ? null : v;
      }),
    ]),
  ];
  return { summaryRows, nameRows };
}

// ---------------------------------------------------------------------------
// Availability heat map: weeks × categories
// ---------------------------------------------------------------------------

export interface WeekCell {
  week_start: string;
  min: number; // fewest available soldiers on a day of that week
  worst_day: string;
}

/** Weeks start on Sunday, as in Israel. */
export function weekly(daily: DailyAvailability[], categoryId: string): WeekCell[] {
  const weeks = new Map<string, WeekCell>();
  for (const d of daily.filter((x) => x.category_id === categoryId).sort((a, b) => a.day.localeCompare(b.day))) {
    const dt = new Date(d.day + "T12:00:00Z");
    dt.setUTCDate(dt.getUTCDate() - dt.getUTCDay());
    const key = dt.toISOString().slice(0, 10);
    const w = weeks.get(key);
    if (!w) weeks.set(key, { week_start: key, min: d.available, worst_day: d.day });
    else if (d.available < w.min) Object.assign(w, { min: d.available, worst_day: d.day });
  }
  return [...weeks.values()];
}

/** 0 (worst) … 1 (best) relative to the category's own range, for colouring. */
export function heat(value: number, all: number[]): number {
  const lo = Math.min(...all), hi = Math.max(...all);
  return hi === lo ? 1 : (value - lo) / (hi - lo);
}

/** One cause of the days a fraction leaves out (public.potential_cell_why). */
export interface PotentialWhy {
  cause: "not_enlisted" | "released" | "grace" | "absence" | "exemption" | string;
  detail: string | null;
  from_day: string;
  to_day: string;
  days: number;
}

export const WHY_LABEL: Record<string, string> = {
  not_enlisted: "לפני תחילת ההעסקה",
  released: "אחרי סיום ההעסקה",
  before_career: "לפני הכניסה לקבע",
  after_career: "אחרי המעבר לקבע",
  grace: "חדש ביחידה",
  absence: "היעדרות",
  exemption: "פטור",
};

/** "01.06–30.06" or "15.03" */
export function whyRange(from: string, to: string): string {
  const f = (d: string) => `${d.slice(8, 10)}.${d.slice(5, 7)}`;
  return from === to ? f(from) : `${f(from)}–${f(to)}`;
}

/**
 * The matrix's columns in order (2.81.2): the categories performed by mandatory employees first, then
 * those of officers and career – by the share of mandatory among who can do each (the cells above 0).
 * Ties – and categories no one can do – keep the catalog's order.
 */
export function orderByPopulation<T extends { id: string }>(categories: T[], cells: PotentialCell[], snapshot: Pick<SnapshotSoldier, "soldier_id" | "service_type">[]): T[] {
  const service = new Map(snapshot.map((s) => [s.soldier_id, s.service_type]));
  const share = new Map<string, number>();
  for (const c of categories) {
    const can = cells.filter((x) => x.category_id === c.id && effective(x) > 0);
    share.set(c.id, can.length ? can.filter((x) => service.get(x.soldier_id) === "mandatory").length / can.length : -1);
  }
  const at = new Map(categories.map((c, i) => [c.id, i]));
  return [...categories].sort((a, b) => Math.round(((share.get(b.id) ?? -1) - (share.get(a.id) ?? -1)) * 10) || at.get(a.id)! - at.get(b.id)!);
}
