/** Scheduling runs (schedule_jobs) as the "שיבוץ" screen shows them. */

export type JobStatus = "queued" | "running" | "done" | "failed";

export interface UnfilledOut {
  slot_id: string;
  role: "performer" | "reserve";
  missing: number;
  eligible_count: number;
  reasons: Record<string, number>;
}

export interface PoolStats {
  population: string;
  soldiers: number;
  mean_before: number;
  mean_after: number;
  min_after: number;
  max_after: number;
  stdev_after: number;
  max_weekends: number;
  max_reserves: number;
}

export interface ScheduleJob {
  id: string;
  status: JobStatus;
  kind: "full" | "stability" | "update" | "simulation" | "repair";
  progress: number;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
  error: string | null;
  params: {
    dispatch?: "sent" | "no_token" | "unavailable";
    run_url?: string | null;
    dispatched_at?: string;
    /** while running: duties staffed so far of all, and the month being solved */
    staffed?: number;
    slots?: number;
    month?: number;
    months?: number;
    /** searching for a first solution of the month, or improving the balance of one already found */
    /** floor / balance: the last stage over the whole cycle (2.99) */
    phase?: "searching" | "improving" | "polishing" | "floor" | "balance";
    /** a full run's attempts (2.94): which one, of how many, and the best so far in words */
    attempt?: number;
    attempts?: number;
    best?: string | null;
  };
  result_status: string | null;
  wall_time: number | null;
  unfilled: UnfilledOut[] | null;
  warnings: string[] | null;
  /** the run kept the draft, and its own best is at hand to take anyway (2.96.1): its status */
  alternative?: string | null;
  /** on a failed run: which rule blocks, in words (from the engine's diagnosis) */
  diagnosis?: string | null;
  pools: PoolStats[] | null;
}

export const JOB_STATUS_LABEL: Record<JobStatus, string> = {
  queued: "ממתין להפעלה",
  running: "רץ",
  done: "הסתיים",
  failed: "נכשל",
};

export const POOL_LABEL: Record<string, string> = { mandatory: "חובה", career: "קבע" };

/** A fairness group's name: its population and the duty categories its soldiers share. */
export function poolNames(snapshot: { fairness_group?: string | null; fairness_label?: string | null; balance_population: string }[]) {
  const names = new Map<string, string>();
  for (const s of snapshot) {
    const key = s.fairness_group || s.balance_population;
    if (!names.has(key)) names.set(key, [POOL_LABEL[s.balance_population] ?? s.balance_population, s.fairness_label].filter(Boolean).join(" · "));
  }
  return names;
}

/** What to show for a pool key; never a raw id. */
export const poolName = (names: Map<string, string>, key: string) =>
  names.get(key) ?? POOL_LABEL[key] ?? POOL_LABEL[key.split(":")[0]] ?? key;

export const isActive = (j: Pick<ScheduleJob, "status">) => j.status === "queued" || j.status === "running";

/** Seconds since a timestamp, for "waiting 2:15". */
export const elapsed = (fromIso: string, now = Date.now()) => Math.max(0, Math.round((now - Date.parse(fromIso)) / 1000));

export const mmss = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;

/** A queued job nobody picked up for a while: the start request probably did not reach GitHub. */
export const looksStuck = (j: ScheduleJob, now = Date.now()) => j.status === "queued" && elapsed(j.created_at, now) > 120;

/** The most common reasons, "label (count)", for an unfilled slot. */
export function topReasons(reasons: Record<string, number>, labels: Record<string, string>, n = 3): string {
  return Object.entries(reasons)
    .sort((a, b) => b[1] - a[1])
    .slice(0, n)
    .map(([k, c]) => `${labels[k] ?? k} (${c})`)
    .join(" · ");
}


const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const FIXED_BREAKS = new RegExp(`^שיבוץ קבוע במשבצת (${UUID}) (?:לעובד|לחייל) (${UUID}) מפר: (.+)$`);
const FIXED_UNKNOWN = new RegExp(`^שיבוץ קבוע במשבצת (${UUID}) (?:לעובד|לחייל) לא מוכר (${UUID}) – הושמט$`);
const PENALTY_CLASH = new RegExp(`^משבצת קנס (${UUID}) מתנגשת אצל (${UUID}): (.+)$`);

/**
 * An engine warning in words: the duty and its date instead of a slot id, the soldier's name
 * instead of an id, and the rule in Hebrew instead of its code. Unknown formats pass through.
 */
export function warningText(
  w: string,
  slot: (id: string) => string,
  soldier: (id: string) => string,
  reasons: Record<string, string>,
  isSlot: (id: string) => boolean = () => false,
): string {
  const rules = (codes: string) => codes.split(/,\s*/).map((c) => reasons[c] ?? c).join("; ");
  let m = w.match(FIXED_BREAKS);
  if (m) return `שיבוץ ידני/מפורסם: ${soldier(m[2])} ב${slot(m[1])} – לא עומד בכלל: ${rules(m[3])}. השיבוץ נשאר; כדאי לבדוק.`;
  m = w.match(FIXED_UNKNOWN);
  if (m) return `שיבוץ ב${slot(m[1])} לעובד שכבר לא ברשימה – לא נכלל בהרצה.`;
  m = w.match(PENALTY_CLASH);
  if (m) return `משבצת קנס ב${slot(m[1])} של ${soldier(m[2])} מתנגשת: ${rules(m[3])}.`;
  // anything else (the independent check's findings among them): ids become duties and names
  return w
    .replace(/^verifier:\s*/, "")
    .replace(/\((performer|reserve)\)/g, (_, r) => (r === "performer" ? "(מבצע)" : "(עתודה)"))
    .replace(new RegExp(UUID, "g"), (id) => (isSlot(id) ? slot(id) : soldier(id)));
}

/** A failed run's error in words: the engine statuses become an explanation. */
export function jobErrorText(error: string | null | undefined, diagnosis?: string | null): string {
  const e = (error ?? "").trim();
  if (diagnosis) return `המנוע לא מצא שיבוץ שעומד בכל הכללים. ${diagnosis}`;
  if (/INFEASIBLE/.test(e))
    return "המנוע לא מצא שיבוץ שעומד בכל הכללים הקשיחים. בדרך כלל זה שיבוץ קבוע שמתנגש בכלל (חפיפה, תקרה חודשית, עתודה ממסגרת אחרת) – בדוק את השיבוצים שתוקנו ידנית והרץ שוב.";
  if (/MODEL_INVALID/.test(e)) return "הבדיקה העצמאית מצאה הפרה של כלל קשיח בתוצאה, ולכן היא לא נשמרה.";
  if (/UNKNOWN/.test(e)) return "המנוע לא הספיק למצוא פתרון בזמן שהוקצב. נסה להריץ שוב.";
  return e;
}

/**
 * How long a run of this kind took before (the last 5 finished ones), in seconds – null with no history.
 * "full" and "stability" are both a run from scratch.
 */
export function typicalRunSeconds(jobs: ScheduleJob[], kind: ScheduleJob["kind"]): number | null {
  const same = (k: ScheduleJob["kind"]) => (kind === "update" ? k === "update" : k === "full" || k === "stability");
  const secs = jobs
    .filter((j) => j.status === "done" && same(j.kind) && j.started_at && j.finished_at)
    .sort((a, b) => b.finished_at!.localeCompare(a.finished_at!))
    .slice(0, 5)
    .map((j) => (Date.parse(j.finished_at!) - Date.parse(j.started_at!)) / 1000)
    .filter((s) => s > 0);
  return secs.length ? secs.reduce((t, s) => t + s, 0) / secs.length : null;
}

/** "כ-3 דקות" / "פחות מדקה" */
export function aboutMinutes(seconds: number): string {
  const m = Math.round(seconds / 60);
  return m < 1 ? "פחות מדקה" : m === 1 ? "כדקה" : `כ-${m} דקות`;
}

/** "תיקון בלי ביטול פרסום" (3.6.4): one assignment that no longer holds, and who would take it (null: nobody found). */
export interface RepairRow {
  slot_id: string;
  starts_at: string;
  ends_at: string;
  task_name: string;
  role: string;
  old_assignment: string;
  old_soldier: string;
  old_name: string;
  new_assignment: string | null;
  new_soldier: string | null;
  new_name: string | null;
}
