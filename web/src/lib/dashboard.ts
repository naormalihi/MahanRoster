/** Version 2.0, stage 2.6: the unit commander's dashboard. */

export interface UnitDashboard {
  cycle: {
    id: string;
    name: string;
    start_date: string;
    end_date: string;
  } | null;
  planning: { name: string; status: string; deadline: string | null } | null;
  by_gaf: {
    gaf: string;
    gaf_id?: string;
    soldiers: number;
    duties: number;
    points: number;
  }[];
  by_population: {
    population: "mandatory" | "career";
    soldiers: number;
    mean: number;
    min: number;
    max: number;
    without: number;
  }[];
  requests: { pending: number; urgent: number; by_soldiers: number };
  accounts: { soldiers: number; with_account: number };
  settings_changes: {
    at: string;
    action: string;
    entity: string;
    name: string | null;
    by: string | null;
  }[];
}

/** the managers' tiles: the cycle we're in, else the next one */
export interface UnitKpis {
  active: number;
  mandatory: number;
  career: number;
  range_expired: number;
  range_soon: number;
  in_training: number;
  /** accounts (not locked), and who opened the app in the last 7 / 30 days */
  users: number;
  users_7d: number;
  users_30d: number;
  /** the app open on a screen in the last 5 minutes (3.5.4) */
  users_online?: number;
  new_in_cycle: number | null;
  to_career: number | null;
  cycle?: {
    id: string;
    name: string;
    start_date: string;
    end_date: string;
    published: boolean;
    status: string;
  };
  exemptions_approved?: number;
  exemptions_pending?: number;
  /** "אחר" absences over 7 days waiting for approval (2.91) */
  absences_pending?: number;
  /** pending in the tiles' cycle: urgent, and sent by the employees themselves */
  exemptions_urgent?: number;
  exemptions_by_soldiers?: number;
  callups_reserve?: number;
  callups_special?: number;
  manual_changes?: number;
  swaps?: number;
  /** 3.5.3: swap requests of the cycle still waiting for the other employee, and turned down or cancelled */
  swaps_open?: number;
  /** 3.11.0: agreed by both, waiting for אחראי השיבוצים */
  swaps_waiting?: number;
  swaps_closed?: number;
  /** 3.9.0: duties employees tried to swap and did not manage */
  swap_tries?: number;
  /** 3.5.3: duties added after the cycle was published – of them, surprise and special call-ups */
  added?: number;
  added_surprise?: number;
  added_special?: number;
  /** 3.5.10: coming duties of the cycle without "ראיתי" – performers, how many people, in 72 hours; reserves apart */
  unacked?: number;
  unacked_soldiers?: number;
  unacked_72h?: number;
  unacked_reserves?: number;
}

export const ENTITY_LABEL: Record<string, string> = {
  settings: "הגדרות",
  task_types: "סוג משימה",
  score_multipliers: "מקדם ניקוד",
  exemption_types: "סוג פטור",
  absence_types: "סוג היעדרות",
  load_roles: "תפקיד הקלה",
  ranks: "דרגה",
  duty_categories: "קטגוריית משימה",
  populations: "אוכלוסייה",
  day_types: "סוג יום",
  calendar_days: "לוח חגים",
  exemption_type_duties: "פטור ← משימות",
};

export const ACTION_LABEL: Record<string, string> = {
  insert: "נוסף",
  update: "עודכן",
  delete: "נמחק",
};

/** Points per soldier of a gaf – the load compared across gafs. */
export const perSoldier = (g: { soldiers: number; points: number }) =>
  g.soldiers ? g.points / g.soldiers : 0;

export type SettingsChange = UnitDashboard["settings_changes"][number];

/** Changes in a row that read the same (same day, what, by whom) shown once, with how many times. */
export function collapseRepeats(
  list: SettingsChange[],
): (SettingsChange & { times: number })[] {
  const out: (SettingsChange & { times: number })[] = [];
  for (const c of list) {
    const last = out[out.length - 1];
    if (
      last &&
      last.at.slice(0, 10) === c.at.slice(0, 10) &&
      last.action === c.action &&
      last.entity === c.entity &&
      last.name === c.name &&
      last.by === c.by
    )
      last.times++;
    else out.push({ ...c, times: 1 });
  }
  return out;
}
