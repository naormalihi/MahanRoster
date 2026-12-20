import type { UnitKpis } from "../lib/dashboard";
import { maxDaysError, needsApproval } from "../lib/requestList";
import type { MyCycle, MyProfile, StaffFixRequest } from "../lib/profile";
import { validUntil, type MyRange, type PlannedRange, type PlannedRangeInput } from "../lib/range";
import type { Inversion } from "../lib/fairness";
import type { AnomalyFloor, HolidayRepeat, InvalidAssignment } from "../lib/draftChecks";
import type { PotentialWhy } from "../lib/potential";
import type { FeedbackDraft, FeedbackItem, FeedbackStatus } from "../lib/feedback";
import type { FrameworkSelection } from "../lib/frameworks";
import type { ContactEntry, MyContact } from "../lib/contacts";
/**
 * Demo backend: a fictitious unit in memory. Lets the app run, be reviewed and
 * be screenshotted with no Supabase project. Nothing here is real.
 *
 * Users (any password): naat – אחראי השיבוצים (asks for a 6-digit code, any code works)
 *                       board – the shared view account
 *                       new.user – a viewer who must change the password first
 */

import type { AddSoldierResult, AddSoldierRow } from "../lib/addSoldier";
import type { DutyMessage } from "../lib/dutyMessage";
import type { MyDuty, UnackedDuty } from "../lib/me";
import type { MySwap, SwapAttemptRow, SwapLogRow, SwapOptions } from "../lib/swaps";
import type { NaatBoard, NaatInput, NaatRow } from "../lib/naat";
import { addMonths, monthStart, rotaDays, rotaGaf, type FrameRota, type FrameRotaInput, type FrameRotaMonth, type MyFrameRota } from "../lib/frameRota";
import type { AnnualLast, AnnualRepeat, Api, ApplyResult, BoardRow, HealthRow, Me, MfaState, NamedRef, NoAccountRow, RankItem, Role, ScoreCorrection, SlotPeople, SlotPerson } from "../lib/api";
import { DAY_TYPE_LABEL, HOLIDAY_KIND_NAME, HOLIDAY_NAME, israeliHolidays, type HolidayKey, type HolidayKind, type CalendarDay, type DayTypeRef, type Population, type ScoreMultiplier, type ScoreMultiplierInput, type ScoringSettings, type TaskType, type TaskTypeInput } from "../lib/catalog";
import {
  absenceSpan,
  addDaysIso,
  localMidnight,
  type Absence,
  type AbsenceInput,
  type Cycle,
  type CycleInput,
  type DateBlock,
  type DateBlockInput,
  type Exemption,
  type ExemptionDecision,
  type ExemptionInput,
  type ExemptionUpdate,
  type ExemptionType,
  autoStatus,
  canArchive,
  stageStates,
  type StageFacts,
} from "../lib/cycles";
import { dayKey } from "../lib/dates";
import type { Alias, NewSlot, RankRef, SlotDraft, SlotRow } from "../lib/baseSchedule";
import type { AppUser, CreatableRole } from "../lib/users";
import type { AppNotification } from "../lib/notifications";
import type { UnitDashboard } from "../lib/dashboard";
import type { Candidate, DraftAssignment, Role as DraftRole } from "../lib/draft";
import type { ScheduleJob } from "../lib/schedule";
import type { DailyAvailability, PotentialCell, SnapshotSoldier } from "../lib/potential";
import type { ExistingSoldier, RosterPlan } from "../lib/roster";
import type { LoadRoleRef, SoldierDetail, SoldierLoadRole, SoldierPatch } from "../lib/soldiers";

type Extra = Omit<SoldierDetail, keyof ExistingSoldier | "gaf_id" | "load_roles"> & { load_roles: SoldierLoadRole[] };
const LOAD_ROLES: LoadRoleRef[] = [
  { id: "lr1", name: "ראש צוות", factor: 0.5 },
  { id: "lr2", name: "כונן", factor: 0.7 },
];

const GAFIM = ["מבצעים", "טכני", "מודיעין", "לוגיסטיקה"];
// neutral names, read from the military ones in files (index order kept for the demo rules)
const RANK_ALIASES: [string, string][] = [["חובה 1", "טוראי"], ["חובה 2", "רב\"ט"], ["חובה 3", "סמל"], ["חובה 4", "סמ\"ר"],
  ["מקצועי 1", "רס\"ל"], ["מקצועי 2", "רס\"ר"], ["מקצועי 3", "רס\"מ"], ["מוביל 2", "סגן"], ["אקדמאי 1", "קמ\"א"],
  ["מוביל 3", "סרן"], ["בכיר 1", "רס\"ן"], ["בכיר 2", "סא\"ל"]];
const RANKS = RANK_ALIASES.map(([n]) => n);
const NOT_IN_DUTIES = new Set(["מקצועי 2", "מקצועי 3", "בכיר 2"]);
const FIRST = ["נועה", "איתי", "מאיה", "יונתן", "שירה", "עומר", "תמר", "אורי", "הילה", "דניאל", "רוני", "אלון", "ליה", "גיא", "עדי", "נדב"];
const LAST = ["כהן", "לוי", "מזרחי", "פרץ", "ביטון", "אברהם", "פרידמן", "שושן", "אזולאי", "דהן", "חדד", "גבאי"];

const TASKS: { name: string; category: string; color: string; start: number; hours: number; perf: number; res: number; days: number[] }[] = [
  { name: "שמירות חובה", category: "שמירה", color: "#3b6ea8", start: 8, hours: 24, perf: 2, res: 2, days: [0, 1, 2, 3, 4] },
  { name: "ממלכת יום", category: "שמירה", color: "#5a4fa0", start: 8, hours: 9, perf: 2, res: 2, days: [0, 1, 2, 3, 4] },
  { name: "קצין תורן", category: "קצין תורן", color: "#2f7d5b", start: 8, hours: 24, perf: 1, res: 1, days: [0, 1, 2, 3, 4] },
  { name: "מפקד שער | ש.ג קבע", category: "מפקד שער", color: "#9a6a1f", start: 8, hours: 24, perf: 1, res: 1, days: [0, 1, 2, 3, 4] },
  { name: "שמירות חובה", category: "שמירה", color: "#3b6ea8", start: 8, hours: 48, perf: 2, res: 2, days: [5] },
  { name: "קצין הגנ\"ק", category: "קצין תורן", color: "#2f7d5b", start: 8, hours: 48, perf: 1, res: 1, days: [5] },
  { name: "מטבח", category: "משימות", color: "#a04f5e", start: 12, hours: 44, perf: 2, res: 1, days: [5] },
];

function rng(seed: number) {
  return () => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed / 0x7fffffff;
  };
}

const CATEGORIES: NamedRef[] = ["הגנ\"ש", "קצין תורן", "מפקד שער", "ממלכת", "שמירות חובה", "משימות חיליות", "רס\"ר", "מפקד תורן", "מטבח"].map((name, i) => ({ id: `c${i}`, name }));
const POPULATIONS: Population[] = [
  { code: "mandatory", name: "חובה" },
  { code: "career", name: "קבע" },
  { code: "officer", name: "מובילים" },
  { code: "major", name: "בכירים" },
];
const tt = (code: string, name: string, cat: number, weight: number, o: Partial<TaskTypeInput> = {}): TaskType => ({
  id: `t_${code}`, code, name, category_id: `c${cat}`, weight, min_rest_hours: 0, service_restriction: "any",
  requires_weapon: false, is_weekend_type: false, includes_holidays: false, shachar_compatible: false, shachar_only: false, second_role_allowed: false, tash_rule: "auto", qualifying_duty: false,
  allowed_rank_ids: null, gender: null,
  default_start_time: "08:00", default_end_time: "08:00", weekday_hours: null, color: null, is_active: true, ...o,
}) as TaskType;
// the unit's duty catalog (names, weights and what a weight covers) – a catalog, not personal data
const DEMO_TASKS: TaskType[] = [
  tt("hagnash", "הגנ\"ש", 0, 9, { is_annual: true, includes_holidays: true, is_weekend_type: true, allowed_rank_ids: ["r4", "r5", "r6", "r7", "r8", "r9"], requires_weapon: true, color: "#2f7d5b" }),
  tt("katzin_toran", "קצין תורן", 1, 1, { allowed_rank_ids: ["r7", "r8", "r9"], color: "#3b6ea8" }),
  tt("katzin_toran_shabbat", "קצין הגנ\"ק", 1, 2.6, { allowed_rank_ids: ["r7", "r8", "r9"], is_weekend_type: true, color: "#3b6ea8" }),
  tt("mamlachat_yom", "ממלכת יום", 3, 1, { qualifying_duty: true, priority_only: true, shachar_compatible: true, default_end_time: "17:00", color: "#6a7ab0" }),
  tt("shmirot_chova", "שמירות חובה", 4, 1, { service_restriction: "mandatory", allowed_rank_ids: ["r0", "r1", "r2", "r3"], requires_weapon: true, min_rest_hours: 24, default_start_time: "13:00", default_end_time: "13:00", color: "#9a6a1f" }),
  tt("mefaked_shaar", "מפקד שער | ש.ג קבע", 2, 2.6, { allowed_rank_ids: ["r4", "r5", "r6", "r7", "r8", "r9"], requires_weapon: true, color: "#9a6a1f" }),
  tt("mesimot_chayliyot", "אמ\"ת", 5, 13, { is_annual: true, includes_holidays: true, is_weekend_type: true, allowed_rank_ids: ["r7", "r8", "r9", "r10"], requires_weapon: true, min_rest_hours: 24, default_start_time: "10:00", default_end_time: "10:00", color: "#7a3e9d" }),
  tt("rasar", "רס\"ר", 6, 7, { service_restriction: "mandatory", allowed_rank_ids: ["r0", "r1", "r2", "r3"], default_end_time: "17:00", color: "#a04f5e" }),
  tt("rasar_tash", "רס\"ר הקלת ת\"ש", 6, 5, { service_restriction: "mandatory", allowed_rank_ids: ["r0", "r1", "r2", "r3"], tash_rule: "home", color: "#a04f5e" }),
  tt("mitbach", "מטבח", 8, 4, { color: "#b0603a" }),
  tt("mitbach_pesach", "הכשרת מטבח לפסח", 8, 1, { color: "#b0603a" }),
  tt("mefaked_toran", "מפקד תורן", 7, 1, {
    allowed_rank_ids: ["r10"], min_rest_hours: 24, color: "#8a3b2e",
    weekday_hours: { "0": "06:00-08:00+1", "1": "08:00-08:00", "2": "08:00-08:00", "3": "08:00-08:00", "4": "08:00-18:00", after_holiday: "06:00-08:00+1" },
  }),
];

const EXEMPTION_TYPES: ExemptionType[] = [
  { id: "e_full", name: "פטור מלא", qualifies_day_only: false, allows_partial_restriction: true },
  { id: "e_part", name: "פטור חלקי", qualifies_day_only: false, allows_partial_restriction: true, requires_duty_list: true },
  { id: "e_qual", name: "פטור מזכה – ממלכת יום בלבד", qualifies_day_only: true, allows_partial_restriction: true },
  { id: "e_med", name: "רפואי", qualifies_day_only: false, allows_partial_restriction: true },
  { id: "e_kaps", name: "קפ\"ס", qualifies_day_only: false, allows_partial_restriction: true },
  { id: "e_shachar", name: "שח\"ר", qualifies_day_only: false, allows_partial_restriction: true },
  { id: "e_bereaved", name: "משפחה שכולה", qualifies_day_only: false, allows_partial_restriction: true },
  { id: "e_tash7", name: "לינה בבית", qualifies_day_only: false, allows_partial_restriction: false, home_nightly: true },
  // the unit uses only these two (2.62.1)
].map((t) => ({ ...t, is_active: t.id === "e_full" || t.id === "e_part" }));
const ABSENCE_TYPES = ["חופשה", "קורס", "יציאה לחו\"ל", "מחלה", "אחר", "מבחן"].map((name, i) => ({
  id: `a${i}`,
  name,
  requires_reason: name === "אחר" || name === "מבחן",
  max_days: name === "אחר" ? 7 : name === "מבחן" ? 1 : null,
  max_per_cycle: name === "מבחן" ? 6 : null,
  approval_over_max: name === "אחר",
}));
/** the database's rule (2.76): a reason on every block, and on an absence of a type that says nothing */
const needReason = (reason: string | null | undefined, msg: string) => {
  if (!reason?.trim()) throw new Error(msg);
  return reason.trim();
};

const delay = (ms = 150) => new Promise((r) => setTimeout(r, ms));
const iso = (d: Date) => d.toISOString().slice(0, 10);

export class DemoApi implements Api {
  readonly demo = true;
  private user: { name: string; roles: Role[]; mustChange: boolean; aal2: boolean; username?: string; renamedAt?: number } | null = null;
  // version 2.1: soldier accounts (username → soldier) and open invite codes (code → soldier, expiry)
  private accounts = new Map<string, string>();
  private invites = new Map<string, { soldier_id: string; created: string; expires: string; used: boolean; sent?: string }>();
  // stage 2.5: the demo soldier's notifications
  private notes: AppNotification[] = [
    { id: "n1", type: "reserve_activated", title: "העתודה שלך הופעלה – אתה מבצע את המשימה", body: "קצין תורן, ג׳ 05/01 08:00", url: "/",
      requires_ack: true, read_at: null, acked_at: null, created_at: new Date(Date.now() - 20 * 60_000).toISOString() },
    { id: "n2", type: "exemption_decided", title: "בקשת הפטור אושרה", body: "פטור מלא, 10/08–20/08", url: "/requests",
      requires_ack: false, read_at: null, acked_at: null, created_at: new Date(Date.now() - 5 * 3600_000).toISOString() },
    { id: "n3", type: "board_published", title: "לוח השיבוצים פורסם – דצמבר 2026 – מאי 2027", body: "יש לך 3 משימות ו-2 עתודות. הראשונה: א׳ 03/01 08:00.",
      url: "/", requires_ack: false, read_at: new Date().toISOString(), acked_at: null, created_at: new Date(Date.now() - 3 * 86_400_000).toISOString() },
  ];
  private soldierList: ExistingSoldier[] = [];
  private gafList: NamedRef[] = GAFIM.map((name, i) => ({ id: `g${i}`, name }));
  private rankList: RankItem[] = RANK_ALIASES.map(([name, alias], i) => ({ id: `r${i}`, name, aliases: [alias], in_duties: !NOT_IN_DUTIES.has(name) }));
  private keyCheck: string | null = null;
  private boardRows: BoardRow[] = [];
  // the people of a demo board duty, made on first use (the demo board is not built from assignments)
  private boardPeople = new Map<string, SlotPerson[]>();
  private extra = new Map<string, Extra>();
  private tasks: TaskType[] = DEMO_TASKS.map((t) => ({ ...t }));
  private scoring: ScoringSettings = { night_window: "22:00-06:00", weekend_weekdays: [5, 6], surprise_multiplier: 1.3, surprise_notice_hours: 72, exemption_deadline_days: 40, fairness_tolerance_pct: 20, grace_days: 90, min_gap_days: 7, solver_attempts: 3, solver_total_seconds: 600, load_cap_over: 3, load_cap_min: 2, briefing_reminder_hours: 24, ack_reminder_hours: 48, ack_escalation_hours: 24, range_validity_months: 6, range_warning_days: 14, range_notice_days: 30, swap_requires_approval: true };
  // the unit's additions: weekend +3; eves of the big holidays +6, the other holiday days +3
  private multipliers: ScoreMultiplier[] = [
    { id: "m_we", name: "סוף שבוע", value: 3, day_types: [], holidays: [], holiday_kinds: [], weekdays: [5, 6], time_window: null, date_from: null, date_to: null, skip_shabbat_types: true, is_active: true },
    ...(
      [
        ["rosh_hashana", "eve", 6], ["rosh_hashana", "day", 3], ["yom_kippur", "eve", 6], ["yom_kippur", "day", 3],
        ["sukkot", "eve", 6], ["sukkot", "day", 3], ["sukkot", "chol_hamoed", 3], ["pesach", "eve", 6], ["pesach", "day", 3],
        ["pesach", "chol_hamoed", 3], ["shavuot", "eve", 3], ["shavuot", "day", 3], ["independence", "day", 3],
        ["hanukkah", "day", 3], ["purim", "day", 3], ["fast", "eve", 3], ["fast", "day", 3], ["minor", "day", 3],
      ] as [HolidayKey, HolidayKind, number][]
    ).map(([h, k, value]) => ({
      id: `m_${h}_${k}`, name: `${HOLIDAY_NAME[h]} · ${HOLIDAY_KIND_NAME[k]}`, value, day_types: [], holidays: [h], holiday_kinds: [k],
      weekdays: [], time_window: null, date_from: null, date_to: null, skip_shabbat_types: false, is_active: true, holiday_cell: true,
    })),
  ];
  private dayTypeList: DayTypeRef[] = Object.entries(DAY_TYPE_LABEL).map(([code, name]) => ({ code, name }));
  private cycleList: Cycle[] = [
    { id: "c-2", name: "דצמבר 2024 – מאי 2025", start_date: "2024-12-01", end_date: "2025-05-31", exemption_deadline: null, status: "published", published_at: "2024-11-20T10:00:00Z", archived_at: "2026-06-01T03:00:00Z" },
    { id: "c-1", name: "יוני–נובמבר 2025", start_date: "2025-06-01", end_date: "2025-11-30", exemption_deadline: null, status: "published", published_at: "2025-05-20T10:00:00Z", archived_at: null },
    { id: "c0", name: "דצמבר 2025 – מאי 2026", start_date: "2025-12-01", end_date: "2026-05-31", exemption_deadline: null, status: "published", published_at: "2025-11-20T10:00:00Z", archived_at: null },
    { id: "c1", name: "יוני–נובמבר 2026", start_date: "2026-06-01", end_date: "2026-11-30", exemption_deadline: null, status: "published", published_at: "2026-05-20T10:00:00Z" },
    { id: "c2", name: "דצמבר 2026 – מאי 2027", start_date: "2026-12-01", end_date: "2027-05-31", exemption_deadline: "2026-10-22T23:59:59+03:00", status: "collecting", published_at: null },
  ];
  private exemptionList: Exemption[] = [];
  private rosterAt: string | null = "2026-11-01T08:00:00Z";
  private absenceList: Absence[] = [];
  private blockList: DateBlock[] = [];
  private seq = 0;
  private aliasList: Alias[] = [
    ["אמ\"ת גבעת המורה", "t_mesimot_chayliyot"], ["אמ\"ת חרבית", "t_mesimot_chayliyot"], ["שיפוט צד", "t_mesimot_chayliyot"],
    ["רסר הקלת\"ש", "t_rasar"], ["רסר טקס רלצד", "t_rasar"], ["ממלכת יום", "t_mamlachat_yom"],
    ["ש.ג דרום 7-11", "t_mefaked_shaar"], ["צפון 10-13,16-16", "t_mefaked_shaar"],
  ].map(([alias, task_type_id]) => ({ alias, task_type_id }));
  private slotsByCycle = new Map<string, SlotRow[]>();
  private jobs: (ScheduleJob & { cycle_id: string })[] = [];
  private draft: (DraftAssignment & { cycle_id: string })[] = [];
  private overrides = new Map<string, { value: number; reason: string }>();
  private calendar: CalendarDay[] = israeliHolidays("2026-09-01", "2027-08-31");

  private extraOf(id: string): Extra {
    if (!this.extra.has(id))
      this.extra.set(id, {
        appointment_rank_id: null, appointment_rank_until: null, is_shachar: false, shachar_start_date: null,
        parent_override: null, parent_override_reason: null, parent_override_until: null, second_role_signed_at: null,
        home_nightly_override: null, home_nightly_override_reason: null, home_nightly_override_until: null,
        load_roles: [],
      });
    return this.extra.get(id)!;
  }

  constructor() {
    const rand = rng(7);
    const pick = <T,>(xs: T[]) => xs[Math.floor(rand() * xs.length)];
    for (let i = 0; i < 60; i++) {
      const career = i % 3 === 0;
      this.soldierList.push({
        id: `s${i}`,
        soldier_key: `demo${String(i).padStart(60, "0")}`,
        full_name: `${pick(FIRST)} ${pick(LAST)}`,
        service_type: career ? "career" : "mandatory",
        gaf_name: pick(GAFIM),
        rank_name: career ? pick(RANKS.slice(4)) : pick(RANKS.slice(0, 4)),
        gender: rand() < 0.6 ? "male" : "female",
        enlistment_date: "2025-03-01",
        release_date: career ? null : "2027-09-01",
        career_start_date: career ? "2022-08-01" : null,
        unit_join_date: i === 5 ? "2026-12-15" : null, // one newcomer, to show
        range_valid_until: "2027-06-30",
        parent_status: false,
        home_nightly: i === 8 || i === 21,
        tash_level: 0,
        phone: i % 4 === 3 ? null : `97250555${String(i).padStart(4, "0")}`, // fictitious
        is_active: true,
      });
    }
    this.soldierList[3].range_valid_until = null;
    this.soldierList[5].range_valid_until = "2026-01-01";
    this.extraOf(this.soldierList[0].id).load_roles = [{ load_role_id: "lr1", name: "ראש צוות", factor: 0.5, valid_from: "2026-01-01", valid_to: null }];
    // Published board: three weeks from the most recent Sunday.
    const start = new Date();
    start.setHours(0, 0, 0, 0);
    start.setDate(start.getDate() - start.getDay());
    const mand = this.soldierList.filter((s) => s.service_type === "mandatory");
    const car = this.soldierList.filter((s) => s.service_type === "career");
    for (let d = 0; d < 21; d++) {
      const day = new Date(start);
      day.setDate(start.getDate() + d);
      for (const t of TASKS) {
        if (!t.days.includes(day.getDay())) continue;
        const s = new Date(day);
        s.setHours(t.start, 0, 0, 0);
        const e = new Date(s.getTime() + t.hours * 3600_000);
        const pool = t.category === "שמירה" || t.category === "משימות" ? mand : car;
        const people = Array.from({ length: t.perf + t.res }, () => pick(pool));
        this.boardRows.push({
          slot_id: `${t.name}-${iso(day)}`,
          starts_at: s.toISOString(),
          ends_at: e.toISOString(),
          task_name: t.name,
          category_name: t.category,
          color: t.color,
          performers: people.slice(0, t.perf).map((p) => p.full_name),
          reserves: people.slice(t.perf).map((p) => p.full_name),
          gafim: [...new Set(people.slice(0, t.perf).map((p) => p.gaf_name))],
          report_at: new Date(s.getTime() - 30 * 60_000).toISOString(),
          report_place: t.category === "שמירה" ? "שער ראשי" : "חדר מבצעים",
          briefing_at: null,
          briefing_place: null,
          updated_at: s.toISOString(),
          changed_after_publish: rand() < 0.04,
          instructions: t.name === "שמירות חובה" && day.getDay() === 5 ? "להגיע עם נשק אישי וכובע" : null,
        });
      }
    }
  }

  async signIn(username: string, password: string) {
    await delay();
    if (!password) throw new Error("שם משתמש או סיסמה שגויים");
    const u = username.trim().toLowerCase();
    if (u === "naat") this.user = { name: u, roles: ["coordinator"], mustChange: false, aal2: false };
    else if (u === "board") this.user = { name: u, roles: ["viewer"], mustChange: false, aal2: true };
    else if (u === "new.user") this.user = { name: u, roles: ["viewer"], mustChange: true, aal2: true };
    else if (u === "cmd") this.user = { name: u, roles: ["gaf_commander", "soldier"], mustChange: false, aal2: false }; // does duties too
    else if (u === "magad") this.user = { name: u, roles: ["unit_commander"], mustChange: false, aal2: true };
    else if (u === "chayal" || this.accounts.has(u)) this.user = { name: u, roles: ["soldier"], mustChange: false, aal2: true };
    else throw new Error("שם משתמש או סיסמה שגויים");
  }

  async signOut() {
    this.user = null;
  }

  async me(): Promise<Me | null> {
    if (!this.user) return null;
    const base = { userId: this.user.name, username: this.user.username ?? this.user.name, roles: this.user.roles, mustChangePassword: this.user.mustChange };
    const v = this.viewAs && Date.parse(this.viewAs.until) > Date.now() ? this.viewAs : null;
    if (!v) return base;
    const name = this.soldierList.find((s) => s.id === v.soldierId)?.full_name ?? "";
    // s1 is the demo's gaf commander: viewing him shows his "נתוני המסגרת"
    return { ...base, roles: v.soldierId === "s1" ? ["soldier", "gaf_commander"] : ["soldier"], viewAs: { soldierId: v.soldierId, name, until: v.until, username: v.soldierId === "s1" ? "mefaked" : "chayal", lastLogin: new Date(Date.now() - 26 * 3600_000).toISOString(), pushDevices: v.soldierId === "s1" ? 1 : 0 } };
  }

  /** "צפייה כעובד" in the demo: the employee's screens read his data */
  private viewAs: { soldierId: string; until: string } | null = null;

  async dataVersion() {
    return 0; // the demo lives in this tab: its screens load again after each action anyway
  }

  async viewAsStart(soldierId: string) {
    await delay(150);
    this.viewAs = { soldierId, until: new Date(Date.now() + 2 * 3600_000).toISOString() };
  }

  async viewAsStop() {
    await delay(100);
    this.viewAs = null;
  }

  async mfaState(): Promise<MfaState> {
    if (!this.user || this.user.aal2) return { needsVerify: false, needsEnroll: false };
    return { needsVerify: true, needsEnroll: false, factorId: "demo-factor" };
  }

  async mfaEnroll() {
    return { factorId: "demo-factor", qrSvg: "", secret: "DEMODEMODEMODEMO" };
  }

  async mfaVerify(_factorId: string, code: string) {
    await delay();
    if (!/^\d{6}$/.test(code)) throw new Error("הקוד שגוי או שפג תוקפו");
    if (this.user) this.user.aal2 = true;
  }

  async renameMe(username: string, password: string | null) {
    await delay(200);
    const u = this.user;
    if (!u) throw new Error("not signed in");
    if (u.roles.includes("viewer")) throw new Error("לחשבון הצפייה המשותף אין שינוי שם");
    const name = username.trim().toLowerCase();
    if (!/^[a-z0-9._-]{3,32}$/.test(name)) throw new Error("שם משתמש: 3–32 אותיות לטיניות קטנות, ספרות, נקודה, מקף או קו תחתון");
    if (name === (u.username ?? u.name)) return;
    if (!u.mustChange) {
      if (!password) throw new Error("הסיסמה הנוכחית שגויה");
      if (u.renamedAt && Date.now() - u.renamedAt < 7 * 86400000) throw new Error("אפשר לשנות שם משתמש פעם בשבוע");
      u.renamedAt = Date.now();
    }
    if (this.users.some((x) => x.username === name)) throw new Error("שם המשתמש כבר קיים");
    u.username = name;
  }

  async changePassword() {
    await delay();
    if (this.user) this.user.mustChange = false;
  }

  async nextPublished(fromIso: string) {
    return this.boardRows.filter((r) => r.starts_at >= fromIso).map((r) => r.starts_at).sort()[0] ?? null;
  }

  private errorsSeen = false;
  async markClientErrorsSeen() {
    this.errorsSeen = true;
    return 12;
  }

  async systemHealth(version: string) {
    const errors = this.errorsSeen
      ? { key: "errors", state: "ok", value: "אין", detail: "אין שגיאות חדשות. 12 מהשבוע סומנו כנקראו." }
      : null;
    return [
      { key: "backup", state: "ok", value: "הצליח היום 03:12", detail: "גיבוי מוצפן נשמר ב-GitHub ל-30 יום (schedule) · 412 ק״ב" },
      { key: "clock", state: "ok", value: "רץ לפני 6 דק׳", detail: "השעון מריץ תזכורות, התראות ובדיקות כל 15 דקות." },
      { key: "push", state: "bad", value: "7 לא נשלחו מעל שעתיים", detail: "7 התראות מחכות מאז 07.12 12:40 – הן בפעמון, רק לא בטלפון." },
      { key: "engine", state: "ok", value: "הרצה אחרונה 06.12 21:05", detail: "אין הרצות שנכשלו ב-7 הימים האחרונים, ואין בקשות שתקועות בתור." },
      errors ?? { key: "errors", state: "bad", value: "12 השבוע · 2 סוגים", detail: "9 פעמים · /my · עובד · 3.6.0\nTypeError: Failed to fetch\n3 פעמים · /board · אחראי שיבוצים · 3.6.0\nTypeError: Cannot read properties of undefined (reading 'name')" },
      { key: "version", state: "ok", value: `האתר והמסד – ${version}`, detail: "האתר ובסיס הנתונים באותה גרסה." },
      { key: "db_size", state: "ok", value: "31 מ״ב מתוך 500 · 6%", detail: "גדל 1.8 מ״ב בחודש – בקצב הזה מלא בעוד כ-260 חודשים. מעל 500 מ״ב השירות החינמי עלול לעבור לקריאה בלבד. הטבלאות הגדולות:\n6.3 מ״ב – audit_log\n1.9 מ״ב – cycle_soldier_snapshot" },
      { key: "storage", state: "ok", value: "לא בשימוש", detail: "המערכת לא שומרת קבצים. המגבלה: 1 ג״ב." },
      { key: "users", state: "ok", value: "164 מתוך 50,000", detail: "משתמשים שנכנסו ב-30 הימים האחרונים." },
      { key: "pause", state: "ok", value: "פעיל", detail: "שירות חינמי מושהה אחרי שבוע בלי שימוש. keep-alive פונה כל 3 ימים." },
      { key: "egress", state: "unknown", value: "לא נמדד מכאן", detail: "תעבורה יוצאת – 5 ג״ב בחודש. רואים אותה רק בדף השימוש של Supabase – בקישור." },
    ] as HealthRow[];
  }

  async reportClientError() {}

  private team: string[] = [];
  async myTeam() {
    return [...this.team];
  }
  async saveMyTeam(names: string[]) {
    this.team = [...names];
  }

  async board(fromIso: string, toIso: string) {
    await delay();
    return this.boardRows.filter((r) => r.starts_at >= fromIso && r.starts_at < toIso);
  }

  async soldiers() {
    await delay();
    return this.soldierList.map((s) => ({ ...s }));
  }

  async gafim() {
    return this.gafList;
  }

  async setMyTheme(): Promise<void> {}

  // "הצעות ומשוב" – fictitious examples
  private feedback: FeedbackItem[] = [
    { id: "fb1", created_at: new Date(Date.now() - 3600_000).toISOString(), kind: "idea", body: "יהיה נחמד לקבל תזכורת גם יום לפני המשימה, לא רק בבוקר.", sender_name: "עובד לדוגמה", anonymous: false, screen: "/my", app_version: "2.35.0", device: "phone", status: "new", note: null, reply: null, handled_by_name: null, handled_at: null },
    { id: "fb2", created_at: new Date(Date.now() - 86400_000).toISOString(), kind: "bug", body: "במסך הבקשות התאריך קפץ לחודש הבא כשבחרתי יום.", sender_name: null, anonymous: true, screen: "/requests", app_version: "2.34.1", device: "phone", status: "in_progress", note: "לבדוק בסמסונג", reply: null, handled_by_name: "naat", handled_at: new Date().toISOString() },
  ];

  async submitFeedback(d: FeedbackDraft): Promise<void> {
    await delay(300);
    this.feedback.unshift({
      id: crypto.randomUUID(), created_at: new Date().toISOString(), kind: d.kind, body: d.body.trim(), sender_name: d.anonymous ? null : (this.user?.name ?? "משתמש"),
      anonymous: d.anonymous, screen: d.screen, app_version: d.version, device: d.device, status: "new", note: null, reply: null, handled_by_name: null, handled_at: null,
    });
  }

  async feedbackList(): Promise<FeedbackItem[]> {
    await delay();
    return this.feedback.map((f) => ({ ...f }));
  }

  async feedbackNewCount(): Promise<number> {
    return this.feedback.filter((f) => f.status === "new").length;
  }

  async updateFeedback(id: string, status: FeedbackStatus, note: string | null, reply: string | null): Promise<void> {
    await delay(200);
    const f = this.feedback.find((x) => x.id === id);
    if (f) Object.assign(f, { status, note, reply, handled_by_name: "naat", handled_at: new Date().toISOString() });
  }
  async setMyRequestAlerts(): Promise<void> {}

  // "למי לפנות" – fictitious names and numbers
  private contacts: ContactEntry[] = [
    { user_id: "naat", display_name: "נועה דמו", phone: "972500000001", card_phone: null, role: "coordinator" },
    { user_id: "u-mm", display_name: "עידו דמו", phone: null, card_phone: null, role: "deputy" },
  ];

  async myContacts(): Promise<MyContact[]> {
    await delay();
    return this.contacts
      .filter((c) => c.role === "coordinator" || c.role === "deputy")
      .slice(0, 2)
      .map((c) => ({ display_name: c.display_name, role_label: c.role === "coordinator" ? 'אחראי השיבוצים' : 'ממלא מקום אחראי השיבוצים', phone: c.phone ?? c.card_phone ?? null, kind: "staff" as const }));
  }

  async soldierContactsList(): Promise<ContactEntry[]> {
    await delay();
    return this.contacts.map((c) => ({ ...c }));
  }

  async setSoldierContacts(list: { user_id: string; display_name: string; phone: string | null }[]) {
    await delay(200);
    this.contacts = list.map((c) => {
      const u = this.users.find((x) => x.user_id === c.user_id);
      return { ...c, card_phone: null, role: u?.roles[0]?.role ?? null };
    });
  }

  async ranks() {
    return this.rankList;
  }

  async unitKeyCheck() {
    return this.keyCheck;
  }

  async setUnitKeyCheck(v: string) {
    this.keyCheck = v;
  }

  private frameworks: FrameworkSelection | null = null;

  async rosterFrameworks() {
    return this.frameworks;
  }

  async setRosterFrameworks(sel: FrameworkSelection) {
    this.frameworks = sel;
  }

  async rekeySoldiers(pairs: { id: string; key: string }[], check: string) {
    await delay(300);
    for (const p of pairs) {
      const s = this.soldierList.find((x) => x.id === p.id);
      if (s) s.soldier_key = p.key;
    }
    this.keyCheck = check;
    return pairs.length;
  }

  async applyRoster(plan: RosterPlan): Promise<ApplyResult> {
    await delay(400);
    this.rosterAt = new Date().toISOString();
    for (const g of plan.unknownGafim) this.gafList.push({ id: `g${this.gafList.length}`, name: g });
    let n = this.soldierList.length;
    for (const a of plan.added) {
      const id = `s${n++}`;
      this.soldierList.push({ ...a, home_nightly: !!a.home_nightly, tash_level: a.tash_level ?? 0, id, is_active: true });
    }
    for (const u of plan.updated) {
      const s = this.soldierList.find((x) => x.id === u.id)!;
      for (const [k, v] of Object.entries(u.after)) if (v !== null) (s as unknown as Record<string, unknown>)[k] = v;
      s.is_active = true;
    }
    const gone = new Set(plan.removed.map((s) => s.id));
    for (const s of this.soldierList) if (gone.has(s.id)) s.is_active = false;
    return { added: plan.added.length, updated: plan.updated.length, deactivated: plan.removed.length, gafimCreated: plan.unknownGafim.length };
  }

  async soldierDetails(): Promise<SoldierDetail[]> {
    await delay();
    return this.soldierList
      .map((s) => ({
        ...s,
        gaf_id: this.gafList.find((g) => g.name === s.gaf_name)?.id ?? "",
        home_nightly: !!s.home_nightly,
        tash_level: s.tash_level || null,
        ...this.extraOf(s.id),
      }))
      .sort((a, b) => a.full_name.localeCompare(b.full_name, "he"));
  }

  async updateSoldiers(ids: string[], patch: SoldierPatch) {
    await delay();
    for (const id of ids) {
      const s = this.soldierList.find((x) => x.id === id)!;
      const e = this.extraOf(id);
      for (const [k, v] of Object.entries(patch)) {
        if (k in s) (s as unknown as Record<string, unknown>)[k] = v;
        else (e as unknown as Record<string, unknown>)[k] = v;
      }
    }
  }

  async loadRoles() {
    return LOAD_ROLES.map((r) => ({ ...r })).sort((a, b) => a.factor - b.factor);
  }

  async saveLoadRole(id: string | null, role: { name: string; factor: number }) {
    await delay();
    if (id) Object.assign(LOAD_ROLES.find((r) => r.id === id)!, { name: role.name.trim(), factor: role.factor });
    else LOAD_ROLES.push({ id: this.nextId("lr"), name: role.name.trim(), factor: role.factor });
  }

  async deleteLoadRole(id: string) {
    await delay();
    if (this.soldierList.some((s) => this.extraOf(s.id).load_roles?.some((r) => r.load_role_id === id)))
      throw new Error("יש עובדים עם ההקלה הזו, ולכן אי אפשר למחוק אותה. הסר אותה מהם קודם.");
    const i = LOAD_ROLES.findIndex((r) => r.id === id);
    if (i >= 0) LOAD_ROLES.splice(i, 1);
  }

  async setSoldierLoadRoles(soldierId: string, roles: Omit<SoldierLoadRole, "name" | "factor">[]) {
    await delay();
    this.extraOf(soldierId).load_roles = roles.map((r) => {
      const lr = LOAD_ROLES.find((x) => x.id === r.load_role_id)!;
      return { ...r, name: lr.name, factor: lr.factor };
    });
  }

  private corrections: ScoreCorrection[] = [];
  async scoreCorrections(soldierId?: string) {
    await delay();
    return this.corrections.filter((c) => !soldierId || c.soldier_id === soldierId);
  }

  async addScoreCorrection(soldierId: string, cycleId: string, points: number, reason: string) {
    await delay();
    if (!points) throw new Error("תיקון של 0 לא משנה כלום");
    if (!reason.trim()) throw new Error("כתוב סיבה לתיקון");
    const c = this.cycleList.find((x) => x.id === cycleId);
    this.corrections.unshift({
      id: this.nextId("sc"), soldier_id: soldierId, cycle_id: cycleId, cycle_name: c?.name ?? null, points: Math.round(points * 100) / 100,
      reason: reason.trim(), created_by_name: "אחראי שיבוצים לדוגמה", created_at: new Date().toISOString(),
    });
  }

  async deleteScoreCorrection(id: string) {
    await delay();
    this.corrections = this.corrections.filter((c) => c.id !== id);
  }

  private tour = { count: 0, dismissed: false };
  async tourAutoOpen() {
    if (this.tour.dismissed || this.tour.count >= 3) return false;
    this.tour.count++;
    return true;
  }

  async tourDismiss() {
    this.tour.dismissed = true;
  }

  // "תורנויות מסגרת": one duty; this month it is the demo commander's frame
  private rotas: (Omit<FrameRota, "months"> & { overrides: Record<string, string> })[] | null = null;
  private rotaList() {
    if (!this.rotas) {
      const s1 = this.soldierList.find((s) => s.id === "s1");
      const mine = this.gafList.find((x) => x.name === s1?.gaf_name)?.id;
      const ids = this.gafList.map((g) => g.id);
      const order = mine ? [mine, ...ids.filter((x) => x !== mine)] : ids;
      this.rotas = [{
        id: "fr1", name: "איסוף משיכת חלב ולוגיסטיקה", weekday: 0, at_time: "08:00", place: "רחבת המחסן",
        details: "להגיע עם רכב המסגרת. לתאם מראש עם הלוגיסטיקה.\nלהחזיר את המפתח עד 12:00.", is_active: true,
        gaf_order: order, start_month: monthStart(new Date().toISOString().slice(0, 10)), overrides: {},
      }];
    }
    return this.rotas;
  }
  private rotaOff = (day: string): string | null => {
    const c = this.calendar.find((x) => x.day === day);
    if (c && c.day_type.includes("holiday")) return c.note || DAY_TYPE_LABEL[c.day_type] || "חג";
    const dow = new Date(`${day}T00:00:00Z`).getUTCDay();
    return dow === 5 || dow === 6 ? "" : null;
  };
  private rotaMonth(r: Omit<FrameRota, "months"> & { overrides: Record<string, string> }, month: string): FrameRotaMonth {
    const g = rotaGaf(r.gaf_order, r.start_month, month, r.overrides);
    const name = this.gafList.find((x) => x.id === g)?.name ?? null;
    const cmd = name && name === this.soldierList.find((s) => s.id === "s1")?.gaf_name ? "מנהל לדוגמה" : null;
    return { month: monthStart(month), gaf_id: g, gaf_name: name, commander: cmd, overridden: !!r.overrides[monthStart(month)] };
  }

  async frameRotasAdmin() {
    await delay();
    const now = monthStart(new Date().toISOString().slice(0, 10));
    return {
      gafs: this.gafList.map((g) => ({ ...g })),
      rotas: this.rotaList().map(({ overrides: _o, ...r }) => ({
        ...r, gaf_order: [...r.gaf_order],
        months: Array.from({ length: 12 }, (_, k) => this.rotaMonth({ ...r, overrides: _o }, addMonths(now, k))),
      })),
    };
  }

  async saveFrameRota(r: FrameRotaInput) {
    await delay();
    if (!r.name.trim()) throw new Error("צריך שם");
    if ((r.details ?? "").length > 300) throw new Error("פרטים – עד 300 תווים");
    const list = this.rotaList();
    const row = { ...r, start_month: monthStart(r.start_month) };
    if (r.id) {
      const x = list.find((y) => y.id === r.id)!;
      Object.assign(x, row);
      return x.id;
    }
    const id = this.nextId("fr");
    list.push({ ...row, id, overrides: {} });
    return id;
  }

  async deleteFrameRota(id: string) {
    await delay();
    this.rotas = this.rotaList().filter((r) => r.id !== id);
  }

  async overrideFrameRota(rotaId: string, month: string, gafId: string | null) {
    await delay();
    const r = this.rotaList().find((x) => x.id === rotaId)!;
    if (gafId) r.overrides[monthStart(month)] = gafId;
    else delete r.overrides[monthStart(month)];
  }

  // "לוח האחראים"
  private naat: (NaatInput & { id: string })[] | null = null;
  private naatList() {
    if (!this.naat) {
      const pick = (i: number) => this.soldierList[i % this.soldierList.length]?.id ?? null;
      this.naat = [
        { id: "n1", title: "אחראי השיבוצים", soldier_id: pick(5) },
        { id: "n2", title: "אחראי בינוי", soldier_id: pick(9) },
        { id: "n3", title: "אחראי רכב", soldier_id: pick(14) },
        { id: "n4", title: "אחראי ציוד", soldier_id: pick(21) },
        { id: "n5", title: "אחראי רווחה", soldier_id: pick(27) },
        { id: "n6", title: "אחראי ביטחון", soldier_id: null },
      ];
    }
    return this.naat;
  }

  async naatBoard(): Promise<NaatBoard> {
    await delay();
    const me = this.user;
    const can = !!me && (me.roles.includes("coordinator") || me.roles.includes("deputy") || me.roles.includes("unit_commander"));
    const rows: NaatRow[] = this.naatList().map((r) => {
      const s = this.soldierList.find((x) => x.id === r.soldier_id && x.is_active);
      return { ...r, holder_name: s?.full_name ?? null, phone: s ? `97250${String(1000000 + this.soldierList.indexOf(s) * 7919).slice(-7)}` : null, vacant: !!r.soldier_id && !s };
    });
    return {
      rows: can ? rows : rows.filter((r) => r.holder_name),
      can_manage: can,
      candidates: can ? this.soldierList.filter((s) => s.is_active).map((s) => ({ id: s.id, name: s.full_name })) : undefined,
    };
  }

  async saveNaatBoard(rows: NaatInput[]) {
    await delay();
    this.naat = rows.map((r, i) => ({ ...r, id: r.id ?? this.nextId("n" + i) }));
  }

  async myFrameRotas(): Promise<MyFrameRota[]> {
    await delay();
    const now = monthStart(new Date().toISOString().slice(0, 10));
    const mine = await this.myCommandedGafs();
    return this.rotaList().filter((r) => r.is_active && r.gaf_order.length).map((r) => {
      const at = (m: string) => {
        const x = this.rotaMonth(r, m);
        return { ...x, mine: !!x.gaf_id && mine.includes(x.gaf_id), days: rotaDays(r.weekday, m, this.rotaOff) };
      };
      const current = at(now);
      const next = at(addMonths(now, 1));
      return { id: r.id, name: r.name, weekday: r.weekday, at_time: r.at_time, place: r.place,
        details: current.mine || next.mine ? r.details : null, current, next };
    });
  }

  async frameRotasStatus() {
    await delay();
    const now = monthStart(new Date().toISOString().slice(0, 10));
    return this.rotaList().filter((r) => r.is_active && r.gaf_order.length)
      .map((r) => ({ id: r.id, name: r.name, current: this.rotaMonth(r, now), next: this.rotaMonth(r, addMonths(now, 1)) }));
  }

  async myCommandedGafs() {
    if (!this.user?.roles.includes("gaf_commander") && this.viewAs?.soldierId !== "s1") return [];
    const s1 = this.soldierList.find((s) => s.id === "s1");
    const g = this.gafList.find((x) => x.name === s1?.gaf_name)?.id;
    return g ? [g] : [];
  }

  async updateSoldiersAdmin(ids: string[], patch: { phone?: string | null; range_valid_until?: string | null }) {
    await this.updateSoldiers(ids, patch);
  }

  async setSoldierLoadRolesAdmin(soldierId: string, roles: Omit<SoldierLoadRole, "name" | "factor">[]) {
    await this.setSoldierLoadRoles(soldierId, roles);
  }

  async taskTypes() {
    await delay();
    return this.tasks.map((t) => ({ ...t })).sort((a, b) => a.name.localeCompare(b.name, "he"));
  }

  async saveTaskType(id: string | null, t: TaskTypeInput) {
    await delay();
    if (id) Object.assign(this.tasks.find((x) => x.id === id)!, t);
    else this.tasks.push({ ...t, id: `t_${t.code}` });
  }

  async deleteTaskType(id: string) {
    await delay();
    const t = this.tasks.find((x) => x.id === id);
    if ([...this.slotsByCycle.values()].some((l) => l.some((s) => s.task_type_id === id)))
      throw new Error(`המשימה "${t?.name}" בשימוש (משבצות במחזור), ולכן אי אפשר למחוק אותה. אפשר להפוך אותה ללא פעילה.`);
    this.tasks = this.tasks.filter((x) => x.id !== id);
    this.aliasList = this.aliasList.filter((a) => a.task_type_id !== id);
  }

  async dutyCategories() {
    return CATEGORIES.map((c) => ({ ...c }));
  }

  async saveDutyCategory(name: string, id?: string) {
    await delay();
    if (CATEGORIES.some((c) => c.name === name && c.id !== id)) throw new Error("duplicate key value violates unique constraint \"duty_categories_name_key\"");
    if (id) CATEGORIES.find((c) => c.id === id)!.name = name;
    else CATEGORIES.push({ id: this.nextId("c"), name });
  }

  async populations() {
    return POPULATIONS;
  }

  async scoringSettings() {
    await delay();
    return { ...this.scoring, weekend_weekdays: [...this.scoring.weekend_weekdays] };
  }

  async saveScoringSettings(s: ScoringSettings) {
    await delay();
    this.scoring = { ...s };
  }

  async scoreMultipliers() {
    await delay();
    return this.multipliers.map((m) => ({ ...m }));
  }

  async saveScoreMultiplier(id: string | null, m: ScoreMultiplierInput) {
    await delay();
    if (id) Object.assign(this.multipliers.find((x) => x.id === id)!, m);
    else this.multipliers.push({ ...m, id: this.nextId("m") });
  }

  async deleteScoreMultiplier(id: string) {
    await delay();
    this.multipliers = this.multipliers.filter((m) => m.id !== id);
  }

  async dayTypes() {
    await delay();
    return this.dayTypeList.map((t) => ({ ...t }));
  }

  async deleteDayType(code: string) {
    await delay();
    if (this.calendar.some((d) => d.day_type === code)) throw new Error("יש ימים בלוח החגים מסוג זה. שנה או מחק אותם קודם.");
    this.dayTypeList = this.dayTypeList.filter((t) => t.code !== code);
    this.multipliers.forEach((m) => (m.day_types = m.day_types.filter((c) => c !== code)));
  }

  async addDayType(name: string) {
    await delay();
    const code = `custom_${this.nextId("t")}`;
    this.dayTypeList.push({ code, name: name.trim() });
    return code;
  }

  async calendarDays(fromIso: string, toIso: string) {
    await delay();
    return this.calendar.filter((d) => d.day >= fromIso && d.day <= toIso).map((d) => ({ ...d }));
  }

  async saveCalendarDays(days: CalendarDay[]) {
    await delay();
    for (const d of days) {
      this.calendar = this.calendar.filter((x) => x.day !== d.day);
      this.calendar.push({ ...d });
    }
    this.calendar.sort((a, b) => a.day.localeCompare(b.day));
  }

  async deleteCalendarDay(day: string) {
    await delay();
    this.calendar = this.calendar.filter((x) => x.day !== day);
  }

  private nextId(p: string) {
    return `${p}${++this.seq}`;
  }

  /** A few pending constraints for the demo, once soldiers exist. */
  private seedConstraints() {
    if (this.exemptionList.length || this.soldierList.length < 6) return;
    const s = this.soldierList;
    const ex = (i: number, type: string, from: string, to: string, status: Exemption["status"], proof: boolean): Exemption => ({
      id: this.nextId("x"), soldier_id: s[i].id, exemption_type_id: type, kind: "full", start_date: from, end_date: to,
      excluded_task_type_ids: null, restricted_hours: null, is_urgent: false, status, source: "coordinator",
      proof_checked_at: proof ? "2026-11-01T09:00:00Z" : null, decided_at: status === "pending" ? null : "2026-11-02T09:00:00Z",
      decision_reason: null, received_via: "in_person", received_at: "2026-11-01T09:00:00Z",
    });
    this.exemptionList.push(ex(0, "e_med", "2026-12-01", "2027-02-28", "pending", false), ex(1, "e_kaps", "2026-12-01", "2027-05-31", "pending", true), ex(2, "e_bereaved", "2026-12-01", "2027-05-31", "approved", true), {
      ...ex(5, "e_med", "2026-12-01", "2027-03-31", "approved", true),
      kind: "partial",
      excluded_task_type_ids: this.tasks.slice(0, 4).map((t) => t.id),
      restricted_hours: "22:00–06:00",
      internal_note: "לפי מכתב מהמרפאה – לבדוק שוב בפברואר, ואז לעדכן את רשימת המשימות",
    });
    this.absenceList.push({ id: this.nextId("ab"), soldier_id: s[3].id, absence_type_id: "a1", ...absenceSpan({ from: "2027-01-10", to: "2027-02-20" }), status: "active", cancel_reason: null, received_via: "excel" });
    this.blockList.push({ id: this.nextId("b"), soldier_id: s[4].id, cycle_id: "c2", day: "2026-12-24", status: "active", reason: "חתונה של חבר", received_via: "excel" });
    // the demo employee's own (3.7.9): a block after the closing date – he can still cancel it
    this.blockList.push({ id: this.nextId("b"), soldier_id: s[1].id, cycle_id: "c2", day: "2027-01-14", status: "active", reason: "יום הולדת לבן", received_via: "system" });
  }

  async cycles() {
    await delay();
    return this.cycleList.map((c) => ({ ...c })).sort((a, b) => b.start_date.localeCompare(a.start_date));
  }

  async archiveCycle(id: string, archived: boolean) {
    await delay();
    const c = this.cycleList.find((x) => x.id === id)!;
    if (archived && !canArchive(c, dayKey(new Date()))) throw new Error("אפשר להעביר לארכיון רק מחזור שפורסם והסתיים");
    c.archived_at = archived ? new Date().toISOString() : null;
  }

  async saveCycle(id: string | null, c: CycleInput) {
    await delay();
    if (id) Object.assign(this.cycleList.find((x) => x.id === id)!, c);
    else this.cycleList.push({ ...c, id: this.nextId("c"), status: "draft", published_at: null });
  }

  private stageFacts(c: Cycle): StageFacts {
    const pending = this.exemptionList.filter((e) => e.status === "pending" && e.start_date <= c.end_date && e.end_date >= c.start_date).length;
    const job = this.jobs.filter((j) => j.cycle_id === c.id).at(-1)?.status ?? null;
    return { rosterAt: this.rosterAt, pending, slots: (this.slotsByCycle.get(c.id) ?? []).length, job: job as StageFacts["job"] };
  }

  async cycleStages(cycleId: string) {
    await delay();
    const c = this.cycleList.find((x) => x.id === cycleId)!;
    return stageStates(c, this.stageFacts(c), new Date());
  }

  async refreshCycleStages() {
    let n = 0;
    for (const c of this.cycleList) {
      const to = autoStatus(c, this.stageFacts(c), new Date(), dayKey(new Date()));
      if (to !== c.status) {
        c.status = to;
        n++;
      }
    }
    return n;
  }

  async exemptionTypes() {
    return EXEMPTION_TYPES;
  }

  async absenceTypes() {
    return ABSENCE_TYPES;
  }

  async blockQuota() {
    return 1;
  }

  async exemptions(fromIso: string, toIso: string) {
    await delay();
    this.seedConstraints();
    return this.exemptionList.filter((e) => e.start_date <= toIso && e.end_date >= fromIso).map((e) => ({ ...e }));
  }

  async addExemption(e: ExemptionInput) {
    await delay();
    this.exemptionList.push({
      ...e, id: this.nextId("x"), status: "pending", source: "coordinator", proof_checked_at: null, decided_at: null,
      decision_reason: null, received_at: new Date().toISOString(),
    });
  }

  async markProofChecked(id: string) {
    await delay();
    this.exemptionList.find((x) => x.id === id)!.proof_checked_at = new Date().toISOString();
  }

  async decideExemption(id: string, d: ExemptionDecision) {
    await delay();
    const e = this.exemptionList.find((x) => x.id === id)!;
    if (d.action === "approve" && !e.proof_checked_at) throw new Error("לא ניתן לאשר לפני סימון \"אסמכתא נבדקה\"");
    e.status = d.action === "approve" ? "approved" : d.action === "reject" ? "rejected" : "cancelled";
    e.decision_reason = d.action === "approve" ? null : d.reason;
    e.decided_at = new Date().toISOString();
  }

  async setExemptionDuties(id: string, taskTypeIds: string[]) {
    await delay();
    if (!taskTypeIds.length) throw new Error("בפטור חלקי צריך לבחור לפחות משימה אחת שהעובד לא יכול לבצע");
    Object.assign(this.exemptionList.find((x) => x.id === id)!, { excluded_task_type_ids: taskTypeIds, kind: "partial" });
  }

  async updateExemption(u: ExemptionUpdate) {
    await delay();
    const e = this.exemptionList.find((x) => x.id === u.id)!;
    if (u.end_date < u.start_date) throw new Error("תאריך הסיום לפני תאריך ההתחלה");
    if (e.status === "approved" && u.exemption_type_id !== e.exemption_type_id && !u.proof_rechecked)
      throw new Error("סוג הפטור השתנה – צריך לבדוק את האסמכתא לסוג החדש");
    Object.assign(e, {
      exemption_type_id: u.exemption_type_id, start_date: u.start_date, end_date: u.end_date, kind: u.kind,
      excluded_task_type_ids: u.kind === "partial" && u.excluded_task_type_ids?.length ? u.excluded_task_type_ids : null,
      restricted_hours: u.kind === "partial" ? u.restricted_hours : null,
      internal_note: u.internal_note?.trim() || null,
      ...(u.proof_rechecked ? { proof_checked_at: new Date().toISOString() } : {}),
    });
  }

  async setExemptionNote(id: string, note: string) {
    await delay();
    this.exemptionList.find((x) => x.id === id)!.internal_note = note.trim() || null;
  }

  async eligibleTaskTypes(_soldierId: string) {
    return (await this.taskTypes()).filter((t) => t.is_active).map((t) => t.id);
  }

  async deleteExemption(id: string) {
    await delay();
    this.exemptionList = this.exemptionList.filter((x) => x.id !== id);
  }

  async deleteAbsence(id: string) {
    await delay();
    this.absenceList = this.absenceList.filter((x) => x.id !== id);
  }

  async deleteDateBlock(id: string) {
    await delay();
    this.blockList = this.blockList.filter((x) => x.id !== id);
  }

  async absences(fromIso: string, toIso: string) {
    await delay();
    this.seedConstraints();
    const lo = localMidnight(fromIso), hi = localMidnight(addDaysIso(toIso, 1));
    return this.absenceList.filter((a) => Date.parse(a.starts_at) < Date.parse(hi) && Date.parse(a.ends_at) > Date.parse(lo)).map((a) => ({ ...a }));
  }

  async addAbsences(rows: AbsenceInput[]) {
    await delay();
    for (const a of rows) {
      const long = maxDaysError(a.from, a.to, ABSENCE_TYPES.find((t) => t.id === a.absence_type_id));
      if (long) throw new Error(long);
      this.absenceList.push({ id: this.nextId("ab"), soldier_id: a.soldier_id, absence_type_id: a.absence_type_id, ...absenceSpan(a), status: "active", cancel_reason: null,
        reason: ABSENCE_TYPES.find((t) => t.id === a.absence_type_id)?.requires_reason ? needReason(a.reason, 'בהיעדרות מסוג "אחר" צריך לכתוב נימוק') : a.reason?.trim() || null,
        received_via: a.received_via });
    }
  }

  async decideAbsence(id: string, approve: boolean, reason?: string) {
    await delay();
    if (!approve && !reason?.trim()) throw new Error("כתוב למה ההיעדרות נדחתה");
    Object.assign(this.absenceList.find((x) => x.id === id)!, approve ? { status: "active" } : { status: "rejected", decision_reason: reason!.trim() });
  }

  async cancelAbsence(id: string, reason: string) {
    await delay();
    Object.assign(this.absenceList.find((x) => x.id === id)!, { status: "cancelled", cancel_reason: reason });
  }

  async dateBlocks(fromIso: string, toIso: string) {
    await delay();
    this.seedConstraints();
    return this.blockList.filter((b) => b.day >= fromIso && b.day <= toIso).map((b) => ({ ...b }));
  }

  async addDateBlocks(rows: DateBlockInput[], cycleId: string | null) {
    await delay();
    for (const b of rows) {
      if (this.blockList.some((x) => x.status === "active" && x.soldier_id === b.soldier_id && x.day.slice(0, 7) === b.day.slice(0, 7)))
        throw new Error("לעובד כבר יש חסימה בחודש הזה");
      this.blockList.push({ ...b, reason: needReason(b.reason, "בחסימת תאריך צריך לכתוב נימוק"), id: this.nextId("b"), cycle_id: cycleId, status: "active" });
    }
  }

  async cancelDateBlock(id: string) {
    await delay();
    this.blockList.find((x) => x.id === id)!.status = "cancelled";
  }

  // ----- potential (rough demo rules by rank; the real one is computed in the database) -----

  private demoCells(cycleId: string): PotentialCell[] {
    const c = this.cycleList.find((x) => x.id === cycleId)!;
    const total = Math.round((Date.parse(c.end_date) - Date.parse(c.start_date)) / 86_400_000) + 1;
    const rankIdx = (n: string) => RANKS.indexOf(n);
    const out: PotentialCell[] = [];
    this.soldierList.filter((s) => s.is_active).forEach((s, i) => {
      const r = rankIdx(s.rank_name);
      const absent = i % 9 === 3 ? 0.67 : i % 13 === 5 ? 0.5 : 1;
      const rules: Record<string, boolean> = {
        c0: r >= 4 && r <= 9 && s.service_type === "career", // הגנ"ש
        c1: r >= 7 && r <= 9, // קצין תורן
        c2: r >= 4 && r <= 9, // מפקד שער
        c3: r === 10, // ממלכ"ת
        c4: r <= 3 && s.service_type === "mandatory", // שמירות חובה
        c5: r >= 7 && r <= 10, // משימות חיליות
        c6: r <= 3 && s.service_type === "mandatory", // רס"ר
        c7: r === 10, // מפקד תורן
      };
      for (const cat of CATEGORIES) {
        const ok = rules[cat.id];
        const o = this.overrides.get(`${cycleId}|${s.id}|${cat.id}`);
        out.push({
          soldier_id: s.id, category_id: cat.id, value: ok ? absent : 0, best_task_type_id: "t",
          reasons: ok ? [] : [r > 10 ? "rank" : "population"], available_days: Math.round(total * absent), cycle_days: total,
          override_value: o?.value ?? null, override_reason: o?.reason ?? null,
        });
      }
    });
    return out;
  }

  async computePotential(cycleId: string) {
    await delay(500);
    this.cycleList.find((x) => x.id === cycleId)!.potential_computed_at = new Date().toISOString();
    return this.soldierList.filter((s) => s.is_active).length;
  }

  async potentialCellWhy(cycleId: string, soldierId: string, taskTypeId: string): Promise<PotentialWhy[]> {
    await delay(200);
    const c = this.cycleList.find((x) => x.id === cycleId);
    const cell = this.demoCells(cycleId).find((x) => x.soldier_id === soldierId && x.best_task_type_id === taskTypeId);
    if (!c || !cell) return [];
    const missing = cell.cycle_days - cell.available_days;
    if (missing <= 0) return [];
    const day = (n: number) => new Date(Date.parse(c.start_date) + n * 86_400_000).toISOString().slice(0, 10);
    // fictitious: a vacation at the start, the rest as a release before the end
    const vac = Math.min(missing, 6);
    const rows: PotentialWhy[] = [{ cause: "absence", detail: "חופשה", from_day: day(0), to_day: day(vac - 1), days: vac }];
    if (missing > vac)
      rows.push({ cause: "released", detail: `סיום העסקה ${day(cell.cycle_days - (missing - vac) - 1).split("-").reverse().join(".")}`, from_day: day(cell.cycle_days - (missing - vac)), to_day: c.end_date, days: missing - vac });
    return rows;
  }

  async applyJobAlternative(_jobId: string): Promise<void> {
    await delay(200);
  }

  // the demo keeps its draft valid
  async anomalyFloor(_cycleId: string): Promise<AnomalyFloor | null> {
    return null;
  }

  async draftHolidayRepeats(_cycleId: string): Promise<HolidayRepeat[]> {
    await delay(200);
    return [];
  }

  async draftInvalid(_cycleId: string, _slotIds?: string[]): Promise<InvalidAssignment[]> {
    await delay(200);
    return [];
  }

  // one fictitious example, to show what it looks like
  async inversionCache(_cycleId: string) {
    return { stamp: "demo", fresh: false, rows: null, computed_at: null };
  }

  async saveInversionCache(_cycleId: string, _stamp: string, _rows: Inversion[]) {}

  async orderInversions(cycleId: string, slotIds?: string[]): Promise<Inversion[]> {
    await delay(300);
    const slots = (this.slotsByCycle.get(cycleId) ?? []).filter((k) => !slotIds || slotIds.includes(k.id));
    const a = this.draft.find((x) => x.role === "performer" && slots.some((k) => k.id === x.slot_id && Date.parse(k.ends_at) > Date.now()));
    const k = a && slots.find((x) => x.id === a.slot_id);
    const other = a && this.soldierList.find((x) => x.id !== a.soldier_id && x.is_active);
    if (!a || !k || !other) return [];
    return [{ slot_id: k.id, assignment_id: a.id, task_name: this.tasks.find((t) => t.id === k.task_type_id)?.name ?? "משימה", starts_at: k.starts_at, ends_at: k.ends_at,
              assigned_id: a.soldier_id, assigned_total: 24, skipped_id: other.id, skipped_total: 9, points: a.normalized_points || 9 }];
  }

  async potentialMatrix(cycleId: string) {
    await delay(300);
    return this.demoCells(cycleId);
  }

  async potentialDaily(cycleId: string): Promise<DailyAvailability[]> {
    await delay(200);
    const c = this.cycleList.find((x) => x.id === cycleId)!;
    const cells = this.demoCells(cycleId);
    const out: DailyAvailability[] = [];
    for (let d = c.start_date, k = 0; d <= c.end_date; d = addDaysIso(d, 1), k++)
      for (const cat of CATEGORIES) {
        const base = cells.filter((x) => x.category_id === cat.id && x.value > 0).length;
        out.push({ day: d, category_id: cat.id, available: Math.max(0, base - ((k * 7 + cat.id.length) % 5) - (k > 20 && k < 34 ? 3 : 0)) });
      }
    return out;
  }

  async annualSummary(): Promise<AnnualLast[]> {
    // two of the demo's people: one done, one only in a draft (3.1)
    const [a, b] = await this.soldierDetails();
    return [
      { soldier_id: a.id, last_day: "2026-05-14", last_task: "אמ\"ת", draft: false, in_year: 1 },
      { soldier_id: b.id, last_day: "2027-04-20", last_task: "הגנ\"ש", draft: true, in_year: 1 },
    ];
  }

  async draftAnnualRepeats(_cycleId: string): Promise<AnnualRepeat[]> {
    return [];
  }

  async recentHolidayDuties(sinceIso: string) {
    void sinceIso;
    // a few soldiers did a holiday duty in the demo's past year
    return this.soldierList
      .filter((_, i) => i % 4 === 0)
      .map((s, i) => ({ soldier_id: s.id, day: i % 2 ? "2026-04-02" : "2026-09-21", task_name: i % 2 ? "קצין תורן" : "מפקד שער" }));
  }

  async snapshotSoldiers(cycleId: string): Promise<SnapshotSoldier[]> {
    void cycleId;
    return this.soldierList.filter((s) => s.is_active).map((s) => ({
      soldier_id: s.id, rank_name: s.rank_name, service_type: s.service_type, is_parent: s.parent_status, qualifies_day_only: s.parent_status,
      balance_population: s.service_type, baseline_score: 0, fairness_group: s.service_type, fairness_label: null, credit: 0, credit_days: 0,
      ...this.demoTarget(cycleId, s.id),
    }));
  }

  /** A target by duty as the engine's (3.8.0), from the demo draft: near what he got, after a run. */
  private demoTarget(cycleId: string, soldierId: string): { duty_target?: number; duty_target_parts?: Record<string, number> } {
    if (!this.jobs.some((j) => j.cycle_id === cycleId && j.status === "done")) return {};
    const slots = new Map((this.slotsByCycle.get(cycleId) ?? []).map((k) => [k.id, k]));
    const parts: Record<string, number> = {};
    for (const a of this.draft)
      if (a.cycle_id === cycleId && a.soldier_id === soldierId && a.role === "performer") {
        const t = slots.get(a.slot_id)?.task_type_id;
        if (t) parts[t] = (parts[t] ?? 0) + 1;
      }
    let h = 0;
    for (const c of soldierId) h = (h * 31 + c.charCodeAt(0)) % 997;
    for (const t of Object.keys(parts)) parts[t] = Math.max(0.2, Math.round((parts[t] + ((h % 9) - 4) / 10) * 10) / 10);
    const total = Object.values(parts).reduce((x, y) => x + y, 0);
    return { duty_target: Math.round(total * 10) / 10, duty_target_parts: parts };
  }

  async setPotentialOverride(cycleId: string, soldierId: string, categoryId: string, value: number, reason: string) {
    await delay();
    this.overrides.set(`${cycleId}|${soldierId}|${categoryId}`, { value, reason });
  }

  async clearPotentialOverride(cycleId: string, soldierId: string, categoryId: string) {
    await delay();
    this.overrides.delete(`${cycleId}|${soldierId}|${categoryId}`);
  }

  // ----- base schedule -----

  async rankRefs(): Promise<RankRef[]> {
    return this.rankList.map((r, i) => ({ ...r, sort_order: r.name === "אקדמאי 1" ? i : i + 1 }));
  }

  async taskTypeAliases() {
    return this.aliasList.map((a) => ({ ...a }));
  }

  async saveTaskTypeAliases(aliases: Alias[]) {
    await delay();
    for (const a of aliases) {
      this.aliasList = this.aliasList.filter((x) => x.alias !== a.alias);
      this.aliasList.push({ ...a });
    }
  }

  async deleteTaskTypeAlias(alias: string) {
    this.aliasList = this.aliasList.filter((a) => a.alias !== alias);
  }

  async cycleSlots(cycleId: string) {
    await delay();
    const live = (id: string) => this.draft.filter((a) => a.slot_id === id && a.status !== "draft").length;
    return (this.slotsByCycle.get(cycleId) ?? []).map((s) => ({ ...s, assigned: live(s.id) }));
  }

  async importSlots(cycleId: string, slots: SlotDraft[], replace: boolean) {
    await delay(400);
    const cur = this.slotsByCycle.get(cycleId) ?? [];
    const kept = replace ? cur.filter((s) => s.assigned > 0) : cur;
    const added: SlotRow[] = slots.map((d) => ({
      id: this.nextId("sl"), task_type_id: d.task_type_id, starts_at: d.starts_at, ends_at: d.ends_at,
      performers_needed: d.performers_needed, reserves_needed: d.reserves_needed, allowed_rank_ids: d.allowed_rank_ids,
      gender: d.gender, instructions: d.instructions, notes: d.notes, source_line: d.line, prefer_home_nightly: d.prefer_home_nightly, daily_hours: d.daily_hours, briefing_at: d.briefing_at, assigned: 0,
    }));
    this.slotsByCycle.set(cycleId, [...kept, ...added].sort((a, b) => a.starts_at.localeCompare(b.starts_at)));
    return { inserted: added.length, deleted: cur.length - kept.length };
  }

  async deleteSlots(ids: string[]) {
    await delay();
    for (const [k, v] of this.slotsByCycle) this.slotsByCycle.set(k, v.filter((s) => !ids.includes(s.id)));
  }

  // ----- scheduling runs (simulated: waits 4 s, runs 12 s) -----

  private tick(j: ScheduleJob & { cycle_id: string }) {
    if (j.status === "failed" || j.status === "done") return;
    const age = (Date.now() - Date.parse(j.created_at)) / 1000;
    if (age < 4) return;
    if (j.status === "queued") Object.assign(j, { status: "running", started_at: new Date().toISOString(), params: { ...j.params, run_url: "https://github.com/" } });
    j.progress = Math.min(95, Math.round(5 + ((age - 4) / 12) * 90));
    const slots = this.slotsByCycle.get(j.cycle_id) ?? [];
    // like the worker: duties staffed so far, month by month
    const months = Math.max(1, new Set(slots.map((k) => k.starts_at.slice(0, 7))).size);
    const month = Math.min(months, Math.floor(((age - 4) / 12) * months));
    j.params = { ...j.params, slots: slots.length, months, month, staffed: Math.round((slots.length * month) / months), phase: age > 6 ? "improving" : "searching" };
    if (age < 16) return;
    Object.assign(j, {
      status: "done",
      progress: 100,
      finished_at: new Date().toISOString(),
      result_status: "FEASIBLE",
      wall_time: 12.4,
      unfilled: slots.slice(0, 1).map((s) => ({ slot_id: s.id, role: "reserve", missing: 1, eligible_count: 1, reasons: { rank: 31, population: 18, busy: 4, absence: 2 } })),
      warnings: [],
      pools: [
        { population: "mandatory", soldiers: 40, mean_before: 6.2, mean_after: 9.8, min_after: 8.5, max_after: 11, stdev_after: 0.6, max_weekends: 3, max_reserves: 4 },
        { population: "career", soldiers: 20, mean_before: 5.1, mean_after: 7.9, min_after: 6.8, max_after: 9.1, stdev_after: 0.7, max_weekends: 2, max_reserves: 3 },
      ],
    });
    const c = this.cycleList.find((x) => x.id === j.cycle_id);
    if (c && c.status === "scheduling") c.status = "review";
    this.fillDraft(j.cycle_id, j.kind === "stability");
  }

  /** Rough demo draft: each slot gets the least-loaded soldiers of a fitting service. */
  private fillDraft(cycleId: string, onlyNew = false) {
    this.draft = this.draft.filter((a) => a.cycle_id !== cycleId || a.source === "manual" || a.status !== "draft");
    const load = new Map<string, number>();
    const tasks = new Map(this.tasks.map((t) => [t.id, t]));
    const live = new Set(this.draft.filter((a) => a.cycle_id === cycleId).map((a) => a.slot_id));
    const slots = onlyNew
      ? (this.slotsByCycle.get(cycleId) ?? []).filter((k) => !live.has(k.id))
      : (this.slotsByCycle.get(cycleId) ?? []).slice(1); // leave the first one unfilled
    for (const k of slots) {
      const t = tasks.get(k.task_type_id);
      const pool = this.soldierList.filter((s) => s.is_active && (!t || t.service_restriction === "any" || t.service_restriction === s.service_type));
      // the weight is the points of the whole duty, however many days it lasts
      const pts = Math.round((t?.weight ?? 1) * (k.is_surprise ? this.scoring.surprise_multiplier : 1) * 100) / 100;
      const pick = [...pool].sort((a, b) => (load.get(a.id) ?? 0) - (load.get(b.id) ?? 0) || a.id.localeCompare(b.id)).slice(0, 2);
      pick.forEach((s, i) => {
        const role: DraftRole = i === 0 ? "performer" : "reserve";
        if (role === "performer") load.set(s.id, (load.get(s.id) ?? 0) + pts);
        this.draft.push({
          id: this.nextId("as"), cycle_id: cycleId, slot_id: k.id, soldier_id: s.id, role, status: "draft", source: "solver",
          points: role === "performer" ? pts : 0, normalized_points: role === "performer" ? pts : 0, weekend_units: 0,
          explanation: role === "performer" ? `שובץ כי הניקוד שלו ${(load.get(s.id)! - pts).toFixed(1)} לעומת ממוצע האוכלוסייה 3.0` : "עתודה",
          manual_reason: null,
        });
      });
    }
  }

  async scheduleJobs(cycleId: string) {
    await delay();
    const mine = this.jobs.filter((j) => j.cycle_id === cycleId);
    mine.forEach((j) => this.tick(j));
    return mine.map(({ cycle_id: _c, ...j }) => ({ ...j })).sort((a, b) => b.created_at.localeCompare(a.created_at));
  }

  async requestSchedule(cycleId: string, kind: "full" | "stability" | "update" = "full") {
    await delay(300);
    if (this.jobs.some((j) => j.cycle_id === cycleId && (j.status === "queued" || j.status === "running")))
      throw new Error("a scheduling run is already in progress for this cycle");
    const id = this.nextId("job");
    this.jobs.push({
      id, cycle_id: cycleId, status: "queued", kind, progress: 0, created_at: new Date().toISOString(), started_at: null,
      finished_at: null, error: null, params: { dispatch: "sent" }, result_status: null, wall_time: null, unfilled: null, warnings: null, pools: null,
    });
    const c = this.cycleList.find((x) => x.id === cycleId);
    if (c && ["slots", "potential", "review", "scheduling"].includes(c.status)) c.status = "scheduling";
    return id;
  }

  async setSlotNote(slotId: string, note: string | null) {
    await delay();
    const v = note?.trim() || null;
    if (v && v.length > 300) throw new Error("הערה – עד 300 תווים");
    for (const list of this.slotsByCycle.values()) for (const k of list) if (k.id === slotId) k.instructions = v;
    const row = this.boardRows.find((r) => r.slot_id === slotId);
    if (row) row.instructions = v;
  }

  async updateSpecialSlot(slotId: string, name: string, points: number) {
    await delay();
    for (const rows of this.slotsByCycle.values()) {
      const k = rows.find((x) => x.id === slotId);
      if (k) Object.assign(k, { special_name: name, fixed_points: points });
    }
  }

  async addSlot(cycleId: string, k: NewSlot) {
    await delay();
    const row: SlotRow = {
      id: this.nextId("sl"), ...k, allowed_rank_ids: null, gender: null, instructions: null, notes: null, source_line: null,
      prefer_home_nightly: false, daily_hours: null, briefing_at: null, assigned: 0,
    };
    this.slotsByCycle.set(cycleId, [...(this.slotsByCycle.get(cycleId) ?? []), row].sort((a, b) => a.starts_at.localeCompare(b.starts_at)));
  }

  private peopleOf(row: BoardRow): SlotPerson[] {
    let list = this.boardPeople.get(row.slot_id);
    if (!list) {
      list = [
        ...row.performers.map((name, i) => ({ id: `bp|${row.slot_id}|p${i}`, name, role: "performer" as const, status: "assigned", replaced_id: null })),
        ...row.reserves.map((name, i) => ({ id: `bp|${row.slot_id}|r${i}`, name, role: "reserve" as const, status: "reserve_idle", replaced_id: null })),
      ];
      this.boardPeople.set(row.slot_id, list);
    }
    return list;
  }

  private syncBoard(row: BoardRow) {
    const list = this.peopleOf(row);
    const performs = (p: SlotPerson) => (p.role === "performer" && p.status !== "dropped") || p.status === "reserve_activated";
    row.performers = list.filter(performs).map((p) => p.name);
    row.reserves = list.filter((p) => p.role === "reserve" && p.status === "reserve_idle").map((p) => p.name);
    row.activated = list.filter((p) => p.status === "reserve_activated").map((p) => p.name);
    row.replaced = list.filter((p) => list.some((x) => x.replaced_id === p.id)).map((p) => p.name);
    row.changed_after_publish = true;
    row.updated_at = new Date().toISOString();
    row.performer_gafim = undefined;
    row.reserve_gafim = undefined;
  }

  async slotPeople(slotId: string): Promise<SlotPeople | null> {
    await delay();
    const row = this.boardRows.find((r) => r.slot_id === slotId);
    if (row) {
      return {
        slot: { id: row.slot_id, cycle_id: "c1", starts_at: row.starts_at, ends_at: row.ends_at, task_name: row.task_name, published: true, note: row.instructions ?? null },
        people: this.peopleOf(row).map((p) => ({ ...p })),
      };
    }
    const k = [...this.slotsByCycle.entries()].flatMap(([cycle_id, l]) => l.map((s) => ({ ...s, cycle_id }))).find((s) => s.id === slotId);
    if (!k) return null;
    const names = new Map(this.soldierList.map((s) => [s.id, s.full_name]));
    return {
      slot: { id: k.id, cycle_id: k.cycle_id, starts_at: k.starts_at, ends_at: k.ends_at, task_name: this.tasks.find((t) => t.id === k.task_type_id)?.name ?? "", published: this.cycleList.find((c) => c.id === k.cycle_id)?.status === "published", note: k.instructions },
      people: this.draft
        .filter((a) => a.slot_id === slotId && a.status !== "draft")
        .map((a) => ({ id: a.id, name: names.get(a.soldier_id) ?? "?", role: a.role, status: a.status, replaced_id: (a as { replaced_id?: string }).replaced_id ?? null })),
    };
  }

  async deleteSlot(slotId: string) {
    await delay(200);
    this.draft = this.draft.filter((a) => a.slot_id !== slotId);
    for (const [c, l] of this.slotsByCycle) this.slotsByCycle.set(c, l.filter((s) => s.id !== slotId));
  }

  async deletePendingSlot(slotId: string) {
    await delay(200);
    if (this.draft.some((a) => a.slot_id === slotId && a.status !== "draft")) throw new Error("במשימה יש שיבוץ מפורסם – אי אפשר למחוק אותה");
    this.draft = this.draft.filter((a) => a.slot_id !== slotId);
    for (const [c, l] of this.slotsByCycle) this.slotsByCycle.set(c, l.filter((s) => s.id !== slotId));
  }

  async snapshotRanks() {
    return [];
  }

  async unassignPublished(assignmentId: string, reason: string) {
    await delay(300);
    if (!reason.trim()) throw new Error("חובה לכתוב סיבה");
    if (assignmentId.startsWith("bp|")) {
      const row = this.boardRows.find((r) => r.slot_id === assignmentId.split("|")[1])!;
      if (Date.parse(row.starts_at) <= Date.now()) throw new Error("המשימה כבר התחילה – במקום הסרה מפעילים עתודה");
      const p = this.peopleOf(row).find((x) => x.id === assignmentId)!;
      Object.assign(p, { status: "dropped" });
      return this.syncBoard(row);
    }
    const a = this.draft.find((x) => x.id === assignmentId);
    if (a) Object.assign(a, { status: "dropped" });
  }

  async undoReserveActivation(reserveId: string) {
    await delay(300);
    if (reserveId.startsWith("bp|")) {
      const row = this.boardRows.find((r) => r.slot_id === reserveId.split("|")[1])!;
      if (Date.parse(row.starts_at) <= Date.now()) throw new Error("המשימה כבר התחילה – אי אפשר לבטל את ההפעלה");
      const list = this.peopleOf(row);
      const r = list.find((p) => p.id === reserveId)!;
      const p = list.find((x) => x.id === r.replaced_id)!;
      Object.assign(p, { status: "assigned" });
      Object.assign(r, { status: "reserve_idle", replaced_id: null });
      return this.syncBoard(row);
    }
    const r = this.draft.find((a) => a.id === reserveId) as (DraftAssignment & { replaced_id?: string }) | undefined;
    if (!r || r.status !== "reserve_activated") throw new Error("זו לא עתודה שהופעלה");
    const p = this.draft.find((a) => a.id === r.replaced_id);
    if (p) p.status = "assigned";
    r.status = "reserve_idle";
    r.replaced_id = undefined;
  }

  async activateReserve(reserveId: string, fromUnit: number, performerId: string | null) {
    await delay(300);
    if (reserveId.startsWith("bp|")) {
      const row = this.boardRows.find((x) => x.slot_id === reserveId.split("|")[1])!;
      const list = this.peopleOf(row);
      const r = list.find((x) => x.id === reserveId);
      if (!r || r.status !== "reserve_idle") throw new Error("זו לא עתודה פעילה בלוח המפורסם");
      const p = list.find((x) => x.role === "performer" && x.status === "assigned" && (!performerId || x.id === performerId));
      if (!p) throw new Error("לא נמצא מבצע להחלפה – בחר את המבצע");
      p.status = fromUnit === 0 ? "dropped" : "done";
      Object.assign(r, { status: "reserve_activated", replaced_id: p.id });
      return this.syncBoard(row);
    }
    const r = this.draft.find((a) => a.id === reserveId);
    if (!r || r.role !== "reserve" || r.status !== "reserve_idle") throw new Error("זו לא עתודה פעילה בלוח המפורסם");
    const p = this.draft.find((a) => a.slot_id === r.slot_id && a.role === "performer" && a.status === "assigned" && (!performerId || a.id === performerId));
    if (!p) throw new Error("לא נמצא מבצע להחלפה – בחר את המבצע");
    const k = [...this.slotsByCycle.values()].flat().find((s) => s.id === r.slot_id)!;
    const units = Math.max(1, Math.ceil((Date.parse(k.ends_at) - Date.parse(k.starts_at)) / 86_400_000));
    const per = p.points / units;
    r.status = "reserve_activated";
    (r as DraftAssignment & { replaced_id?: string }).replaced_id = p.id;
    r.points = r.normalized_points = Math.round(per * (units - fromUnit) * 100) / 100;
    if (fromUnit === 0) Object.assign(p, { status: "dropped", points: 0, normalized_points: 0 });
    else Object.assign(p, { status: "done", points: Math.round(per * fromUnit * 100) / 100, normalized_points: Math.round(per * fromUnit * 100) / 100 });
  }

  async publishAdditions(cycleId: string) {
    await delay(300);
    const mine = this.draft.filter((a) => a.cycle_id === cycleId && a.status === "draft");
    mine.forEach((a) => (a.status = a.role === "performer" ? "assigned" : "reserve_idle"));
    return mine.length;
  }

  async redispatchSchedule() {
    return "sent";
  }

  async cancelScheduleJob(jobId: string) {
    const j = this.jobs.find((x) => x.id === jobId);
    if (j && (j.status === "queued" || j.status === "running")) Object.assign(j, { status: "failed", error: "בוטל על ידי אחראי השיבוצים", finished_at: new Date().toISOString() });
  }

  async dispatchConfigured() {
    return true;
  }

  async dispatchResponse() {
    return { status_code: 204, error: null, body: "" };
  }

  // ----- draft editor -----

  async draftAssignments(cycleId: string) {
    await delay();
    const gone = ["dropped", "cancelled_approved", "swapped_out"];
    return this.draft.filter((a) => a.cycle_id === cycleId && !gone.includes(a.status)).map(({ cycle_id: _c, ...a }) => ({ ...a }));
  }

  async qualifyingPriority(_slotId: string): Promise<string[]> {
    return [];
  }

  async slotCandidates(slotId: string): Promise<Candidate[]> {
    await delay(300);
    const cycleId = [...this.slotsByCycle].find(([, v]) => v.some((s) => s.id === slotId))?.[0] ?? "";
    const mine = this.draft.filter((a) => a.cycle_id === cycleId);
    return this.soldierList
      .filter((s) => s.is_active)
      .map((s, i) => ({
        soldier_id: s.id,
        reasons: i % 5 === 0 ? ["rank"] : i % 7 === 0 ? ["absence"] : [],
        conflicts: i % 11 === 0 ? [{ slot_id: "x", task: "קצין תורן", role: "performer" as DraftRole, starts_at: new Date().toISOString(), ends_at: new Date().toISOString() }] : [],
        cycle_points: mine.filter((a) => a.soldier_id === s.id).reduce((n, a) => n + a.normalized_points, 0),
        cycle_duties: mine.filter((a) => a.soldier_id === s.id).length,
        in_slot: mine.find((a) => a.slot_id === slotId && a.soldier_id === s.id)?.role ?? null,
      }));
  }

  async manualAssign(slotId: string, role: DraftRole, soldierId: string, replaceId: string | null, reason: string) {
    await delay();
    if (!reason.trim()) throw new Error("a reason is required");
    const cycleId = [...this.slotsByCycle].find(([, v]) => v.some((s) => s.id === slotId))?.[0] ?? "";
    let points = 1;
    if (replaceId) {
      const old = this.draft.find((a) => a.id === replaceId)!;
      role = old.role;
      points = old.points || 1;
      this.draft = this.draft.filter((a) => a.id !== replaceId);
    }
    const id = this.nextId("as");
    this.draft.push({
      id, cycle_id: cycleId, slot_id: slotId, soldier_id: soldierId, role, status: "draft", source: "manual",
      points: role === "performer" ? points : 0, normalized_points: role === "performer" ? points : 0, weekend_units: 0,
      explanation: `שיבוץ ידני: ${reason}`, manual_reason: reason,
    });
    return id;
  }

  async assignPublished(slotId: string, role: DraftRole, soldierId: string, reason: string | null) {
    await delay();
    const cycleId = [...this.slotsByCycle].find(([, v]) => v.some((s) => s.id === slotId))?.[0] ?? "";
    if (this.draft.some((a) => a.slot_id === slotId && a.soldier_id === soldierId && !["draft", "dropped"].includes(a.status)))
      throw new Error("העובד כבר משובץ במשימה הזו");
    this.draft = this.draft.filter((a) => !(a.slot_id === slotId && a.status === "draft" && (a.role === role || a.soldier_id === soldierId)));
    const id = this.nextId("as");
    this.draft.push({
      id, cycle_id: cycleId, slot_id: slotId, soldier_id: soldierId, role, status: role === "performer" ? "assigned" : "reserve_idle", source: "manual",
      points: 1, normalized_points: 1, weekend_units: 0,
      explanation: `שיבוץ ידני אחרי פרסום${reason ? `: ${reason}` : ""}`, manual_reason: reason ?? "שיבוץ ידני אחרי פרסום",
    });
    return id;
  }

  async removeAssignment(assignmentId: string) {
    await delay();
    this.draft = this.draft.filter((a) => a.id !== assignmentId);
  }

  async publishCycle(cycleId: string) {
    await delay(300);
    const c = this.cycleList.find((x) => x.id === cycleId)!;
    Object.assign(c, { status: "published", published_at: new Date().toISOString() });
    const mine = this.draft.filter((a) => a.cycle_id === cycleId && a.status === "draft");
    mine.forEach((a) => (a.status = a.role === "performer" ? "assigned" : "reserve_idle"));
    return mine.length;
  }

  private users: AppUser[] = [
    { user_id: "naat", username: "naat", soldier_id: null, soldier_name: null, is_locked: false, must_change_password: false, last_login_at: new Date().toISOString(), roles: [{ id: "r1", role: "coordinator", gaf_id: null, valid_from: null, valid_to: null }], has_mfa: true },
    { user_id: "u-mm", username: "mm.demo", soldier_id: null, soldier_name: null, is_locked: false, must_change_password: false, last_login_at: null, roles: [{ id: "r3", role: "deputy", gaf_id: null, valid_from: null, valid_to: null }], has_mfa: true },
    // a framework commander linked to his employee record (fictitious)
    { user_id: "u-cmd", username: "cmd", soldier_id: "s1", soldier_name: "מנהל לדוגמה", is_locked: false, must_change_password: false, last_login_at: null, roles: [{ id: "r4", role: "gaf_commander", gaf_id: null, valid_from: null, valid_to: null }, { id: "r5", role: "soldier", gaf_id: null, valid_from: null, valid_to: null }], has_mfa: true },
    { user_id: "u-board", username: "board", soldier_id: null, soldier_name: null, is_locked: false, must_change_password: false, last_login_at: null, roles: [{ id: "r2", role: "viewer", gaf_id: null, valid_from: null, valid_to: null }] },
  ];

  async listUsers() {
    await delay();
    const gafim = await this.gafim();
    return this.users.map((u) => {
      const sname = this.soldierList.find((x) => x.id === u.soldier_id)?.gaf_name;
      const own = gafim.find((g) => g.name === sname)?.id ?? null;
      return {
        ...u,
        roles: u.roles.map((r) => {
          const g = r.gaf_id ?? (r.role === "gaf_commander" ? own : null);
          return { ...r, gaf_in_effect: g, gaf_name: gafim.find((x) => x.id === g)?.name ?? null, gaf_chosen: !!r.gaf_id };
        }),
      };
    });
  }

  async setCommanderGaf(userId: string, gafId: string | null): Promise<void> {
    await delay(200);
    const u = this.users.find((x) => x.user_id === userId);
    for (const r of u?.roles ?? []) if (r.role === "gaf_commander") r.gaf_id = gafId;
  }

  async createUser(username: string, password: string, soldierId: string | null, role: CreatableRole = "gaf_commander") {
    await delay(300);
    if (this.users.some((u) => u.username === username)) throw new Error("שם המשתמש כבר קיים");
    if (password.length < 10) throw new Error("סיסמה זמנית: לפחות 10 תווים");
    const s = this.soldierList.find((x) => x.id === soldierId);
    const id = crypto.randomUUID();
    this.users.push({ user_id: id, username, soldier_id: soldierId, soldier_name: s?.full_name ?? null, is_locked: false, must_change_password: true, last_login_at: null, roles: [{ id: crypto.randomUUID(), role, gaf_id: null, valid_from: null, valid_to: null }] });
    return id;
  }

  async resetUserMfa(userId: string) {
    await delay();
    const u = this.users.find((x) => x.user_id === userId);
    if (!u?.has_mfa) throw new Error("למשתמש הזה אין אימות דו-שלבי");
    u.has_mfa = false;
  }

  async grantUserRole(userId: string, role: CreatableRole) {
    await delay();
    const u = this.users.find((x) => x.user_id === userId);
    if (!u) throw new Error("המשתמש לא נמצא");
    if (u.roles.some((r) => r.role === role)) throw new Error("כבר יש לו את התפקיד הזה");
    u.roles.push({ id: crypto.randomUUID(), role, gaf_id: null, valid_from: null, valid_to: null });
  }

  async revokeUserRole(userId: string, role: Role) {
    await delay();
    const u = this.users.find((x) => x.user_id === userId);
    if (!u) throw new Error("המשתמש לא נמצא");
    if (role === "soldier") throw new Error("תפקיד העובד נקבע לפי השיוך לעובד – מנתקים את השיוך במקום");
    if (!u.roles.some((r) => r.role !== role)) throw new Error("זה התפקיד היחיד שלו – מחק את המשתמש במקום");
    u.roles = u.roles.filter((r) => r.role !== role);
  }

  async addSoldier(row: AddSoldierRow): Promise<AddSoldierResult> {
    await delay(300);
    const ex = this.soldierList.find((s) => s.soldier_key === row.soldier_key);
    if (ex) return { status: ex.is_active ? "exists" : "inactive", id: ex.id, name: ex.full_name, gaf: ex.gaf_name };
    const id = crypto.randomUUID();
    const gaf = (await this.gafim()).find((g) => g.id === row.gaf_id)?.name ?? "";
    const rank = (await this.ranks()).find((r) => r.id === row.rank_id)?.name ?? "";
    this.soldierList.push({
      id, soldier_key: row.soldier_key, full_name: row.full_name, service_type: row.service_type as "mandatory" | "career",
      gender: (row.gender as "male" | "female" | null) ?? null, gaf_name: gaf, rank_name: rank, enlistment_date: row.enlistment_date,
      release_date: row.release_date, career_start_date: row.career_start_date, unit_join_date: row.unit_join_date ?? null, range_valid_until: row.range_valid_until,
      parent_status: row.parent_status, home_nightly: row.home_nightly, tash_level: row.tash_level ?? 0, phone: row.phone, is_active: true,
    });
    Object.assign(this.extraOf(id), { is_shachar: row.is_shachar, second_role_signed_at: row.second_role_signed_at });
    return { status: "added", id };
  }

  async reactivateSoldier(soldierId: string, joinDate: string) {
    await delay();
    const s = this.soldierList.find((x) => x.id === soldierId);
    if (!s || s.is_active) throw new Error("העובד לא נמצא או שהוא כבר פעיל");
    s.is_active = true;
    s.unit_join_date = joinDate;
  }

  async removeFromUnit(soldierId: string, _fromDay: string) {
    await delay();
    const s = this.soldierList.find((x) => x.id === soldierId);
    if (!s || !s.is_active) throw new Error("העובד לא נמצא או שהוא כבר לא פעיל");
    s.is_active = false;
    return 0;
  }

  async removeFromUnitMany(soldierIds: string[], _fromDay: string) {
    await delay();
    let removed = 0;
    for (const s of this.soldierList) {
      if (soldierIds.includes(s.id) && s.is_active) {
        s.is_active = false;
        removed++;
      }
    }
    return { removed, duties_dropped: 0 };
  }

  async deleteSoldiers(soldierIds: string[]) {
    await delay();
    const before = this.soldierList.length;
    this.soldierList = this.soldierList.filter((s) => !soldierIds.includes(s.id));
    return { deleted: before - this.soldierList.length, accounts: 0, blocked: [] };
  }

  async futureDuties(_soldierId: string, _fromDay: string) {
    await delay();
    return 2;
  }

  async resetUserPassword(userId: string, password: string) {
    await delay();
    if (password.length < 10) throw new Error("סיסמה זמנית: לפחות 10 תווים");
    const u = this.users.find((x) => x.user_id === userId);
    if (u) u.must_change_password = true;
  }

  async renameUser(userId: string, username: string): Promise<void> {
    await delay(200);
    if (this.users.some((u) => u.username === username)) throw new Error("שם המשתמש כבר קיים");
    const u = this.users.find((x) => x.user_id === userId);
    if (u) u.username = username;
  }

  async deleteUser(userId: string) {
    await delay(200);
    void userId;
    return "deleted" as const;
  }

  async setUserLocked(userId: string, locked: boolean) {
    await delay();
    const u = this.users.find((x) => x.user_id === userId);
    if (u) u.is_locked = locked;
  }

  async setUserSoldier(userId: string, soldierId: string | null) {
    await delay();
    const u = this.users.find((x) => x.user_id === userId);
    if (u) Object.assign(u, { soldier_id: soldierId, soldier_name: this.soldierList.find((x) => x.id === soldierId)?.full_name ?? null });
  }

  async markInvitesSent(soldierIds: string[]) {
    await delay(100);
    for (const i of this.invites.values()) if (soldierIds.includes(i.soldier_id) && !i.used && !i.sent) i.sent = new Date().toISOString();
  }

  async createSoldierInvites(soldierIds: string[], days: number) {
    await delay();
    const taken = new Set(this.accounts.values());
    const out: { soldier_id: string; code: string }[] = [];
    for (const id of soldierIds) {
      if (taken.has(id)) continue;
      for (const [c, i] of this.invites) if (i.soldier_id === id && !i.used) this.invites.delete(c);
      const raw = Array.from({ length: 10 }, () => "ABCDEFGHJKMNPQRSTUVWXYZ23456789"[Math.floor(Math.random() * 31)]).join("");
      this.invites.set(raw, { soldier_id: id, created: new Date().toISOString(), expires: new Date(Date.now() + days * 86_400_000).toISOString(), used: false });
      out.push({ soldier_id: id, code: `${raw.slice(0, 5)}-${raw.slice(5)}` });
    }
    return out;
  }

  async revokeSoldierInvites(soldierIds: string[]) {
    let n = 0;
    for (const [c, i] of this.invites) if (soldierIds.includes(i.soldier_id) && !i.used) (this.invites.delete(c), n++);
    return n;
  }

  async soldierAccounts() {
    await delay();
    const byUser = new Map([...this.accounts].map(([u, sid]) => [sid, u]));
    return this.soldierList.map((s) => {
      const inv = [...this.invites.values()].filter((i) => i.soldier_id === s.id).pop();
      return {
        soldier_id: s.id,
        username: byUser.get(s.id) ?? null,
        is_locked: byUser.has(s.id) ? false : null,
        invited_at: inv?.created ?? null,
        invite_expires_at: inv?.expires ?? null,
        invite_state: inv ? (inv.used ? ("used" as const) : ("open" as const)) : null,
        invite_sent_at: inv?.sent ?? null,
      };
    });
  }

  async redeemInvite(code: string, username: string, password: string) {
    await delay();
    const inv = this.invites.get(code.toUpperCase().replace(/[^A-Z0-9]/g, ""));
    if (!inv) throw new Error("הקוד לא תקין. בדוק אותו או בקש קוד חדש מאחראי השיבוצים");
    if (inv.used) throw new Error("הקוד כבר נוצל. אם זה לא אתה – פנה לאחראי השיבוצים");
    const u = username.trim().toLowerCase();
    if (!/^[a-z0-9._-]{3,32}$/.test(u)) throw new Error("שם משתמש: 3–32 אותיות לטיניות קטנות, ספרות, נקודה, מקף או קו תחתון");
    if (password.length < 10) throw new Error("סיסמה: לפחות 10 תווים");
    if (this.accounts.has(u) || ["naat", "board", "cmd", "chayal", "new.user"].includes(u)) throw new Error("שם המשתמש תפוס. בחר שם אחר");
    inv.used = true;
    this.accounts.set(u, inv.soldier_id);
    return u;
  }

  /** The demo soldier "chayal" is the second soldier of the list. */
  private mySoldier() {
    if (!this.user) return null;
    if (this.viewAs) return this.viewAs.soldierId;
    return this.accounts.get(this.user.name) ?? (this.user.name === "chayal" ? this.soldierList[1]?.id : this.user.name === "cmd" ? this.soldierList[2]?.id : null) ?? null;
  }

  async myDuties() {
    await delay();
    const me = this.mySoldier();
    const out = [];
    for (const c of this.cycleList.filter((x) => x.status === "published" || x.status === "closed")) {
      const slots = new Map((this.slotsByCycle.get(c.id) ?? []).map((k) => [k.id, k]));
      for (const a of this.draft.filter((x) => x.cycle_id === c.id && x.soldier_id === me && !["draft", "dropped", "swapped_out", "cancelled_approved"].includes(x.status))) {
        const k = slots.get(a.slot_id);
        if (!k) continue;
        out.push({
          assignment_id: a.id, cycle_id: c.id, cycle_name: c.name, task_name: this.tasks.find((t) => t.id === k.task_type_id)?.name ?? "",
          task_color: this.tasks.find((t) => t.id === k.task_type_id)?.color ?? null,
          starts_at: k.starts_at, ends_at: k.ends_at, role: a.role, status: a.status, points: a.normalized_points, explanation: a.explanation,
          report_at: null, report_place: null, briefing_at: null, briefing_place: null, equipment: null, note: k.instructions,
        });
      }
    }
    // the demo soldier gets two duties ahead, so swaps can be tried
    if ((this.user?.name === "chayal" || this.user?.name === "cmd") && !out.some((d) => Date.parse(d.starts_at) > Date.now())) out.push(...this.demoDuties());
    return out.sort((x, y) => x.starts_at.localeCompare(y.starts_at));
  }

  private demoDutyList: MyDuty[] | null = null;
  private demoDuties(): MyDuty[] {
    const at = (days: number, h: number) => new Date(Date.now() + days * 86400_000).toISOString().slice(0, 11) + `${String(h).padStart(2, "0")}:00:00+02:00`;
    this.demoDutyList ??= [
      { assignment_id: "demo-d1", cycle_id: "demo", cycle_name: "מחזור הדגמה", task_name: "שמירות חובה", starts_at: at(4, 8), ends_at: at(4, 20),
        role: "performer", status: "assigned", points: 1, explanation: "הניקוד שלך הנמוך בקבוצה", report_at: null, report_place: "שער ראשי",
        briefing_at: at(3, 13), briefing_place: "אבטחה פיזית", equipment: null,
        contact_name: "שני משיח", contact_phone: "052-0000000", briefing_note: "לא מאושרות החלפות בעת ביצוע המשימה!",
        note: "להגיע עם נשק אישי וכובע", task_color: "#3b6ea8" },
      { assignment_id: "demo-d2", cycle_id: "demo", cycle_name: "מחזור הדגמה", task_name: "מפקד שער | ש.ג קבע", starts_at: at(11, 20), ends_at: at(12, 8),
        role: "reserve", status: "reserve_idle", points: 0, explanation: "עתודה לפי תור", report_at: null, report_place: null,
        briefing_at: null, briefing_place: null, equipment: null, task_color: "#c77d2e" },
      // a week over a special day: its points carry a value added (3.0)
      { assignment_id: "demo-d3", cycle_id: "demo", cycle_name: "מחזור הדגמה", task_name: "אבטחה חובה", starts_at: at(18, 8), ends_at: at(25, 8),
        role: "performer", status: "assigned", points: 12, explanation: "הניקוד שלך מתחת לממוצע", report_at: null, report_place: null,
        briefing_at: null, briefing_place: null, equipment: null },
    ];
    return this.demoDutyList.filter((d) => d.status === "assigned" || d.status === "reserve_idle");
  }

  private swaps: MySwap[] = [];
  private swapsSeeded = false;
  private seedSwaps() {
    if (this.swapsSeeded) return;
    this.swapsSeeded = true;
    const at = (days: number) => new Date(Date.now() + days * 86400_000).toISOString();
    this.swaps.push({
      id: "demo-sw1", kind: "mutual", status: "pending_peer", mine: false, other_name: this.soldierList[5]?.full_name ?? "עובד",
      give_task: "מטבח", give_starts_at: at(6), give_ends_at: at(6.5), take_task: "שמירות חובה", take_starts_at: at(4), take_ends_at: at(4.5),
      reason: null, created_at: new Date().toISOString(), expired: false,
    });
  }

  async swapOptions(assignmentId: string): Promise<SwapOptions> {
    await delay();
    const d = this.demoDuties().find((x) => x.assignment_id === assignmentId);
    if (!d) throw new Error("זו לא משימה שלך");
    const others = this.soldierList.filter((x) => x.id !== this.mySoldier()).slice(10, 22);
    return {
      needs_approval: this.scoring.swap_requires_approval,
      handover: others.slice(0, 8).map((x) => ({ soldier_id: x.id, name: x.full_name })).sort((a, b) => a.name.localeCompare(b.name, "he")),
      mutual: others.slice(8).map((x, i) => {
        const t = new Date(Date.parse(d.starts_at) + (i + 1) * 2 * 86400_000);
        return { soldier_id: x.id, name: x.full_name, assignment_id: `demo-x${i}`, task: d.task_name, starts_at: t.toISOString(),
                 ends_at: new Date(t.getTime() + 12 * 3600_000).toISOString() };
      }),
    };
  }

  async requestSwap(assignmentId: string, targetSoldierId: string, counterAssignmentId: string | null = null) {
    await delay();
    this.seedSwaps();
    const d = this.demoDuties().find((x) => x.assignment_id === assignmentId)!;
    if (this.swaps.some((w) => w.mine && w.status === "pending_peer" && w.give_starts_at === d.starts_at)) throw new Error("כבר יש בקשת החלפה פתוחה על המשימה הזו");
    const opts = await this.swapOptions(assignmentId);
    const m = opts.mutual.find((x) => x.assignment_id === counterAssignmentId);
    const id = crypto.randomUUID();
    this.swaps.unshift({
      id, kind: counterAssignmentId ? "mutual" : "handover", status: "pending_peer", mine: true,
      other_name: this.soldierList.find((x) => x.id === targetSoldierId)?.full_name ?? "",
      give_task: d.task_name, give_starts_at: d.starts_at, give_ends_at: d.ends_at,
      take_task: m?.task ?? null, take_starts_at: m?.starts_at ?? null, take_ends_at: m?.ends_at ?? null,
      reason: null, created_at: new Date().toISOString(), expired: false,
    });
    return id;
  }

  async answerSwap(requestId: string, accept: boolean) {
    await delay();
    const w = this.swaps.find((x) => x.id === requestId);
    if (!w || w.mine || w.status !== "pending_peer") throw new Error("הבקשה לא נמצאה");
    w.status = accept ? (this.scoring.swap_requires_approval ? "pending_approval" : "approved") : "rejected";
    return { status: w.status };
  }

  async cancelSwap(requestId: string) {
    await delay();
    const w = this.swaps.find((x) => x.id === requestId);
    if (!w || !(w.status === "pending_approval" || (w.mine && w.status === "pending_peer"))) throw new Error("הבקשה לא נמצאה");
    w.status = "cancelled";
  }

  /** the demo's swap waiting for approval, decided once */
  private demoDecided: { status: "approved" | "rejected"; reason: string | null } | null = null;

  async decideSwap(requestId: string, approve: boolean, reason: string | null = null) {
    await delay();
    if (requestId !== "demo-l4" || this.demoDecided) throw new Error("הבקשה כבר טופלה");
    if (!approve && !reason?.trim()) throw new Error("כתוב סיבה לדחייה");
    this.demoDecided = { status: approve ? "approved" : "rejected", reason: approve ? null : reason!.trim() };
    return { status: this.demoDecided.status };
  }

  async mySwaps() {
    await delay();
    if (!this.user?.roles.includes("soldier")) return [];
    this.seedSwaps();
    return this.swaps.map((w) => ({ ...w }));
  }

  async logSwapAttempt(): Promise<void> {}

  async swapAttempts(): Promise<SwapAttemptRow[]> {
    await delay();
    const at = (days: number) => new Date(Date.now() + days * 86400_000).toISOString();
    const s = (i: number) => this.soldierList[i];
    const row = (i: number, kind: SwapAttemptRow["kind"], extra: Partial<SwapAttemptRow>): SwapAttemptRow => ({
      at: at(-i / 3), soldier_id: s(i)?.id ?? `d${i}`, name: s(i)?.full_name ?? "עובד", task: "מטבח", starts_at: at(4 + i),
      kind, tab: "handover", target: null, reason: null, managed: false, ...extra });
    return [
      row(4, "no_options", { task: "קצין הגנ\"ק" }),
      row(9, "error", { target: s(11)?.full_name ?? "עובד", reason: "ההחלפה הזו לא אפשרית (זכאות, מנוחה או חפיפה)" }),
      row(15, "abandoned", { tab: "mutual", task: "שמירות חובה" }),
      row(22, "error", { reason: "פחות מ-24 שעות לפני המשימה – רק אחראי השיבוצים יכול להחליף", managed: true }),
    ];
  }

  async swapLog(): Promise<SwapLogRow[]> {
    await delay();
    const at = (days: number) => new Date(Date.now() + days * 86400_000).toISOString();
    const n = (i: number) => this.soldierList[i]?.full_name ?? "עובד";
    return [
      { id: "demo-l4", kind: "mutual", status: this.demoDecided?.status ?? "pending_approval", requester: n(5), target: n(14),
        give_task: "מטבח", give_starts_at: at(6), take_task: "שמירות חובה", take_starts_at: at(11),
        reason: this.demoDecided?.reason ?? null, created_at: at(-0.2), decided_at: this.demoDecided ? at(0) : null },
      { id: "demo-l1", kind: "handover", status: "approved", requester: n(3), target: n(7), give_task: "מטבח", give_starts_at: at(5),
        take_task: null, take_starts_at: null, reason: null, created_at: at(-1), decided_at: at(-0.9) },
      { id: "demo-l2", kind: "mutual", status: "approved", requester: n(12), target: n(20), give_task: "שמירות חובה", give_starts_at: at(3),
        take_task: "שמירות חובה", take_starts_at: at(9), reason: null, created_at: at(-2), decided_at: at(-1.8) },
      { id: "demo-l3", kind: "handover", status: "rejected", requester: n(30), target: n(31), give_task: "קצין הגנ\"ק", give_starts_at: at(8),
        take_task: null, take_starts_at: null, reason: null, created_at: at(-0.5), decided_at: at(-0.4) },
    ];
  }

  async myInputOptions() {
    await delay();
    const today = new Date().toISOString().slice(0, 10);
    return {
      exemption_types: EXEMPTION_TYPES.filter((t) => t.is_active).map((t) => ({ id: t.id, name: t.name, requires_duty_list: !!t.requires_duty_list })),
      eligible_tasks: (await this.taskTypes()).filter((t) => t.is_active).map((t) => ({ id: t.id, name: t.name })),
      absence_types: ABSENCE_TYPES.filter((t) => t.name !== "מחלה"),
      block_quota_per_month: 1,
      cycles: this.cycleList
        .filter((c) => c.end_date >= today)
        .map((c) => ({
          id: c.id, name: c.name, start_date: c.start_date, end_date: c.end_date, deadline: c.exemption_deadline,
          open: c.status !== "published" && c.status !== "closed" && (!c.exemption_deadline || Date.parse(c.exemption_deadline) > Date.now()),
          published: c.status === "published" || c.status === "closed", published_at: c.published_at ?? null,
        })),
    };
  }

  private demoOpen(day: string) {
    return !this.cycleList.some(
      (c) => c.start_date <= day && day <= c.end_date &&
        (c.status === "published" || c.status === "closed" || (!!c.exemption_deadline && Date.parse(c.exemption_deadline) <= Date.now())),
    );
  }

  async myRequests() {
    await delay();
    this.seedConstraints();
    const me = this.mySoldier();
    const exName = new Map(EXEMPTION_TYPES.map((t) => [t.id, t.name]));
    const abName = new Map(ABSENCE_TYPES.map((t) => [t.id, t.name]));
    const today = new Date().toISOString().slice(0, 10);
    return {
      exemptions: this.exemptionList
        .filter((e) => e.soldier_id === me && e.source !== "computed")
        .map((e) => ({ id: e.id, type: exName.get(e.exemption_type_id) ?? "", start_date: e.start_date, end_date: e.end_date, status: e.status,
          is_urgent: e.is_urgent, mine: e.source === "soldier", decision_reason: e.decision_reason,
          can_cancel: e.source === "soldier" && (e.status === "pending" || (e.status === "approved" && e.end_date >= today)) })),
      blocks: this.blockList
        .filter((b) => b.soldier_id === me && b.status === "active")
        .map((b) => ({ id: b.id, day: b.day, reason: b.reason ?? null, mine: b.received_via === "system", open: this.demoOpen(b.day),
          can_cancel: b.received_via === "system" && b.day >= today })),
      absences: this.absenceList
        .filter((a) => a.soldier_id === me && a.status !== "cancelled")
        .map((a) => ({ id: a.id, type: abName.get(a.absence_type_id) ?? "", reason: a.reason ?? null, starts_at: a.starts_at, ends_at: a.ends_at,
          mine: a.received_via === "system", open: this.demoOpen(a.starts_at.slice(0, 10)),
          status: a.status as "active" | "pending" | "rejected", decision_reason: a.decision_reason ?? null,
          can_cancel: a.received_via === "system" && a.status !== "rejected" && a.ends_at > new Date().toISOString() })),
    };
  }

  // a range planned a week ahead – employees see it above their duties (3.11.3)
  private ranges: PlannedRange[] = [
    { id: "demo-range-1", day: new Date(Date.now() + 8 * 86_400_000).toISOString().slice(0, 10), starts: "08:00", ends: "12:00",
      place: "מטווח צפוני", note: null },
  ];
  private fixes: StaffFixRequest[] = [];

  /** the demo's dashboard lists – the numbers are their lengths, as on the server */
  private demoSet(key: string, mine = false): string[] {
    const mineGaf = this.soldierList.find((s) => s.id === "s1")?.gaf_name; // the demo commander's framework
    const act = this.soldierList.filter((s) => s.is_active && (!mine || s.gaf_name === mineGaf));
    const today = new Date().toISOString().slice(0, 10);
    const soon = new Date(Date.now() + 30 * 86_400_000).toISOString().slice(0, 10);
    const [kind, arg] = key.split(":");
    const c = this.cycleList.filter((x) => x.status === "published" || x.status === "closed").sort((a, b) => b.start_date.localeCompare(a.start_date))[0];
    const live = this.draft.filter((a) => c && a.cycle_id === c.id && a.role === "performer" && !["draft", "dropped", "swapped_out", "cancelled_approved"].includes(a.status));
    const pick = (f: (s: (typeof act)[number]) => boolean) => act.filter(f).map((s) => s.id);
    switch (kind) {
      case "active": return pick(() => true);
      case "mandatory": case "career": return pick((s) => s.service_type === kind);
      case "range_expired": return pick((s) => !!s.range_valid_until && s.range_valid_until < today);
      case "range_soon": return pick((s) => !!s.range_valid_until && s.range_valid_until >= today && s.range_valid_until <= soon);
      case "with_account": return pick((s) => this.accounts.has(s.id));
      case "gaf": return pick((s) => s.gaf_name === arg);
      case "pop": return pick((s) => s.service_type === arg);
      case "pop0": return pick((s) => s.service_type === arg && !live.some((a) => a.soldier_id === s.id));
      default: return pick((s) => !!s.unit_join_date && s.unit_join_date >= "2026-11-01").slice(0, kind === "to_career" ? 1 : 2);
    }
  }

  async dashboardIds(key: string, mine = false) {
    await delay(150);
    return this.demoSet(key, mine);
  }

  async unitKpis(mine = false): Promise<UnitKpis> {
    await delay();
    const n = (k: string) => this.demoSet(k, mine).length;
    this.seedConstraints();
    const today = new Date().toISOString().slice(0, 10);
    const kc = this.cycleList.filter((c) => c.end_date >= today).sort((a, b) => a.start_date.localeCompare(b.start_date))[0];
    const inK = kc ? this.exemptionList.filter((e) => e.start_date <= kc.end_date && e.end_date >= kc.start_date) : [];
    return {
      active: n("active"), mandatory: n("mandatory"), career: n("career"), range_expired: n("range_expired"), range_soon: n("range_soon"), in_training: n("in_training"),
      users: 40, users_7d: 22, users_30d: 31, users_online: 6,
      new_in_cycle: n("new_in_cycle"), to_career: n("to_career"),
      cycle: kc ? { id: kc.id, name: kc.name, start_date: kc.start_date, end_date: kc.end_date, published: kc.status === "published" || kc.status === "closed", status: kc.status } : undefined,
      // what אילוצים › פטורים shows for that cycle, by status
      exemptions_approved: inK.filter((e) => e.status === "approved").length,
      exemptions_pending: inK.filter((e) => e.status === "pending").length,
      absences_pending: this.absenceList.filter((a) => a.status === "pending").length,
      exemptions_urgent: inK.filter((e) => e.status === "pending" && e.is_urgent).length,
      exemptions_by_soldiers: inK.filter((e) => e.status === "pending" && e.source === "soldier").length,
      callups_reserve: 0, callups_special: 0, manual_changes: 0, swaps: 0, swaps_open: 0, swaps_waiting: this.demoDecided ? 0 : 1, swaps_closed: 0, swap_tries: 3, added: 0, added_surprise: 0, added_special: 0, unacked: 0, unacked_soldiers: 0, unacked_72h: 0, unacked_reserves: 0,
    };
  }

  async sendTestNotification() {
    await delay();
  }

  async myCycle(): Promise<MyCycle | null> {
    await delay();
    if (!this.mySoldier()) return null;
    // a published cycle, as the employee sees it (3.0)
    const duty = (day: string, task: string, points: number, weight: number, extra: Partial<MyCycle["duties"][number]> = {}) => ({
      slot_id: `demo-${day}`, assignment_id: `demo-${day}`, starts_at: `${day}T08:00:00+02:00`, ends_at: `${day}T08:00:00+02:00`, task, reserve: false, activated: false,
      penalty: false, points, weight, added: null, added_name: null, added_day: null, fixed: false, surprise: false, weekend: false, ...extra,
    });
    return {
      cycle: { id: "c1", name: "ינואר–יוני 2027" },
      before: 101.1, credit: 0, points: 34, target: 3.6, counted: 4, weekends: 1, tolerance_pct: 20, min_gap_days: 7,
      // the demo's own duties, so "משימות" shows their breakdown; a heavy one carries a holiday's value
      duties: (await this.myDuties()).map((d) => ({
        ...duty(d.starts_at.slice(0, 10), d.task_name, d.points, d.points > 5 ? d.points - 5 : d.points, {
          reserve: d.role === "reserve",
          ...(d.points > 5 ? { added: 5, added_name: "ט״ו בשבט", added_day: d.starts_at.slice(0, 10) } : {}),
        }),
        assignment_id: d.assignment_id, starts_at: d.starts_at, ends_at: d.ends_at,
      })),
      holiday_last: { day: "2026-09-21", name: "ערב יום כיפור", task: "אבטחה חובה" },
      group: { label: "עובדי חובה", size: 38, avg: 135.4, weekends_avg: 1.2 },
    };
  }

  async myProfile(): Promise<MyProfile | null> {
    await delay();
    const me = this.soldierList.find((s) => s.id === this.mySoldier());
    if (!me) return null;
    const tasks = (await this.taskTypes()).filter((t) => t.is_active);
    return {
      full_name: me.full_name, gaf: me.gaf_name, rank: me.rank_name, appointed: false, phone: me.phone ?? null,
      service: me.service_type, career_start_date: me.career_start_date ?? null, enlistment_date: me.enlistment_date ?? null,
      release_date: me.release_date ?? null, unit_join_date: me.unit_join_date ?? null, grace_until: null,
      tash_level: me.tash_level ?? 0, home_nightly: !!me.home_nightly, parent: !!me.parent_status, shachar: false,
      second_role_signed_at: null, relief: null, range_valid_until: me.range_valid_until ?? null, away: [],
      fixes: this.fixes.filter((f) => f.soldier_id === me.id),
      cycle: { id: "c1", name: "דצמבר 2026 – מאי 2027", start_date: "2026-12-01", end_date: "2027-05-31", published: false },
      tasks: tasks.map((t, i) => ({ name: t.name, ok: i % 4 !== 3, reason: i % 4 === 3 ? "דרגה" : null })),
      score: { earlier: 88.1, earlier_credit: 6.2, group: "קבע · מובילים", group_size: 59, group_avg: 83.1, switch: null, opening: null,
        corrections: [{ points: 5, note: "משימת חג מדצמבר שלא נרשמה", at: "2026-12-20T10:00:00Z", by: "naat" }],
        cycle_points: null, cycle_duties: null },
    };
  }

  async requestProfileFix(field: string, current: string | null, text: string) {
    await delay();
    if (!text.trim()) throw new Error("כתוב מה הנכון");
    this.fixes.push({ id: this.nextId("fx"), soldier_id: this.mySoldier()!, field, current, requested: text.trim(), status: "open",
      reply: null, created_at: new Date().toISOString(), handled_at: null });
  }

  async profileFixes(soldierId?: string) {
    await delay();
    return this.fixes.filter((f) => f.status === "open" && (!soldierId || f.soldier_id === soldierId)).map((f) => ({ ...f }));
  }

  async handleProfileFix(id: string, status: "fixed" | "dismissed", reply: string) {
    await delay();
    Object.assign(this.fixes.find((f) => f.id === id)!, { status, reply: reply.trim() || null, handled_at: new Date().toISOString() });
  }

  async myRange(): Promise<MyRange | null> {
    await delay();
    const me = this.soldierList.find((s) => s.id === this.mySoldier());
    if (!me) return null;
    const today = new Date().toISOString().slice(0, 10);
    const next = this.ranges.filter((r) => r.day >= today).sort((a, b) => a.day.localeCompare(b.day))[0] ?? null;
    return { valid_until: me.range_valid_until, self_updated_at: (me as ExistingSoldier).range_self_updated_at ?? null,
      validity_months: this.scoring.range_validity_months, warning_days: this.scoring.range_warning_days, next };
  }

  async updateMyRange(lastIso: string) {
    await delay();
    const today = new Date().toISOString().slice(0, 10);
    if (lastIso > today) throw new Error("תאריך המטווח לא יכול להיות בעתיד");
    const me = this.soldierList.find((s) => s.id === this.mySoldier())!;
    const until = validUntil(lastIso, this.scoring.range_validity_months);
    Object.assign(me, { range_valid_until: until, range_self_updated_at: new Date().toISOString() });
    return until;
  }

  async plannedRanges() {
    await delay();
    const today = new Date().toISOString().slice(0, 10);
    return this.ranges.filter((r) => r.day >= today).sort((a, b) => a.day.localeCompare(b.day)).map((r) => ({ ...r }));
  }

  async savePlannedRange(r: PlannedRangeInput) {
    await delay();
    if (r.id) Object.assign(this.ranges.find((x) => x.id === r.id)!, r);
    else this.ranges.push({ ...r, id: this.nextId("rg") });
  }

  async deletePlannedRange(id: string) {
    await delay();
    this.ranges = this.ranges.filter((x) => x.id !== id);
  }

  async submitExemption(typeId: string, from: string, to: string, taskTypeIds?: string[]) {
    await delay();
    if (to < from) throw new Error("תאריכים לא תקינים");
    const needs = !!EXEMPTION_TYPES.find((t) => t.id === typeId)?.requires_duty_list;
    if (needs && !taskTypeIds?.length) throw new Error("בפטור חלקי צריך לבחור לפחות משימה אחת שאינך יכול לבצע");
    const me = this.mySoldier()!;
    const urgent = !this.demoOpen(from) || !this.demoOpen(to);
    this.exemptionList.push({
      id: `ex${Date.now()}`, soldier_id: me, exemption_type_id: typeId, kind: needs ? "partial" : "full", start_date: from, end_date: to,
      excluded_task_type_ids: needs ? taskTypeIds! : null, restricted_hours: null, is_urgent: urgent, status: "pending", source: "soldier",
      proof_checked_at: null, decided_at: null, decision_reason: null, received_via: "system", received_at: new Date().toISOString(),
    } as Exemption);
  }

  async withdrawMyExemption(id: string) {
    const e = this.exemptionList.find((x) => x.id === id && (x.status === "pending" || x.status === "approved"));
    if (!e) throw new Error("הבקשה לא נמצאה");
    Object.assign(e, { status: "cancelled", decision_reason: e.status === "approved" ? "בוטל על ידי העובד אחרי האישור" : "בוטל על ידי העובד" });
  }

  async addMyDateBlock(day: string, reason: string) {
    await delay();
    const why = needReason(reason, "בחסימת תאריך צריך לכתוב נימוק");
    const me = this.mySoldier()!;
    if (!this.demoOpen(day)) throw new Error("איסוף האילוצים למחזור הזה נסגר. לשינוי פנה לאחראי השיבוצים");
    if (this.blockList.some((b) => b.soldier_id === me && b.status === "active" && b.day.slice(0, 7) === day.slice(0, 7)))
      throw new Error("כבר יש לך חסימה בחודש הזה (מכסה: 1 בחודש). בטל אותה כדי לבחור יום אחר");
    this.blockList.push({ id: `b${Date.now()}`, soldier_id: me, cycle_id: null, day, status: "active", reason: why, received_via: "system" });
  }

  async cancelMyDateBlock(id: string) {
    const b = this.blockList.find((x) => x.id === id);
    if (b) b.status = "cancelled";
  }

  async addMyAbsence(typeId: string, from: string, to: string, reason?: string) {
    await delay();
    if (to < from) throw new Error("תאריכים לא תקינים");
    const long = maxDaysError(from, to, ABSENCE_TYPES.find((t) => t.id === typeId));
    if (long) throw new Error(long);
    const tp = ABSENCE_TYPES.find((t) => t.id === typeId);
    const me = this.mySoldier();
    if (tp?.max_per_cycle && this.absenceList.filter((a) => a.soldier_id === me && a.absence_type_id === typeId && a.status === "active").length >= tp.max_per_cycle)
      throw new Error(`היעדרות מסוג "${tp.name}" – עד ${tp.max_per_cycle} בחציון`);
    const why = ABSENCE_TYPES.find((t) => t.id === typeId)?.requires_reason ? needReason(reason, 'בהיעדרות מסוג "אחר" צריך לכתוב נימוק') : reason?.trim() || null;
    if (!this.demoOpen(from)) throw new Error("איסוף האילוצים למחזור הזה נסגר. לשינוי פנה לאחראי השיבוצים");
    const end = new Date(Date.parse(to) + 86_400_000).toISOString().slice(0, 10);
    this.absenceList.push({ id: `ab${Date.now()}`, soldier_id: this.mySoldier()!, absence_type_id: typeId, starts_at: `${from}T00:00:00+02:00`,
      ends_at: `${end}T00:00:00+02:00`, status: needsApproval(from, to, tp) ? "pending" : "active", cancel_reason: null, reason: why, received_via: "system" });
  }

  async cancelMyAbsence(id: string) {
    const a = this.absenceList.find((x) => x.id === id);
    if (a) Object.assign(a, { status: "cancelled", cancel_reason: "בוטל על ידי העובד" });
  }

  async unitDashboard(mine = false): Promise<UnitDashboard> {
    await delay();
    this.seedConstraints();
    const myGafIds = mine ? await this.myCommandedGafs() : [];
    const myGafNames = new Set(this.gafList.filter((g) => myGafIds.includes(g.id)).map((g) => g.name));
    const c = this.cycleList.filter((x) => x.status === "published" || x.status === "closed").sort((a, b) => b.start_date.localeCompare(a.start_date))[0];
    const live = this.draft.filter((a) => c && a.cycle_id === c.id && a.role === "performer" && !["draft", "dropped", "swapped_out", "cancelled_approved"].includes(a.status));
    const pts = (id: string) => live.filter((a) => a.soldier_id === id).reduce((n, a) => n + a.normalized_points, 0);
    const active = this.soldierList.filter((s) => s.is_active && (!mine || myGafNames.has(s.gaf_name)));
    const gafs = [...new Set(active.map((s) => s.gaf_name))].sort();
    const pops = (["career", "mandatory"] as const).map((pop) => {
      const v = active.filter((s) => s.service_type === pop).map((s) => pts(s.id));
      return { population: pop, soldiers: v.length, mean: v.length ? Math.round((v.reduce((a, b) => a + b, 0) / v.length) * 100) / 100 : 0,
        min: v.length ? Math.min(...v) : 0, max: v.length ? Math.max(...v) : 0, without: this.demoSet(`pop0:${pop}`, mine).length };
    });
    const planning = this.cycleList.find((x) => x.status !== "published" && x.status !== "closed");
    return {
      cycle: c ? { id: c.id, name: c.name, start_date: c.start_date, end_date: c.end_date } : null,
      planning: planning ? { name: planning.name, status: planning.status, deadline: planning.exemption_deadline } : null,
      by_gaf: gafs.map((g) => {
        const ss = active.filter((s) => s.gaf_name === g);
        return { gaf: g, gaf_id: g, soldiers: ss.length, duties: live.filter((a) => ss.some((s) => s.id === a.soldier_id)).length, points: ss.reduce((n, s) => n + pts(s.id), 0) };
      }),
      by_population: pops,
      requests: { pending: this.exemptionList.filter((e) => e.status === "pending").length, urgent: this.exemptionList.filter((e) => e.status === "pending" && e.is_urgent).length,
        by_soldiers: this.exemptionList.filter((e) => e.status === "pending" && e.source === "soldier").length },
      accounts: { soldiers: active.length, with_account: this.demoSet("with_account", mine).length },
      settings_changes: mine ? [] : [
        { at: new Date(Date.now() - 2 * 86_400_000).toISOString(), action: "update", entity: "score_multipliers", name: "סוף שבוע", by: "naat" },
        { at: new Date(Date.now() - 9 * 86_400_000).toISOString(), action: "update", entity: "task_types", name: "קצין תורן", by: "naat" },
        { at: new Date(Date.now() - 20 * 86_400_000).toISOString(), action: "insert", entity: "calendar_days", name: "2027-04-22", by: "naat" },
      ],
    };
  }

  async myNotifications() {
    await delay();
    if (this.user?.roles.includes("soldier")) return this.notes.map((n) => ({ ...n }));
    // 3.11.0: staff – a swap both agreed on, to approve from the bell
    const n = (i: number) => this.soldierList[i]?.full_name ?? "עובד";
    const done = this.demoDecided ? new Date().toISOString() : null;
    return [{ id: "demo-n-swap", type: "swap_approval", title: `החלפה לאישור: ${n(5)} ⇄ ${n(14)}`,
              body: "מטבח ⇄ שמירות חובה", url: "/dashboard?swaps=1", requires_ack: true, read_at: done, acked_at: done,
              created_at: new Date(Date.now() - 5 * 3600_000).toISOString(), swap_id: "demo-l4" }];
  }

  async markNotificationsRead(ids: string[] | null) {
    for (const n of this.notes) if (!ids || ids.includes(n.id)) n.read_at ??= new Date().toISOString();
  }

  async ackNotification(id: string) {
    const n = this.notes.find((x) => x.id === id);
    if (n) Object.assign(n, { acked_at: new Date().toISOString(), read_at: n.read_at ?? new Date().toISOString() });
  }

  async vapidPublicKey() {
    return null;
  }

  async savePushSubscription() {}

  async deletePushSubscription() {}

  async scoringRules() {
    await delay();
    const cat = new Map(CATEGORIES.map((c) => [c.id, c.name]));
    return {
      tasks: this.tasks
        .filter((t) => !t.is_special && t.is_active !== false)
        .map((t) => ({ name: t.name, weight: t.weight, includes_holidays: !!t.includes_holidays, weekend_type: !!t.is_weekend_type, category: (t.category_id && cat.get(t.category_id)) || null })),
      additions: this.multipliers.filter((m) => m.is_active && m.value > 0).map((m) => ({ name: m.name, value: m.value })).sort((a, b) => b.value - a.value),
      surprise_multiplier: this.scoring.surprise_multiplier,
      surprise_notice_hours: this.scoring.surprise_notice_hours,
      window_months: 6,
      fairness_tolerance_pct: this.scoring.fairness_tolerance_pct,
      credit_min_days: 7,
      credit_absences: ["מחלה", "קורס"],
      load_roles: LOAD_ROLES.filter((r) => r.factor < 1).map((r) => ({ name: r.name, factor: r.factor })),
    };
  }

  private acked = new Set<string>();
  async ackDuties(ids: string[]) {
    await delay();
    ids.forEach((i) => this.acked.add(i));
    return ids.length;
  }

  async staffAck(id: string) {
    await delay();
    this.acked.add(id);
  }

  async unackedDuties(hours = 72): Promise<UnackedDuty[]> {
    await delay();
    const now = Date.now();
    const out: UnackedDuty[] = [];
    for (const r of this.boardRows) {
      const t = Date.parse(r.starts_at);
      if (t < now || t > now + hours * 3600_000) continue;
      r.performers.forEach((name, i) => {
        const s = this.soldierList.find((x) => x.full_name === name);
        const id = `bp|${r.slot_id}|p${i}`;
        if (!s || this.acked.has(id) || (s.full_name.length + i) % 3 !== 0) return; // a few, fictitious
        out.push({ assignment_id: id, soldier_id: s.id, full_name: s.full_name, gaf_name: s.gaf_name, has_account: s.full_name.length % 2 === 0,
                   phone: s.phone ?? null, task_name: r.task_name, role: "performer", starts_at: r.starts_at, ends_at: r.ends_at, reminded: t - now < 48 * 3600_000 });
      });
    }
    return out.slice(0, 8);
  }

  private demoMessaged = new Set<string>();

  async dutyMessage(q: { soldierId?: string; assignmentId?: string; cycleId?: string }): Promise<DutyMessage> {
    await delay();
    const now = Date.now();
    const found: { row: BoardRow; p: SlotPerson }[] = [];
    let name = q.soldierId ? this.soldierList.find((s) => s.id === q.soldierId)?.full_name : undefined;
    for (const row of this.boardRows) {
      for (const p of this.peopleOf(row)) {
        if (q.assignmentId ? p.id === q.assignmentId : p.name === name && Date.parse(row.ends_at) > now && p.status !== "dropped") found.push({ row, p });
      }
    }
    if (q.assignmentId && !found.length) {
      // an assignment of a cycle's own slots (operations), not of the demo board
      const a = this.draft.find((x) => x.id === q.assignmentId);
      const k = a && [...this.slotsByCycle.values()].flat().find((x) => x.id === a.slot_id);
      if (a && k) {
        const row = { slot_id: k.id, task_name: this.tasks.find((t) => t.id === k.task_type_id)?.name ?? "", starts_at: k.starts_at, ends_at: k.ends_at } as BoardRow;
        found.push({ row, p: { id: a.id, name: this.soldierList.find((x) => x.id === a.soldier_id)?.full_name ?? "", role: a.role, status: a.status, replaced_id: null } });
      }
    }
    if (q.assignmentId) name = found[0]?.p.name;
    const s = this.soldierList.find((x) => x.full_name === name);
    if (!s) throw new Error("העובד לא נמצא");
    const has_account = [...this.accounts.values()].includes(s.id);
    const code = has_account ? null : (await this.createSoldierInvites([s.id], 30))[0]?.code ?? null;
    this.demoMessaged.add(s.id);
    return {
      soldier_id: s.id,
      full_name: s.full_name,
      phone: s.phone ?? null,
      has_account,
      code,
      duties: found
        .sort((a, b) => a.row.starts_at.localeCompare(b.row.starts_at))
        .map(({ row, p }) => ({ assignment_id: p.id, task_name: row.task_name, role: p.role, starts_at: row.starts_at, ends_at: row.ends_at,
                               brief: row.task_name.includes("מטבח") ? "התייצבות באותו יום 07:30, חדר האוכל" : null, note: row.instructions ?? null })),
    };
  }

  async noAccountDuties(_cycleId: string): Promise<NoAccountRow[]> {
    await delay();
    const now = Date.now();
    const linked = new Set(this.accounts.values());
    const by = new Map<string, NoAccountRow>();
    for (const row of this.boardRows) {
      if (Date.parse(row.ends_at) <= now) continue;
      for (const p of this.peopleOf(row)) {
        const s = this.soldierList.find((x) => x.full_name === p.name);
        if (!s || linked.has(s.id) || p.status === "dropped") continue;
        const r = by.get(s.id) ?? { soldier_id: s.id, full_name: s.full_name, gaf_name: s.gaf_name, phone: s.phone ?? null, duties: 0, first_at: row.starts_at, sent: this.demoMessaged.has(s.id) };
        r.duties++;
        if (row.starts_at < r.first_at) r.first_at = row.starts_at;
        by.set(s.id, r);
      }
    }
    return [...by.values()].sort((a, b) => (a.gaf_name ?? "").localeCompare(b.gaf_name ?? "", "he") || a.full_name.localeCompare(b.full_name, "he"));
  }

  async myScores() {
    await delay();
    const me = this.mySoldier();
    const mine = this.soldierList.find((s) => s.id === me);
    return this.cycleList
      .filter((c) => c.status === "published" || c.status === "closed")
      .sort((a, b) => b.start_date.localeCompare(a.start_date))
      .map((c) => {
        const peers = this.soldierList.filter((s) => s.is_active && s.service_type === mine?.service_type);
        const pts = (id: string) =>
          this.draft.filter((a) => a.cycle_id === c.id && a.soldier_id === id && a.role === "performer" && a.status !== "draft").reduce((n, a) => n + a.normalized_points, 0);
        const mean = peers.length ? peers.reduce((n, s) => n + pts(s.id), 0) / peers.length : null;
        return {
          cycle_id: c.id, cycle_name: c.name, start_date: c.start_date, end_date: c.end_date,
          duties: this.draft.filter((a) => a.cycle_id === c.id && a.soldier_id === me && a.role === "performer" && a.status !== "draft").length,
          points: me ? pts(me) : 0, group_label: mine?.service_type === "career" ? "קבע" : "חובה", group_size: peers.length,
          group_mean: mean === null ? null : Math.round(mean * 100) / 100,
        };
      });
  }

  async unpublishCycle(cycleId: string) {
    await delay(300);
    const c = this.cycleList.find((x) => x.id === cycleId)!;
    if (c.status !== "published") throw new Error("המחזור לא במצב \"פורסם\"");
    Object.assign(c, { status: "review", published_at: null });
    const mine = this.draft.filter((a) => a.cycle_id === cycleId && (a.status === "assigned" || a.status === "reserve_idle"));
    mine.forEach((a) => (a.status = "draft"));
    return mine.length;
  }
}
