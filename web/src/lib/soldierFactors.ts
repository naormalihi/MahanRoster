import { addDaysIso, type Absence, type AbsenceType, type Exemption, type ExemptionType } from "./cycles";
import { activeLoadRole, careerSwitch, effectiveHomeNightly, effectiveParent, type SoldierDetail } from "./soldiers";

/**
 * What in a soldier's data steers the schedule for him, one line each – for the soldier dialog.
 * Only what applies is listed; the wording says what it does, not just what it is.
 */

export type FactorIcon = "away" | "night" | "relief" | "parent" | "shachar" | "range" | "holiday" | "service" | "newcomer";

export interface Factor {
  icon: FactorIcon;
  title: string;
  tag?: { text: string; tone: "warning" | "info" | "default" };
  effect: string;
}

export interface FactorInput {
  soldier: SoldierDetail;
  cycle: { start: string; end: string };
  /** days out of the unit not by choice, and the points credited for them (the last run) */
  creditDays: number;
  credit: number;
  exemptions: Exemption[];
  exemptionTypes: ExemptionType[];
  absences: Absence[];
  absenceTypes: AbsenceType[];
  taskName: (id: string) => string;
  /** his duty on a holiday or its eve, a year back to a year ahead */
  holiday?: { day: string; task_name: string } | null;
  /** the training period of a new soldier, in days (settings) */
  graceDays?: number;
  today: string;
}

/** 15.04 → "15.4" */
export const dm = (iso: string) => {
  const [, m, d] = iso.slice(0, 10).split("-");
  return `${Number(d)}.${Number(m)}`;
};
const span = (a: string, b: string) => (a.slice(0, 10) === b.slice(0, 10) ? dm(a) : `${dm(a)}–${dm(b)}`);
const overlaps = (a: string, b: string, c: { start: string; end: string }) => a.slice(0, 10) <= c.end && b.slice(0, 10) >= c.start;

export function soldierFactors(x: FactorInput): Factor[] {
  const s = x.soldier;
  const out: Factor[] = [];
  const typeOf = new Map(x.exemptionTypes.map((t) => [t.id, t]));
  const absName = new Map(x.absenceTypes.map((t) => [t.id, t.name]));
  const live = x.exemptions.filter((e) => e.soldier_id === s.id && e.status === "approved" && overlaps(e.start_date, e.end_date, x.cycle));
  const tash7Ex = live.filter((e) => typeOf.get(e.exemption_type_id)?.home_nightly);
  const otherEx = live.filter((e) => !typeOf.get(e.exemption_type_id)?.home_nightly);
  const abs = x.absences.filter((a) => a.soldier_id === s.id && a.status === "active" && overlaps(a.starts_at, a.ends_at, x.cycle));

  // away: full exemptions and absences (with the credit), partial exemptions by what they cover
  const away = [
    ...otherEx.filter((e) => e.kind === "full").map((e) => `${typeOf.get(e.exemption_type_id)?.name ?? "פטור"} ${span(e.start_date, e.end_date)}`),
    ...abs.map((a) => `${absName.get(a.absence_type_id) ?? "היעדרות"} ${span(a.starts_at, a.ends_at)}`),
  ];
  // out of the unit for part of the cycle (release, enlistment, entering career): information, not a problem
  const days = (a: string, b: string) => Math.round((Date.parse(b) - Date.parse(a)) / 86_400_000);
  // (entering career mid-cycle has a line of its own below)
  const outside: string[] = [];
  if (s.release_date && s.release_date >= x.cycle.start && s.release_date < x.cycle.end)
    outside.push(`משתחרר ${dm(s.release_date)} – ${days(s.release_date, x.cycle.end)} ימים אחריו`);
  if (s.enlistment_date && s.enlistment_date > x.cycle.start && s.enlistment_date <= x.cycle.end)
    outside.push(`מתגייס ${dm(s.enlistment_date)} – ${days(x.cycle.start, s.enlistment_date)} ימים לפניו`);
  if (away.length) {
    out.push({
      icon: "away",
      title: "היעדרות ופטור במחזור",
      effect: `${away.join(" · ")} – לא משובץ בימים האלה.`,
    });
  }
  const outsideItem: Factor | null =
    outside.length
      ? {
          icon: "service",
          title: "מחוץ ליחידה בחלק מהמחזור",
          effect: `${outside.join(" · ")}.`,
        }
      : null;
  // the availability credit – its own line, so it is not read as given for the absences above
  if (x.creditDays > 0)
    out.push({
      icon: "service",
      title: "זיכוי על ימים שלא מבחירה",
      tag: { text: `${x.creditDays} ימים`, tone: "default" },
      effect: `קיבל זיכוי של ${x.credit.toFixed(1)} נקודות (העומס היומי הממוצע בקבוצה) על ${x.creditDays} ימים שלא היה זמין שלא מבחירה: מחלה, קורס, פטור מלא, לפני תחילת ההעסקה או אחרי סיום ההעסקה, או החלק של המחזור שלפני המעבר לקבע / אחריו. היעדרויות אחרות – מבחן, חופשה, יציאה לחו"ל – לא מזכות.`,
    });
  for (const e of otherEx.filter((e) => e.kind === "partial")) {
    const what = [
      e.restricted_hours ? `בשעות ${e.restricted_hours}` : "",
      e.excluded_task_type_ids?.length ? `מ${e.excluded_task_type_ids.map(x.taskName).join(", ")}` : "",
    ].filter(Boolean);
    out.push({
      icon: "away",
      title: `${typeOf.get(e.exemption_type_id)?.name ?? "פטור חלקי"} ${span(e.start_date, e.end_date)}`,
      tag: { text: "חלקי", tone: "info" },
      effect: `פטור ${what.join(" ") || "חלקי"} – בשאר הזמן והמשימות משובץ כרגיל.`,
    });
  }

  // nights at home
  const t7From = s.tash_level === 7 ? "לינה בבית" : effectiveHomeNightly(s, x.cycle.start) ? (s.home_nightly_override != null ? "סימון ידני" : "מקובץ כוח האדם") : null;
  if (t7From || tash7Ex.length) {
    const src = t7From ?? `לפי פטור ${tash7Ex.map((e) => span(e.start_date, e.end_date)).join(", ")}`;
    out.push({
      icon: "night",
      title: `לינה בבית – ${src}`,
      tag: tash7Ex.length && !t7From ? { text: "חלק מהמחזור", tone: "warning" } : undefined,
      effect: "בבית כל לילה – לא משובץ למשימות שכוללות שעות לילה, חוץ ממשימות שמסומנות \"מתאימה ללינה בבית\".",
    });
  } else if (s.tash_level) {
    out.push({
      icon: "night",
      title: `מגבלת לינה ${s.tash_level}`,
      effect: `${s.tash_level} לילות בבית בשבוע – עד ${7 - s.tash_level} לילות בארגון בשבוע (ראשון–שבת). משימות "מתאימה ללינה בבית" לא נספרות.`,
    });
  }

  // relief role
  const role = activeLoadRole(s, x.cycle.start);
  if (role) {
    out.push({
      icon: "relief",
      title: `הקלה: ${role.name} ×${role.factor}`,
      tag: role.valid_to && role.valid_to < x.cycle.end ? { text: `עד ${dm(role.valid_to)}`, tone: "warning" } : undefined,
      effect: `מקבל בערך ${Math.round(role.factor * 100)}% מהעומס של עובד רגיל – הניקוד שלו מחולק ב-${role.factor}.`,
    });
  }

  if (effectiveParent(s, x.cycle.start)) out.push({ icon: "parent", title: "הורה", effect: "פתוחות לו גם משימות מזכות (שמיועדות למשרתי הורה ולבעלי פטור מזכה)." });
  if (s.is_shachar && s.service_type === "mandatory")
    out.push({ icon: "shachar", title: "שח\"ר", effect: "משובץ רק למשימות שמסומנות \"גם לשח\"ר\" או \"רק לשח\"ר\"." });

  // new soldier: no duties during his training period
  if (s.unit_join_date && x.graceDays) {
    const last = addDaysIso(s.unit_join_date, x.graceDays - 1);
    if (last >= x.cycle.start) {
      const opening = s.opening_score != null ? ` נכנס עם ניקוד פתיחה ${Number(s.opening_score).toFixed(1)} – ממוצע הקבוצה שלו.` : "";
      out.push({
        icon: "newcomer",
        title: `עובד חדש – בהכשרה עד ${dm(last)}`,
        tag: { text: "חוסם", tone: "warning" },
        effect: `לא משובץ למשימות עד ${dm(last)}.${opening}`,
      });
    }
  }

  // חובה ↔ קבע: the earlier service's points don't carry over
  if (s.service_switch_at && s.service_switch_at === x.cycle.start && s.service_switch_score != null) {
    const to = s.service_switch_to === "career" ? "קבע" : "חובה";
    out.push({
      icon: "service",
      title: `עבר ל${to} – ניקוד הותאם`,
      tag: { text: "ניקוד", tone: "info" },
      effect: `הניקוד מה${to === "קבע" ? "חובה" : "קבע"} לא נספר מול ה${to}. הניקוד הקודם שלו הוא ממוצע ה${to} בקבוצה שלו: ${Number(s.service_switch_score).toFixed(1)}.${
        s.service_switch_drops_correction ? ` ניקוד הפתיחה שהוזן למחזור הזה (מה${to === "קבע" ? "חובה" : "קבע"}) לא נספר.` : ""
      }`,
    });
  }

  // weapon range (2.89): never blocks – an expired one only means he is asked to complete a range
  if (!s.range_valid_until) {
    // nothing to show
  } else if (s.range_valid_until < x.cycle.start) {
    out.push({
      icon: "range",
      title: `מטווח פג ב-${dm(s.range_valid_until)}`,
      tag: { text: "לא חוסם", tone: "warning" },
      effect: "משובץ כרגיל, גם למשימות שדורשות נשק – ומתבקש להשלים מטווח בהקדם.",
    });
  } else if (s.range_valid_until < x.cycle.end) {
    out.push({
      icon: "range",
      title: `מטווח בתוקף עד ${dm(s.range_valid_until)}`,
      tag: { text: "פג במחזור", tone: "warning" },
      effect: `גם אחרי ${dm(s.range_valid_until)} משובץ כרגיל למשימות שדורשות נשק – ומתבקש להשלים מטווח.`,
    });
  }

  if (x.holiday) {
    const done = x.holiday.day <= x.today;
    out.push({
      icon: "holiday",
      title: "ערב חג",
      tag: { text: done ? "ביצע" : "משובץ", tone: "info" },
      effect: `${x.holiday.task_name}, ${dm(x.holiday.day)} – בערב חג נוסף יועדפו אחרים, עד שנה מהתאריך.`,
    });
  }

  // service dates inside the cycle

  if (outsideItem) out.push(outsideItem);
  const sw = s.with_career ? null : careerSwitch(s.career_start_date, x.cycle.start, x.cycle.end);
  if (sw && s.career_start_date)
    out.push({
      icon: "service",
      title: `מעבר לקבע ${dm(s.career_start_date)}`,
      effect:
        sw.service === "career"
          ? "רוב המחזור בקבע: במחזור הזה נחשב קבע, ומשובץ רק למשימות קבע מתאריך הכניסה לקבע. לפניו – לא זמין."
          : "רוב המחזור בחובה: במחזור הזה נחשב חובה, ומשובץ רק למשימות חובה עד יום לפני הכניסה לקבע. מהתאריך – לא זמין.",
    });

  return out;
}
