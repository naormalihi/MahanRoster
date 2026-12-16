/** The soldier record as the soldiers screen shows and edits it. */

export interface SoldierLoadRole {
  load_role_id: string;
  name: string;
  factor: number;
  valid_from: string;
  valid_to: string | null;
}

export interface SoldierDetail {
  id: string;
  full_name: string;
  service_type: "mandatory" | "career";
  gender: "male" | "female" | null;
  gaf_id: string;
  gaf_name: string;
  rank_name: string;
  appointment_rank_id: string | null;
  /** his own rank, by the HR file (an appointment rank may stand in for it) */
  computed_rank_id?: string | null;
  appointment_rank_until: string | null;
  enlistment_date: string | null;
  release_date: string | null;
  career_start_date: string | null;
  /** an officer (3.0.1): measured with the קבע all along – entering קבע splits nothing for him */
  with_career?: boolean;
  range_valid_until: string | null;
  /** the employee updated their own range validity (cleared when anyone else changes it) */
  range_self_updated_at?: string | null;
  is_shachar: boolean;
  shachar_start_date: string | null;
  parent_status: boolean;
  parent_override: boolean | null;
  parent_override_reason: string | null;
  parent_override_until: string | null;
  second_role_signed_at: string | null;
  home_nightly: boolean;
  home_nightly_override: boolean | null;
  home_nightly_override_reason: string | null;
  home_nightly_override_until: string | null;
  /** מגבלת לינה 1–7: nights a week he must sleep at home */
  tash_level: number | null;
  /** mobile number, 9725XXXXXXXX */
  phone?: string | null;
  /** set when a new soldier first enters a cycle; his training period runs from it */
  unit_join_date?: string | null;
  /** a new soldier's opening score (his group's mean) */
  opening_score?: number | null;
  /** חובה ↔ קבע: the cycle start where the service changed, the score it got (its new group's mean) */
  service_switch_at?: string | null;
  service_switch_score?: number | null;
  service_switch_to?: string | null;
  /** the first cycle: the average replaced the opening score given for it */
  service_switch_drops_correction?: boolean;
  is_active: boolean;
  /** ערב חג done before the system, entered by hand – counts for a year from its date (2.81) */
  last_holiday_eve?: string | null;
  /** an annual task (אמ״ת/הגנ״ש) done before the system, entered by hand (3.1) */
  last_annual_task?: string | null;
  load_roles: SoldierLoadRole[];
}

/** Fields אחראי השיבוצים may change on the soldiers screen (the rest comes from the HR file). */
export type SoldierPatch = Partial<
  Pick<
    SoldierDetail,
    | "range_valid_until"
    | "appointment_rank_id"
    | "appointment_rank_until"
    | "is_shachar"
    | "shachar_start_date"
    | "parent_override"
    | "parent_override_reason"
    | "parent_override_until"
    | "second_role_signed_at"
    | "career_start_date"
    | "home_nightly_override"
    | "home_nightly_override_reason"
    | "home_nightly_override_until"
    | "tash_level"
    | "phone"
    | "unit_join_date"
    | "last_holiday_eve"
    | "last_annual_task"
    | "is_active"
  >
>;

export interface LoadRoleRef {
  id: string;
  name: string;
  factor: number;
}

export const todayIso = () => new Date().toISOString().slice(0, 10);

const addDaysIso = (iso: string, n: number) => {
  const d = new Date(iso + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};

/** Service type today: career once the career start date has arrived (same rule as each cycle). */
export function effectiveService(s: Pick<SoldierDetail, "career_start_date" | "service_type">, today = todayIso()) {
  if (!s.career_start_date) return s.service_type;
  return s.career_start_date <= today ? "career" : "mandatory";
}

/**
 * Entering career inside a cycle (app.career_switch): the cycle counts as the service he spends most
 * of it in (a tie – mandatory), and he serves only in that part. null when the date is not inside.
 */
export function careerSwitch(
  career: string | null | undefined,
  from: string,
  to: string,
): { service: "mandatory" | "career"; offFrom: string; offTo: string | null } | null {
  if (!career || career <= from || career > to) return null;
  const days = (a: string, b: string) => Math.round((Date.parse(b) - Date.parse(a)) / 86_400_000);
  const mandatoryDays = days(from, career);
  const careerDays = days(career, to) + 1;
  return careerDays > mandatoryDays
    ? { service: "career", offFrom: from, offTo: addDaysIso(career, -1) }
    : { service: "mandatory", offFrom: career, offTo: null };
}

export type RangeState = "missing" | "expired" | "expiring" | "valid";

export function rangeState(until: string | null, today = todayIso(), warnDays = 30): RangeState {
  if (!until) return "missing";
  if (until < today) return "expired";
  if (until <= addDaysIso(today, warnDays)) return "expiring";
  return "valid";
}

/** Parent for scheduling: a manual override (while in force) wins over the file. */
export function effectiveParent(s: Pick<SoldierDetail, "parent_status" | "parent_override" | "parent_override_until">, today = todayIso()) {
  if (s.parent_override !== null && (!s.parent_override_until || s.parent_override_until >= today)) return s.parent_override;
  return s.parent_status;
}

/** לינה בבית (home every night): a manual override (while in force) wins over the file. */
export function effectiveHomeNightly(
  s: Pick<SoldierDetail, "home_nightly" | "home_nightly_override" | "home_nightly_override_until">,
  today = todayIso(),
) {
  if (s.home_nightly_override !== null && (!s.home_nightly_override_until || s.home_nightly_override_until >= today)) return s.home_nightly_override;
  return s.home_nightly;
}

/** The soldier's relief roles in force today, largest relief (lowest factor) first. */
export function activeLoadRoles(s: Pick<SoldierDetail, "load_roles">, today = todayIso()): SoldierLoadRole[] {
  return s.load_roles.filter((r) => r.valid_from <= today && (!r.valid_to || r.valid_to >= today)).sort((a, b) => a.factor - b.factor);
}

/** The relief that applies: the largest one (lowest factor) – roles never multiply. */
export function activeLoadRole(s: Pick<SoldierDetail, "load_roles">, today = todayIso()): SoldierLoadRole | null {
  return activeLoadRoles(s, today)[0] ?? null;
}

/** The line under the זכאות הלינה level, on the soldier card and in "הוספת עובד". */
export const tashHelp = (level: number | null | undefined) =>
  level
    ? level === 7
      ? "בבית כל לילה – בלי משימות לילה"
      : `${level} לילות בבית בשבוע – עד ${7 - level} לילות בארגון`
    : "כמה לילות בשבוע חייב לישון בבית";

export const TASH_LEVELS = [1, 2, 3, 4, 5, 6, 7] as const;
