import type { UnitKpis } from "./dashboard";
import type { NaatBoard, NaatInput } from "./naat";
import type {
  FrameRotaInput,
  FrameRotasAdmin,
  FrameRotaStatus,
  MyFrameRota,
} from "./frameRota";
import type { MyCycle, MyProfile, StaffFixRequest } from "./profile";
import type { MyRange, PlannedRange, PlannedRangeInput } from "./range";
import type { Inversion } from "./fairness";
import type { AnomalyFloor, HolidayRepeat, InvalidAssignment } from "./draftChecks";
import type { PotentialWhy } from "./potential";
import type { FeedbackDraft, FeedbackItem, FeedbackStatus } from "./feedback";
import type { FrameworkSelection } from "./frameworks";
import type { AddSoldierResult, AddSoldierRow } from "./addSoldier";
import type { DutyMessage } from "./dutyMessage";
import type { ContactEntry, MyContact } from "./contacts";
import { clearOffline, isOfflineError, OfflineError } from "./offline";
import type { MySwap, SwapAttemptKind, SwapAttemptRow, SwapLogRow, SwapOptions } from "./swaps";
import type { ScoringRules } from "./scoringRules";
import type { AppNotification } from "./notifications";
import type { UnitDashboard } from "./dashboard";
import type {
  InputOptions,
  MyDuty,
  MyRequests,
  MyScore,
  SoldierAccount,
  UnackedDuty,
} from "./me";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import type {
  Api,
  ApplyResult,
  BoardRow,
  AnnualLast,
  AnnualRepeat,
  HolidayDuty,
  Me,
  MfaState,
  NamedRef,
  NoAccountRow,
  RankItem,
  Role,
  ScoreCorrection,
  SlotPeople,
  HealthRow,
} from "./api";
import { usernameToEmail } from "./api";
import {
  SCORING_KEYS,
  type CalendarDay,
  type DayTypeRef,
  type Population,
  type ScoreMultiplier,
  type ScoreMultiplierInput,
  type ScoringSettings,
  type TaskType,
  type TaskTypeInput,
} from "./catalog";
import {
  absenceSpan,
  localMidnight,
  addDaysIso,
  type Absence,
  type AbsenceInput,
  type AbsenceType,
  type Cycle,
  type CycleInput,
  type DateBlock,
  type DateBlockInput,
  type Exemption,
  type ExemptionDecision,
  type ExemptionInput,
  type ExemptionUpdate,
  type ExemptionType,
  type StageState,
} from "./cycles";
import type {
  Alias,
  NewSlot,
  RankRef,
  SlotDraft,
  SlotRow,
} from "./baseSchedule";
import type { AppUser, CreatableRole } from "./users";
import type { Candidate, DraftAssignment, Role as DraftRole } from "./draft";
import type { ScheduleJob } from "./schedule";
import type {
  DailyAvailability,
  PotentialCell,
  SnapshotSoldier,
} from "./potential";
import type { ExistingSoldier, RosterPlan, SoldierRecord } from "./roster";
import type {
  LoadRoleRef,
  SoldierDetail,
  SoldierLoadRole,
  SoldierPatch,
} from "./soldiers";
import { setSignInNotice } from "./signInNotice";

/** The server's "permission denied" (a reader reaching a staff action), in words. */
export const READ_ONLY_TEXT = "צפייה בלבד – הפעולה הזו שמורה לאחראי השיבוצים.";
const errorText = (m: string) =>
  /permission denied/i.test(m) ? READ_ONLY_TEXT : m;

function check<T>(res: {
  data: T;
  error: { message: string } | null;
}): NonNullable<T> {
  if (res.error) throw new Error(errorText(res.error.message));
  if (res.data === null || res.data === undefined)
    throw new Error("no data returned");
  return res.data as NonNullable<T>;
}

/** For calls whose answer is not used (a function that returns nothing): only the error counts. */
function run(res: { error: { message: string } | null }): void {
  if (res.error) throw new Error(errorText(res.error.message));
}

/** For queries where "no row" is a valid answer (maybeSingle). */
function maybe<T>(res: { data: T; error: { message: string } | null }): T {
  if (res.error) throw new Error(errorText(res.error.message));
  return res.data;
}

/**
 * The API returns at most 1,000 rows per request (Supabase's "max rows"), and a longer answer is
 * cut without an error. Reads that can pass that are taken page by page; each needs a stable order.
 */
export const PAGE_SIZE = 1000;
export async function allPages<T>(
  page: (
    from: number,
    to: number,
  ) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>,
): Promise<T[]> {
  const out: T[] = [];
  for (let from = 0; ; from += PAGE_SIZE) {
    const rows = check(await page(from, from + PAGE_SIZE - 1)) as T[];
    out.push(...rows);
    if (rows.length < PAGE_SIZE) return out;
  }
}

/** Why an account may not use the system now (my_access: service ended, locked), or null. */
function blockedReason(access: string | null): string | null {
  if (access === "released") return "השירות שלך הסתיים, ולכן אין אפשרות להתחבר. אם זו טעות – פנה לאחראי השיבוצים.";
  if (access === "locked") return "החשבון נעול. לפתיחה – פנה לאחראי השיבוצים.";
  return null;
}

export class SupabaseApi implements Api {
  readonly demo = false;
  private sb: SupabaseClient;

  constructor(url: string, anonKey: string) {
    this.sb = createClient(url, anonKey, {
      auth: { persistSession: true, autoRefreshToken: true },
    });
  }


  async signIn(username: string, password: string) {
    const { error } = await this.sb.auth.signInWithPassword({
      email: usernameToEmail(username),
      password,
    });
    if (error)
      throw new Error(
        error.status === 400 ? "שם משתמש או סיסמה שגויים" : error.message,
      );
    const blocked = await this.accessBlocked();
    if (blocked) {
      await this.sb.auth.signOut();
      throw new Error(blocked);
    }
    // the sign-in stamp: my_boot(), on the load that follows (3.5.5)
  }

  /** Why this account may not use the system now (service ended, locked), or null. */
  private async accessBlocked(): Promise<string | null> {
    const { data, error } = await this.sb.rpc("my_access");
    if (error) return null; // the database answers for itself anyway
    return blockedReason(data as string | null);
  }

  async signOut() {
    await this.sb.auth.signOut();
  }

  async me(): Promise<Me | null> {
    // the session kept on the device (renewed by itself when its token ran out) – no trip to the
    // auth server; the database checks the token on the call below anyway (3.5.5)
    const { data: sess, error: sessError } = await this.sb.auth.getSession();
    if (!sess.session) {
      // no reception: not "signed out" – the caller may show the copy kept on the device
      if (sessError && isOfflineError(sessError)) throw new OfflineError();
      return null;
    }
    const uid = sess.session.user.id;
    // everything the frame needs, in one call: the account, access, roles, "צפייה כעובד" – and it
    // stamps "active users" and "מחוברים עכשיו" (before 3.5.5: five calls one after another)
    const { data, error } = await this.sb.rpc("my_boot");
    if (error) {
      if (isOfflineError(error)) throw new OfflineError();
      return null;
    }
    const boot = data as {
      username: string;
      must_change_password: boolean;
      ui_theme: Me["uiTheme"];
      request_alerts: boolean | null;
      access: "released" | "locked" | null;
      roles: Role[];
      view_as: {
        soldier_id: string;
        name: string;
        until: string;
        commander?: boolean;
        username?: string | null;
        last_login?: string | null;
        push_devices?: number;
      } | null;
    } | null;
    if (!boot) return null;
    // a session opened before his service ended: out, with the reason on the sign-in screen
    const blocked = blockedReason(boot.access);
    if (blocked) {
      await this.sb.auth.signOut();
      clearOffline(); // his duties kept on the device go with him
      setSignInNotice(blocked);
      return null;
    }
    const active = boot.roles;
    const base = {
      userId: uid,
      username: boot.username,
      roles: active,
      mustChangePassword: boot.must_change_password,
      uiTheme: boot.ui_theme,
      requestAlerts: boot.request_alerts ?? true,
    };
    // viewing the app as one employee (staff, or a gaf commander for his people): his screens only
    const v = boot.view_as;
    if (v && active.some((r) => r === "coordinator" || r === "deputy" || r === "gaf_commander"))
      // a gaf commander viewed: his menu and his "נתוני המסגרת" too (2.71.1)
      return {
        ...base,
        roles: (v.commander ? ["soldier", "gaf_commander"] : ["soldier"]) as Role[],
        viewAs: {
          soldierId: v.soldier_id,
          name: v.name,
          until: v.until,
          username: v.username ?? null,
          lastLogin: v.last_login ?? null,
          pushDevices: v.push_devices ?? 0,
        },
      };
    return base;
  }

  async mfaState(): Promise<MfaState> {
    // the assurance level is read from the session on the device; the factor list (a trip to the
    // auth server) only when a code is about to be asked for (3.5.5)
    const aal = check(await this.sb.auth.mfa.getAuthenticatorAssuranceLevel());
    const hasFactor = aal.nextLevel === "aal2";
    if (!hasFactor) return { needsVerify: false, needsEnroll: true };
    if (aal.currentLevel === "aal2") return { needsVerify: false, needsEnroll: false };
    const factors = check(await this.sb.auth.mfa.listFactors());
    const totp = factors.totp.find((f) => f.status === "verified");
    return { needsVerify: !!totp, needsEnroll: !totp, factorId: totp?.id };
  }


  async mfaEnroll() {
    // Drop half-finished enrolments first, so a reload does not pile them up.
    const factors = check(await this.sb.auth.mfa.listFactors());
    for (const f of factors.all.filter((f) => f.status === "unverified"))
      await this.sb.auth.mfa.unenroll({ factorId: f.id });
    const data = check(
      await this.sb.auth.mfa.enroll({
        factorType: "totp",
        friendlyName: "MahanRoster",
      }),
    );
    return {
      factorId: data.id,
      qrSvg: data.totp.qr_code,
      secret: data.totp.secret,
    };
  }

  async mfaVerify(factorId: string, code: string) {
    const { error } = await this.sb.auth.mfa.challengeAndVerify({
      factorId,
      code,
    });
    if (error) throw new Error("הקוד שגוי או שפג תוקפו");
  }

  async renameMe(username: string, password: string | null) {
    run(
      await this.sb.rpc("rename_me", {
        p_username: username,
        p_password: password,
      }),
    );
  }

  async unitKpis(mine = false): Promise<UnitKpis> {
    return check(await this.sb.rpc("unit_kpis", { p_mine: mine })) as UnitKpis;
  }

  async dashboardIds(key: string, mine = false): Promise<string[]> {
    return (
      (check(
        await this.sb.rpc("dashboard_ids", { p_key: key, p_mine: mine }),
      ) as string[]) ?? []
    );
  }

  async sendTestNotification() {
    maybe(await this.sb.rpc("send_test_notification"));
  }

  async changePassword(newPassword: string) {
    const { error } = await this.sb.auth.updateUser({ password: newPassword });
    if (error) throw new Error(error.message);
    maybe(await this.sb.rpc("password_changed"));
  }

  async nextPublished(fromIso: string) {
    const row = maybe(
      await this.sb
        .from("published_board")
        .select("starts_at")
        .gte("starts_at", fromIso)
        .order("starts_at")
        .limit(1)
        .maybeSingle(),
    ) as { starts_at: string } | null;
    return row?.starts_at ?? null;
  }

  async systemHealth(version: string) {
    return (check(await this.sb.rpc("system_health", { p_version: version })) ?? []) as HealthRow[];
  }

  async markClientErrorsSeen() {
    return (check(await this.sb.rpc("mark_client_errors_seen")) ?? 0) as number;
  }

  async reportClientError(message: string, page: string, role: string, version: string) {
    await this.sb.rpc("report_client_error", { p_message: message, p_page: page, p_role: role, p_version: version });
  }

  async myTeam(): Promise<string[]> {
    // in "צפייה כעובד" – the viewed employee's team (3.5.9)
    const { data, error } = await this.sb.rpc("my_board_team");
    if (error) throw new Error(error.message);
    return (data as string[] | null) ?? [];
  }

  async saveMyTeam(names: string[]): Promise<void> {
    const { data } = await this.sb.auth.getUser();
    const { error } = await this.sb
      .from("board_teams")
      .upsert({ user_id: data.user?.id, names, updated_at: new Date().toISOString() }, { onConflict: "user_id" });
    if (error) throw new Error(error.message);
  }

  async board(fromIso: string, toIso: string): Promise<BoardRow[]> {
    return allPages<BoardRow>((from, to) =>
      this.sb
        .from("published_board")
        .select("*")
        .gte("starts_at", fromIso)
        .lt("starts_at", toIso)
        .order("starts_at")
        .order("slot_id")
        .range(from, to),
    );
  }

  async soldiers(): Promise<ExistingSoldier[]> {
    const rows = check(
      await this.sb
        .from("soldiers")
        .select(
          "id, soldier_key, full_name, service_type, gender, enlistment_date, release_date, career_start_date, unit_join_date, range_valid_until, range_self_updated_at, parent_status, home_nightly, tash_level, phone, is_active, gaf:org_units!soldiers_gaf_id_fkey(name), rank:ranks!soldiers_computed_rank_id_fkey(name, balance_with_career)",
        ),
    ) as unknown as (Omit<ExistingSoldier, "gaf_name" | "rank_name"> & {
      gaf: { name: string };
      rank: { name: string; balance_with_career: boolean } | null;
    })[];
    const full = rows.map(({ gaf, rank, ...s }) => ({
      ...s,
      tash_level: s.tash_level ?? 0,
      gaf_name: gaf.name,
      rank_name: rank?.name ?? "",
      with_career: !!rank?.balance_with_career,
    }));
    // a gaf commander reads the details of his own gaf only; everyone else comes by name
    // (draft, board, potential), with no personal details
    const seen = new Set(full.map((s) => s.id));
    const dir = check(await this.sb.rpc("soldier_directory")) as {
      id: string;
      full_name: string;
      service_type: string;
      gender: string;
      is_active: boolean;
      gaf_name: string | null;
      rank_name: string | null;
    }[];
    const others = dir
      .filter((d) => !seen.has(d.id))
      .map(
        (d) =>
          ({
            id: d.id,
            soldier_key: "",
            full_name: d.full_name,
            service_type: d.service_type,
            gender: d.gender,
            is_active: d.is_active,
            gaf_name: d.gaf_name ?? "",
            rank_name: d.rank_name ?? "",
            enlistment_date: null,
            release_date: null,
            career_start_date: null,
            range_valid_until: null,
            parent_status: false,
            home_nightly: false,
            tash_level: 0,
            phone: null,
          }) as unknown as ExistingSoldier,
      );
    return [...full, ...others];
  }

  async gafim(): Promise<NamedRef[]> {
    return check(
      await this.sb
        .from("org_units")
        .select("id, name")
        .eq("kind", "gaf")
        .is("active_to", null)
        .order("name"),
    );
  }

  async setMyTheme(choice: "auto" | "light" | "dark"): Promise<void> {
    run(await this.sb.rpc("set_my_theme", { p_theme: choice }));
  }

  async setMyRequestAlerts(on: boolean): Promise<void> {
    run(await this.sb.rpc("set_my_request_alerts", { p_on: on }));
  }

  async myContacts(): Promise<MyContact[]> {
    return check(await this.sb.rpc("my_contacts")) as MyContact[];
  }

  async soldierContactsList(): Promise<ContactEntry[]> {
    return check(await this.sb.rpc("soldier_contacts_list")) as ContactEntry[];
  }

  async setSoldierContacts(
    list: { user_id: string; display_name: string; phone: string | null }[],
  ) {
    run(await this.sb.rpc("set_soldier_contacts", { p: list }));
  }

  async submitFeedback(d: FeedbackDraft): Promise<void> {
    check(
      await this.sb.rpc("submit_feedback", {
        p_kind: d.kind,
        p_body: d.body,
        p_anonymous: d.anonymous,
        p_screen: d.screen,
        p_version: d.version,
        p_device: d.device,
      }),
    );
  }

  async feedbackList(): Promise<FeedbackItem[]> {
    return check(
      await this.sb.rpc("feedback_list", { p_status: null }),
    ) as FeedbackItem[];
  }

  async feedbackNewCount(): Promise<number> {
    return Number(check(await this.sb.rpc("feedback_new_count")) ?? 0);
  }

  async updateFeedback(
    id: string,
    status: FeedbackStatus,
    note: string | null,
    reply: string | null,
  ): Promise<void> {
    run(
      await this.sb.rpc("update_feedback", {
        p_id: id,
        p_status: status,
        p_note: note,
        p_reply: reply,
      }),
    );
  }

  async ranks(): Promise<RankItem[]> {
    return check(
      await this.sb
        .from("ranks")
        .select("id, name, aliases, in_duties")
        .order("sort_order"),
    );
  }

  async unitKeyCheck() {
    const row = maybe(
      await this.sb
        .from("settings")
        .select("value")
        .eq("key", "unit_key_check")
        .maybeSingle(),
    );
    return (row?.value as string | null) ?? null;
  }

  async setUnitKeyCheck(value: string) {
    maybe(
      await this.sb.from("settings").upsert({ key: "unit_key_check", value }),
    );
  }

  async rosterFrameworks(): Promise<FrameworkSelection | null> {
    const row = maybe(
      await this.sb
        .from("settings")
        .select("value")
        .eq("key", "roster_frameworks")
        .maybeSingle(),
    );
    return (row?.value as FrameworkSelection | null) ?? null;
  }

  async setRosterFrameworks(sel: FrameworkSelection) {
    maybe(
      await this.sb
        .from("settings")
        .upsert({ key: "roster_frameworks", value: sel }),
    );
  }

  async rekeySoldiers(
    pairs: { id: string; key: string }[],
    fingerprint: string,
  ): Promise<number> {
    return check(
      await this.sb.rpc("rekey_soldiers", {
        p_pairs: pairs,
        p_check: fingerprint,
      }),
    ) as number;
  }

  async applyRoster(plan: RosterPlan): Promise<ApplyResult> {
    let gafimCreated = 0;
    if (plan.unknownGafim.length) {
      const unit = maybe(
        await this.sb
          .from("org_units")
          .select("id")
          .eq("kind", "unit")
          .limit(1)
          .maybeSingle(),
      );
      maybe(
        await this.sb
          .from("org_units")
          .insert(
            plan.unknownGafim.map((name) => ({
              kind: "gaf",
              name,
              parent_id: unit?.id ?? null,
            })),
          ),
      );
      gafimCreated = plan.unknownGafim.length;
    }
    const gafId = new Map((await this.gafim()).map((g) => [g.name, g.id]));
    const rankId = new Map((await this.ranks()).map((r) => [r.name, r.id]));
    const toRow = (r: SoldierRecord) => ({
      soldier_key: r.soldier_key,
      full_name: r.full_name,
      service_type: r.service_type,
      gender: r.gender,
      gaf_id: gafId.get(r.gaf_name),
      computed_rank_id: rankId.get(r.rank_name),
      enlistment_date: r.enlistment_date,
      release_date: r.release_date,
      career_start_date: r.career_start_date,
      unit_join_date: r.unit_join_date,
      range_valid_until: r.range_valid_until,
      parent_status: r.parent_status,
      home_nightly: r.home_nightly ?? undefined, // no column in the file: keep / default
      tash_level: r.tash_level === null ? undefined : r.tash_level || null, // 0: none – clears
      phone: r.phone ?? undefined, // an empty cell keeps the stored number
      is_active: true,
    });
    // A bulk insert sends one column list for all rows, so a value missing in one row would be sent
    // as null (not the column default): a new soldier with no לינה בבית column in the file is "no".
    if (plan.added.length)
      maybe(
        await this.sb
          .from("soldiers")
          .insert(
            plan.added.map((r) => ({
              ...toRow(r),
              home_nightly: r.home_nightly ?? false,
              tash_level: r.tash_level || null,
            })),
          ),
      );
    for (const u of plan.updated) {
      const row = toRow(u.after);
      // keep values the file left empty
      const patch: Record<string, unknown> = Object.fromEntries(
        Object.entries(row).filter(([, v]) => v !== null && v !== undefined),
      );
      if (u.after.tash_level === 0) patch.tash_level = null; // the file says: no זכאות הלינה
      maybe(await this.sb.from("soldiers").update(patch).eq("id", u.id));
    }
    if (plan.removed.length)
      maybe(
        await this.sb
          .from("soldiers")
          .update({ is_active: false })
          .in(
            "id",
            plan.removed.map((s) => s.id),
          ),
      );
    maybe(
      await this.sb.from("roster_imports").insert({
        kind: "roster",
        status: "applied",
        summary: {
          added: plan.added.length,
          updated: plan.updated.length,
          deactivated: plan.removed.length,
          gafim_created: plan.unknownGafim,
        },
      }),
    );
    return {
      added: plan.added.length,
      updated: plan.updated.length,
      deactivated: plan.removed.length,
      gafimCreated,
    };
  }

  async soldierDetails(): Promise<SoldierDetail[]> {
    type Row = Omit<SoldierDetail, "gaf_name" | "rank_name" | "load_roles"> & {
      gaf: { name: string };
      rank: { name: string; balance_with_career: boolean } | null;
      appt: { balance_with_career: boolean } | null;
      soldier_load_roles: {
        load_role_id: string;
        valid_from: string;
        valid_to: string | null;
        load_roles: { name: string; factor: number };
      }[];
    };
    const rows = check(
      await this.sb
        .from("soldiers")
        .select(
          `id, full_name, service_type, gender, gaf_id, appointment_rank_id, appointment_rank_until, computed_rank_id, enlistment_date, release_date,
           career_start_date, range_valid_until, range_self_updated_at, is_shachar, shachar_start_date, parent_status, parent_override,
           parent_override_reason, parent_override_until, second_role_signed_at, is_active,
           home_nightly, home_nightly_override, home_nightly_override_reason, home_nightly_override_until, tash_level, unit_join_date, opening_score, service_switch_at, service_switch_score, service_switch_to, service_switch_drops_correction, phone, last_holiday_eve, last_annual_task,
           gaf:org_units!soldiers_gaf_id_fkey(name), rank:ranks!soldiers_computed_rank_id_fkey(name, balance_with_career),
           appt:ranks!soldiers_appointment_rank_id_fkey(balance_with_career),
           soldier_load_roles(load_role_id, valid_from, valid_to, load_roles(name, factor))`,
        )
        .order("full_name"),
    ) as unknown as Row[];
    const today = new Date().toISOString().slice(0, 10);
    return rows.map(({ gaf, rank, appt, soldier_load_roles, ...s }) => ({
      ...s,
      gaf_name: gaf.name,
      rank_name: rank?.name ?? "",
      // an officer: the rank he holds (an appointment rank while it lasts) is measured with the קבע
      with_career:
        s.appointment_rank_id && appt && (!s.appointment_rank_until || s.appointment_rank_until >= today)
          ? appt.balance_with_career
          : !!rank?.balance_with_career,
      load_roles: soldier_load_roles.map((r) => ({
        load_role_id: r.load_role_id,
        valid_from: r.valid_from,
        valid_to: r.valid_to,
        name: r.load_roles.name,
        factor: Number(r.load_roles.factor),
      })),
    }));
  }

  async updateSoldiers(ids: string[], patch: SoldierPatch) {
    if (!ids.length) return;
    maybe(await this.sb.from("soldiers").update(patch).in("id", ids));
  }

  async saveLoadRole(
    id: string | null,
    role: { name: string; factor: number },
  ) {
    const row = { name: role.name.trim(), factor: role.factor };
    if (id) maybe(await this.sb.from("load_roles").update(row).eq("id", id));
    else maybe(await this.sb.from("load_roles").insert(row));
  }

  async deleteLoadRole(id: string) {
    maybe(await this.sb.rpc("delete_load_role", { p_role: id }));
  }

  async loadRoles(): Promise<LoadRoleRef[]> {
    const rows = check(
      await this.sb
        .from("load_roles")
        .select("id, name, factor")
        .order("factor"),
    );
    return rows.map((r) => ({ ...r, factor: Number(r.factor) }));
  }

  async setSoldierLoadRoles(
    soldierId: string,
    roles: Omit<SoldierLoadRole, "name" | "factor">[],
  ) {
    maybe(
      await this.sb
        .from("soldier_load_roles")
        .delete()
        .eq("soldier_id", soldierId),
    );
    if (roles.length)
      maybe(
        await this.sb
          .from("soldier_load_roles")
          .insert(roles.map((r) => ({ ...r, soldier_id: soldierId }))),
      );
  }

  async scoreCorrections(soldierId?: string) {
    const rows = (check(
      await this.sb.rpc("score_corrections", { p_soldier: soldierId ?? null }),
    ) ?? []) as ScoreCorrection[];
    return rows.map((r) => ({ ...r, points: Number(r.points) }));
  }

  async addScoreCorrection(
    soldierId: string,
    cycleId: string,
    points: number,
    reason: string,
  ) {
    run(
      await this.sb.rpc("add_score_correction", {
        p_soldier: soldierId,
        p_cycle: cycleId,
        p_points: points,
        p_reason: reason,
      }),
    );
  }

  async deleteScoreCorrection(id: string) {
    run(await this.sb.rpc("delete_score_correction", { p_id: id }));
  }

  async tourAutoOpen() {
    return !!check(await this.sb.rpc("tour_auto_open"));
  }

  async tourDismiss() {
    run(await this.sb.rpc("tour_dismiss"));
  }

  async myCommandedGafs() {
    return (
      (check(await this.sb.rpc("my_commanded_gafs")) as string[] | null) ?? []
    ).map(String);
  }

  async updateSoldiersAdmin(
    ids: string[],
    patch: { phone?: string | null; range_valid_until?: string | null },
  ) {
    if (!ids.length) return;
    run(
      await this.sb.rpc("update_soldiers_admin", {
        p_soldiers: ids,
        p_set_phone: "phone" in patch,
        p_phone: patch.phone ?? null,
        p_set_range: "range_valid_until" in patch,
        p_range: patch.range_valid_until ?? null,
      }),
    );
  }

  async setSoldierLoadRolesAdmin(
    soldierId: string,
    roles: Omit<SoldierLoadRole, "name" | "factor">[],
  ) {
    run(
      await this.sb.rpc("set_soldier_load_roles_admin", {
        p_soldier: soldierId,
        p_roles: roles,
      }),
    );
  }

  async taskTypes(): Promise<TaskType[]> {
    const rows = check(
      await this.sb.from("task_types").select("*").order("name"),
    ) as TaskType[];
    const hhmm = (t: string | null) => (t ? t.slice(0, 5) : null);
    return rows.map((r) => ({
      ...r,
      weight: Number(r.weight),
      default_start_time: hhmm(r.default_start_time),
      default_end_time: hhmm(r.default_end_time),
    }));
  }

  async saveTaskType(id: string | null, t: TaskTypeInput) {
    if (id) maybe(await this.sb.from("task_types").update(t).eq("id", id));
    else maybe(await this.sb.from("task_types").insert(t));
  }

  async deleteTaskType(id: string) {
    maybe(await this.sb.rpc("delete_task_type", { p_task: id }));
  }

  async dutyCategories(): Promise<NamedRef[]> {
    return check(
      await this.sb.from("duty_categories").select("id, name").order("name"),
    );
  }

  async saveDutyCategory(name: string, id?: string) {
    if (id)
      maybe(
        await this.sb.from("duty_categories").update({ name }).eq("id", id),
      );
    else maybe(await this.sb.from("duty_categories").insert({ name }));
  }

  async populations(): Promise<Population[]> {
    return check(
      await this.sb.from("populations").select("code, name").order("priority"),
    );
  }

  async scoringSettings(): Promise<ScoringSettings> {
    const rows = check(
      await this.sb
        .from("settings")
        .select("key, value")
        .in("key", [...SCORING_KEYS]),
    ) as { key: string; value: unknown }[];
    const v = Object.fromEntries(rows.map((r) => [r.key, r.value]));
    return {
      night_window: String(v.night_window),
      weekend_weekdays: (v.weekend_weekdays as number[]) ?? [],
      surprise_multiplier:
        v.surprise_multiplier == null ? 1.5 : Number(v.surprise_multiplier),
      surprise_notice_hours:
        v.surprise_notice_hours == null ? 72 : Number(v.surprise_notice_hours),
      exemption_deadline_days:
        v.exemption_deadline_days == null
          ? 40
          : Number(v.exemption_deadline_days),
      fairness_tolerance_pct:
        v.fairness_tolerance_pct == null
          ? 20
          : Number(v.fairness_tolerance_pct),
      grace_days: v.grace_days == null ? 90 : Number(v.grace_days),
      min_gap_days: v.min_gap_days == null ? 7 : Number(v.min_gap_days),
      solver_attempts: v.solver_attempts == null ? 3 : Number(v.solver_attempts),
      solver_total_seconds: v.solver_total_seconds == null ? 600 : Number(v.solver_total_seconds),
      load_cap_over: v.load_cap_over == null ? 3 : Number(v.load_cap_over),
      load_cap_min: v.load_cap_min == null ? 2 : Number(v.load_cap_min),
      briefing_reminder_hours:
        v.briefing_reminder_hours == null
          ? 24
          : Number(v.briefing_reminder_hours),
      ack_reminder_hours:
        v.ack_reminder_hours == null ? 48 : Number(v.ack_reminder_hours),
      ack_escalation_hours:
        v.ack_escalation_hours == null ? 24 : Number(v.ack_escalation_hours),
      range_validity_months:
        v.range_validity_months == null ? 6 : Number(v.range_validity_months),
      range_warning_days:
        v.range_warning_days == null ? 14 : Number(v.range_warning_days),
      range_notice_days:
        v.range_notice_days == null ? 30 : Number(v.range_notice_days),
      swap_requires_approval: v.swap_requires_approval !== false,
    };
  }

  async saveScoringSettings(s: ScoringSettings) {
    maybe(
      await this.sb
        .from("settings")
        .upsert(SCORING_KEYS.map((key) => ({ key, value: s[key] }))),
    );
  }

  async scoreMultipliers(): Promise<ScoreMultiplier[]> {
    const rows = check(
      await this.sb
        .from("score_multipliers")
        .select(
          "id, name, value, day_types, holidays, holiday_kinds, weekdays, time_window, date_from, date_to, skip_shabbat_types, is_active, holiday_cell",
        )
        .order("sort_order")
        .order("name"),
    ) as ScoreMultiplier[];
    return rows.map((r) => ({ ...r, value: Number(r.value) }));
  }

  async saveScoreMultiplier(id: string | null, m: ScoreMultiplierInput) {
    const row = { ...m, name: m.name.trim() };
    if (id)
      maybe(await this.sb.from("score_multipliers").update(row).eq("id", id));
    else
      maybe(
        await this.sb
          .from("score_multipliers")
          .insert({ ...row, sort_order: 100 }),
      );
  }

  async deleteScoreMultiplier(id: string) {
    maybe(await this.sb.from("score_multipliers").delete().eq("id", id));
  }

  async dayTypes(): Promise<DayTypeRef[]> {
    return check(
      await this.sb.from("day_types").select("code, name").order("name"),
    ) as DayTypeRef[];
  }

  async deleteDayType(code: string) {
    maybe(await this.sb.rpc("delete_day_type", { p_code: code }));
  }

  async addDayType(name: string) {
    const code = `custom_${Date.now().toString(36)}`;
    maybe(await this.sb.from("day_types").insert({ code, name: name.trim() }));
    return code;
  }

  async calendarDays(fromIso: string, toIso: string): Promise<CalendarDay[]> {
    return allPages<CalendarDay>((from, to) =>
      this.sb
        .from("calendar_days")
        .select("day, day_type, source, note, holiday, holiday_kind")
        .gte("day", fromIso)
        .lte("day", toIso)
        .order("day")
        .range(from, to),
    );
  }

  async saveCalendarDays(days: CalendarDay[]) {
    if (days.length) maybe(await this.sb.from("calendar_days").upsert(days));
  }

  async deleteCalendarDay(day: string) {
    maybe(await this.sb.from("calendar_days").delete().eq("day", day));
  }

  // ----- cycles -----

  private async uid() {
    const { data } = await this.sb.auth.getUser();
    return data.user?.id ?? null;
  }

  async archiveCycle(id: string, archived: boolean) {
    run(
      await this.sb.rpc("cycle_archive", { p_cycle: id, p_archived: archived }),
    );
  }

  async cycles(): Promise<Cycle[]> {
    return check(
      await this.sb
        .from("cycles")
        .select(
          "id, name, start_date, end_date, exemption_deadline, status, published_at, potential_computed_at, archived_at",
        )
        .order("start_date", { ascending: false }),
    ) as Cycle[];
  }

  async saveCycle(id: string | null, c: CycleInput) {
    if (id) maybe(await this.sb.from("cycles").update(c).eq("id", id));
    else maybe(await this.sb.from("cycles").insert(c));
  }

  async cycleStages(cycleId: string): Promise<StageState[]> {
    return check(
      await this.sb.rpc("cycle_stages", { p_cycle: cycleId }),
    ) as StageState[];
  }

  async refreshCycleStages(): Promise<number> {
    return check(await this.sb.rpc("refresh_cycle_stages")) as number;
  }

  // ----- constraints -----

  async exemptionTypes(): Promise<ExemptionType[]> {
    return check(
      await this.sb
        .from("exemption_types")
        .select(
          "id, name, qualifies_day_only, allows_partial_restriction, home_nightly, requires_duty_list, is_active",
        )
        .order("name"),
    ) as ExemptionType[];
  }

  async absenceTypes(): Promise<AbsenceType[]> {
    return check(
      await this.sb
        .from("absence_types")
        .select(
          "id, name, requires_reason, max_days, max_per_cycle, approval_over_max",
        )
        .order("name"),
    );
  }

  async blockQuota() {
    const row = maybe(
      await this.sb
        .from("settings")
        .select("value")
        .eq("key", "block_quota_per_month")
        .maybeSingle(),
    );
    return Number(row?.value ?? 1);
  }

  async exemptions(fromIso: string, toIso: string): Promise<Exemption[]> {
    return check(
      await this.sb
        .from("exemptions")
        .select(
          "id, soldier_id, exemption_type_id, kind, start_date, end_date, excluded_task_type_ids, restricted_hours, is_urgent, status, source, proof_checked_at, decided_at, decision_reason, received_via, received_at, internal_note",
        )
        .lte("start_date", toIso)
        .gte("end_date", fromIso)
        .order("start_date"),
    ) as Exemption[];
  }

  async addExemption(e: ExemptionInput) {
    maybe(
      await this.sb.from("exemptions").insert({
        ...e,
        excluded_task_type_ids:
          e.kind === "partial" && e.excluded_task_type_ids?.length
            ? e.excluded_task_type_ids
            : null,
        restricted_hours: e.kind === "partial" ? e.restricted_hours : null,
        status: "pending",
        source: "coordinator",
        received_at: new Date().toISOString(),
      }),
    );
  }

  async markProofChecked(id: string) {
    maybe(
      await this.sb
        .from("exemptions")
        .update({
          proof_checked_at: new Date().toISOString(),
          proof_checked_by: await this.uid(),
        })
        .eq("id", id),
    );
  }

  async decideExemption(id: string, d: ExemptionDecision) {
    const base = {
      decided_at: new Date().toISOString(),
      decided_by: await this.uid(),
    };
    const patch =
      d.action === "approve"
        ? { ...base, status: "approved", decision_reason: null }
        : {
            ...base,
            status: d.action === "reject" ? "rejected" : "cancelled",
            decision_reason: d.reason,
          };
    maybe(await this.sb.from("exemptions").update(patch).eq("id", id));
  }

  async setExemptionDuties(id: string, taskTypeIds: string[]) {
    maybe(
      await this.sb
        .from("exemptions")
        .update({ excluded_task_type_ids: taskTypeIds, kind: "partial" })
        .eq("id", id),
    );
  }

  async dataVersion() {
    return Number(check(await this.sb.rpc("data_version")));
  }

  async viewAsStart(soldierId: string) {
    run(await this.sb.rpc("view_as_start", { p_soldier: soldierId }));
  }

  async frameRotasAdmin(): Promise<FrameRotasAdmin> {
    return check(await this.sb.rpc("frame_rotas_admin")) as FrameRotasAdmin;
  }

  async saveFrameRota(r: FrameRotaInput): Promise<string> {
    return check(await this.sb.rpc("frame_rota_save", { p: r })) as string;
  }

  async deleteFrameRota(id: string) {
    run(await this.sb.rpc("frame_rota_delete", { p_id: id }));
  }

  async overrideFrameRota(rotaId: string, month: string, gafId: string | null) {
    run(
      await this.sb.rpc("frame_rota_override", {
        p_rota: rotaId,
        p_month: month,
        p_gaf: gafId,
      }),
    );
  }

  async naatBoard(): Promise<NaatBoard> {
    return check(await this.sb.rpc("naat_board")) as NaatBoard;
  }

  async saveNaatBoard(rows: NaatInput[]) {
    run(await this.sb.rpc("naat_board_save", { p_rows: rows }));
  }

  async myFrameRotas(): Promise<MyFrameRota[]> {
    return (check(await this.sb.rpc("my_frame_rotas")) ?? []) as MyFrameRota[];
  }

  async frameRotasStatus(): Promise<FrameRotaStatus[]> {
    return (check(await this.sb.rpc("frame_rotas_status")) ??
      []) as FrameRotaStatus[];
  }

  async viewAsStop() {
    run(await this.sb.rpc("view_as_stop"));
  }

  async updateExemption(u: ExemptionUpdate) {
    run(
      await this.sb.rpc("update_exemption", {
        p_id: u.id,
        p_type: u.exemption_type_id,
        p_start: u.start_date,
        p_end: u.end_date,
        p_kind: u.kind,
        p_tasks: u.excluded_task_type_ids,
        p_hours: u.restricted_hours,
        p_note: u.internal_note,
        p_proof_rechecked: u.proof_rechecked,
      }),
    );
  }

  async setExemptionNote(id: string, note: string) {
    maybe(
      await this.sb
        .from("exemptions")
        .update({ internal_note: note.trim() || null })
        .eq("id", id),
    );
  }

  async eligibleTaskTypes(soldierId: string): Promise<string[]> {
    return (
      (check(
        await this.sb.rpc("eligible_task_types", { p_soldier: soldierId }),
      ) as string[] | null) ?? []
    );
  }

  async deleteExemption(id: string) {
    maybe(await this.sb.from("exemptions").delete().eq("id", id));
  }

  async deleteAbsence(id: string) {
    maybe(await this.sb.from("absences").delete().eq("id", id));
  }

  async deleteDateBlock(id: string) {
    maybe(await this.sb.from("date_blocks").delete().eq("id", id));
  }

  async absences(fromIso: string, toIso: string): Promise<Absence[]> {
    return check(
      await this.sb
        .from("absences")
        .select(
          "id, soldier_id, absence_type_id, starts_at, ends_at, status, cancel_reason, decision_reason, reason, received_via",
        )
        .lt("starts_at", localMidnight(addDaysIso(toIso, 1)))
        .gt("ends_at", localMidnight(fromIso))
        .order("starts_at"),
    ) as Absence[];
  }

  async addAbsences(rows: AbsenceInput[]) {
    if (!rows.length) return;
    const now = new Date().toISOString();
    maybe(
      await this.sb.from("absences").insert(
        rows.map((a) => ({
          soldier_id: a.soldier_id,
          absence_type_id: a.absence_type_id,
          ...absenceSpan(a),
          reason: a.reason?.trim() || null,
          received_via: a.received_via,
          received_at: now,
        })),
      ),
    );
  }

  async decideAbsence(id: string, approve: boolean, reason?: string) {
    maybe(
      await this.sb
        .from("absences")
        .update(
          approve
            ? { status: "active" }
            : { status: "rejected", decision_reason: reason?.trim() || null },
        )
        .eq("id", id),
    );
  }

  async cancelAbsence(id: string, reason: string) {
    maybe(
      await this.sb
        .from("absences")
        .update({
          status: "cancelled",
          cancel_reason: reason,
          cancelled_by: await this.uid(),
        })
        .eq("id", id),
    );
  }

  async dateBlocks(fromIso: string, toIso: string): Promise<DateBlock[]> {
    return check(
      await this.sb
        .from("date_blocks")
        .select("id, soldier_id, cycle_id, day, status, reason, received_via")
        .gte("day", fromIso)
        .lte("day", toIso)
        .order("day"),
    ) as DateBlock[];
  }

  async addDateBlocks(rows: DateBlockInput[], cycleId: string | null) {
    if (!rows.length) return;
    const now = new Date().toISOString();
    const { error } = await this.sb
      .from("date_blocks")
      .insert(rows.map((b) => ({ ...b, cycle_id: cycleId, received_at: now })));
    if (error)
      throw new Error(
        error.code === "23505" ? "לעובד כבר יש חסימה בחודש הזה" : error.message,
      );
  }

  async cancelDateBlock(id: string) {
    maybe(
      await this.sb
        .from("date_blocks")
        .update({ status: "cancelled" })
        .eq("id", id),
    );
  }

  // ----- potential -----

  async computePotential(cycleId: string) {
    return Number(
      check(await this.sb.rpc("compute_potential", { p_cycle: cycleId })),
    );
  }

  async potentialCellWhy(
    cycleId: string,
    soldierId: string,
    taskTypeId: string,
  ): Promise<PotentialWhy[]> {
    return check(
      await this.sb.rpc("potential_cell_why", {
        p_cycle: cycleId,
        p_soldier: soldierId,
        p_task_type: taskTypeId,
      }),
    ) as PotentialWhy[];
  }

  async orderInversions(cycleId: string, slotIds?: string[]): Promise<Inversion[]> {
    return check(
      await this.sb.rpc("order_inversions", { p_cycle: cycleId, p_slots: slotIds ?? null }),
    ) as Inversion[];
  }

  async inversionCache(cycleId: string) {
    return check(await this.sb.rpc("inversion_cache", { p_cycle: cycleId })) as {
      stamp: string;
      fresh: boolean;
      rows: Inversion[] | null;
      computed_at: string | null;
    };
  }

  async saveInversionCache(cycleId: string, stamp: string, rows: Inversion[]) {
    check(await this.sb.rpc("save_inversion_cache", { p_cycle: cycleId, p_stamp: stamp, p_rows: rows }));
  }

  async anomalyFloor(cycleId: string): Promise<AnomalyFloor | null> {
    // the last run that changed the draft: an update run carries no floor
    const rows = check(
      await this.sb
        .from("schedule_jobs")
        .select("floor:result->anomaly_floor, alt:result->alternative->anomaly_floor")
        .eq("cycle_id", cycleId)
        .eq("status", "done")
        .order("finished_at", { ascending: false })
        .limit(1),
    ) as unknown as { floor: AnomalyFloor | null; alt: AnomalyFloor | null }[];
    // a run that kept the draft: the floor is the cycle's, its own best carries it
    return rows[0]?.floor ?? rows[0]?.alt ?? null;
  }

  async draftHolidayRepeats(cycleId: string): Promise<HolidayRepeat[]> {
    return check(await this.sb.rpc("draft_holiday_repeats", { p_cycle: cycleId })) as HolidayRepeat[];
  }

  async draftInvalid(cycleId: string, slotIds?: string[]): Promise<InvalidAssignment[]> {
    return check(
      await this.sb.rpc("draft_invalid", { p_cycle: cycleId, p_slots: slotIds ?? null }),
    ) as InvalidAssignment[];
  }

  async potentialMatrix(cycleId: string): Promise<PotentialCell[]> {
    // one call, one computation (3.3.3): paging re-ran the whole matrix for each page of 1,000
    const rows = (check(await this.sb.rpc("potential_matrix_all", { p_cycle: cycleId })) ?? []) as PotentialCell[];
    return rows.map((r) => ({
      ...r,
      value: Number(r.value),
      override_value:
        r.override_value === null ? null : Number(r.override_value),
      // a gaf commander gets no reasons for soldiers of other gafs (null): no reasons to show
      reasons: r.reasons ?? [],
    }));
  }

  async potentialDaily(cycleId: string): Promise<DailyAvailability[]> {
    // a half-year × the categories is ~1,500 rows: past one page
    return allPages<DailyAvailability>((from, to) =>
      this.sb
        .rpc("potential_daily", { p_cycle: cycleId })
        .order("day")
        .order("category_id")
        .range(from, to),
    );
  }

  async annualSummary(): Promise<AnnualLast[]> {
    return check(await this.sb.rpc("annual_summary")) as AnnualLast[];
  }

  async draftAnnualRepeats(cycleId: string): Promise<AnnualRepeat[]> {
    return check(await this.sb.rpc("draft_annual_repeats", { p_cycle: cycleId })) as AnnualRepeat[];
  }

  async recentHolidayDuties(sinceIso: string): Promise<HolidayDuty[]> {
    return check(
      await this.sb.rpc("recent_holiday_duties", { p_since: sinceIso }),
    ) as HolidayDuty[];
  }

  async snapshotSoldiers(cycleId: string): Promise<SnapshotSoldier[]> {
    const [rows, credits] = await Promise.all([
      this.sb
        .from("cycle_soldier_snapshot")
        .select(
          "soldier_id, service_type, is_parent, qualifies_day_only, balance_population, baseline_score, baseline_credit, fairness_group, fairness_label, rank:ranks(name)",
        )
        .eq("cycle_id", cycleId)
        .then(check) as Promise<
        (Omit<SnapshotSoldier, "rank_name"> & {
          rank: { name: string } | null;
        })[]
      >,
      this.sb
        .from("cycle_credits")
        .select("soldier_id, days, points, duty_target, duty_target_parts")
        .eq("cycle_id", cycleId)
        .then(check) as Promise<
        {
          soldier_id: string;
          days: number;
          points: number;
          duty_target: number | null;
          duty_target_parts: Record<string, number> | null;
        }[]
      >,
    ]);
    const cr = new Map(credits.map((c) => [c.soldier_id, c]));
    return rows.map(({ rank, ...r }) => ({
      ...r,
      baseline_score: Number(r.baseline_score),
      baseline_credit: Number(r.baseline_credit ?? 0),
      rank_name: rank?.name ?? "",
      credit_days: cr.get(r.soldier_id)?.days ?? 0,
      credit: Number(cr.get(r.soldier_id)?.points ?? 0),
      duty_target:
        cr.get(r.soldier_id)?.duty_target == null
          ? null
          : Number(cr.get(r.soldier_id)!.duty_target),
      duty_target_parts: cr.get(r.soldier_id)?.duty_target_parts ?? null,
    }));
  }

  async setPotentialOverride(
    cycleId: string,
    soldierId: string,
    categoryId: string,
    value: number,
    reason: string,
  ) {
    maybe(
      await this.sb.from("potential_overrides").upsert({
        cycle_id: cycleId,
        soldier_id: soldierId,
        category_id: categoryId,
        value,
        reason,
        created_by: await this.uid(),
        created_at: new Date().toISOString(),
      }),
    );
  }

  async clearPotentialOverride(
    cycleId: string,
    soldierId: string,
    categoryId: string,
  ) {
    maybe(
      await this.sb
        .from("potential_overrides")
        .delete()
        .eq("cycle_id", cycleId)
        .eq("soldier_id", soldierId)
        .eq("category_id", categoryId),
    );
  }

  // ----- base schedule -----

  async rankRefs(): Promise<RankRef[]> {
    return check(
      await this.sb
        .from("ranks")
        .select("id, name, sort_order, aliases")
        .order("sort_order"),
    ) as RankRef[];
  }

  async taskTypeAliases(): Promise<Alias[]> {
    return check(
      await this.sb.from("task_type_aliases").select("alias, task_type_id"),
    ) as Alias[];
  }

  async saveTaskTypeAliases(aliases: Alias[]) {
    if (aliases.length)
      maybe(await this.sb.from("task_type_aliases").upsert(aliases));
  }

  async cycleSlots(cycleId: string): Promise<SlotRow[]> {
    // a half-year of a larger unit passes 1,000 duties
    const rows = (await allPages((from, to) =>
      this.sb
        .from("slots")
        .select(
          "id, task_type_id, starts_at, ends_at, performers_needed, reserves_needed, allowed_rank_ids, gender, instructions, notes, source_line, prefer_home_nightly, daily_hours, briefing_at, is_surprise, special_name, fixed_points, assignments(status)",
        )
        .eq("cycle_id", cycleId)
        .is("cancelled_at", null)
        .order("starts_at")
        .order("id")
        .range(from, to),
    )) as unknown as (Omit<SlotRow, "assigned"> & {
      assignments: { status: string }[];
    })[];
    return rows.map(({ assignments, ...r }) => ({
      ...r,
      assigned: assignments.filter((a) => a.status !== "draft").length,
    }));
  }

  async importSlots(
    cycleId: string,
    slots: SlotDraft[],
    replace: boolean,
    fileName: string,
  ) {
    let deleted = 0;
    if (replace) {
      const free = (await this.cycleSlots(cycleId))
        .filter((s) => s.assigned === 0)
        .map((s) => s.id);
      for (let i = 0; i < free.length; i += 200)
        maybe(
          await this.sb
            .from("slots")
            .delete()
            .in("id", free.slice(i, i + 200)),
        );
      deleted = free.length;
    }
    const imp = check(
      await this.sb
        .from("roster_imports")
        .insert({
          kind: "base_slots",
          status: "applied",
          summary: {
            file: fileName,
            slots: slots.length,
            replaced: deleted,
            cycle_id: cycleId,
          },
        })
        .select("id")
        .single(),
    ) as { id: string };
    const rows = slots.map((d) => ({
      cycle_id: cycleId,
      task_type_id: d.task_type_id,
      starts_at: d.starts_at,
      ends_at: d.ends_at,
      performers_needed: d.performers_needed,
      reserves_needed: d.reserves_needed,
      allowed_rank_ids: d.allowed_rank_ids,
      prefer_home_nightly: d.prefer_home_nightly,
      daily_hours: d.daily_hours,
      briefing_at: d.briefing_at,
      gender: d.gender,
      instructions: d.instructions,
      notes: d.notes,
      import_id: imp.id,
      source_line: d.line,
    }));
    for (let i = 0; i < rows.length; i += 200)
      maybe(await this.sb.from("slots").insert(rows.slice(i, i + 200)));
    return { inserted: rows.length, deleted };
  }

  async deleteTaskTypeAlias(alias: string) {
    maybe(await this.sb.from("task_type_aliases").delete().eq("alias", alias));
  }

  async deleteSlots(ids: string[]) {
    if (ids.length) maybe(await this.sb.from("slots").delete().in("id", ids));
  }

  // ----- scheduling runs -----

  async scheduleJobs(cycleId: string): Promise<ScheduleJob[]> {
    const rows = check(
      await this.sb
        .from("schedule_jobs")
        .select(
          "id, status, kind, progress, created_at, started_at, finished_at, error, params, result_status:result->>status, wall_time:result->wall_time_seconds, unfilled:result->unfilled, warnings:result->warnings, diagnosis:result->>diagnosis, pools:result->pools, alternative:result->alternative->>status",
        )
        .eq("cycle_id", cycleId)
        .order("created_at", { ascending: false })
        .limit(10),
    ) as unknown as ScheduleJob[];
    return rows.map((r) => ({
      ...r,
      wall_time: r.wall_time === null ? null : Number(r.wall_time),
    }));
  }

  async applyJobAlternative(jobId: string): Promise<void> {
    check(await this.sb.rpc("apply_job_alternative", { p_job: jobId }));
  }

  async requestSchedule(
    cycleId: string,
    kind: "full" | "stability" | "update" = "full",
  ) {
    return String(
      check(
        await this.sb.rpc("request_schedule", {
          p_cycle: cycleId,
          p_kind: kind,
        }),
      ),
    );
  }

  async addSlot(cycleId: string, k: NewSlot) {
    maybe(await this.sb.from("slots").insert({ ...k, cycle_id: cycleId }));
  }

  async setSlotNote(slotId: string, note: string | null) {
    run(await this.sb.rpc("set_slot_note", { p_slot: slotId, p_note: note }));
  }

  async updateSpecialSlot(slotId: string, name: string, points: number) {
    run(
      await this.sb.rpc("update_special_slot", {
        p_slot: slotId,
        p_name: name,
        p_points: points,
      }),
    );
  }

  async slotPeople(slotId: string): Promise<SlotPeople | null> {
    const { data: sl, error } = await this.sb
      .from("slots")
      .select(
        "id, cycle_id, starts_at, ends_at, special_name, fixed_points, instructions, task_types(name), cycles(status)",
      )
      .eq("id", slotId)
      .maybeSingle();
    if (error) throw new Error(error.message);
    if (!sl) return null;
    const rows = check(
      await this.sb
        .from("assignments")
        .select(
          "id, role, status, replaced_assignment_id, is_surprise, soldiers(full_name)",
        )
        .eq("slot_id", slotId)
        .neq("status", "draft"),
    ) as unknown as {
      id: string;
      role: "performer" | "reserve";
      status: string;
      replaced_assignment_id: string | null;
      is_surprise: boolean;
      soldiers: { full_name: string } | null;
    }[];
    const s = sl as unknown as {
      id: string;
      cycle_id: string;
      starts_at: string;
      ends_at: string;
      special_name: string | null;
      fixed_points: number | null;
      instructions: string | null;
      task_types: { name: string } | null;
      cycles: { status: string } | null;
    };
    return {
      slot: {
        id: s.id,
        cycle_id: s.cycle_id,
        starts_at: s.starts_at,
        ends_at: s.ends_at,
        task_name: s.special_name ?? s.task_types?.name ?? "",
        special_name: s.special_name,
        fixed_points: s.fixed_points === null ? null : Number(s.fixed_points),
        published: s.cycles?.status === "published",
        note: s.instructions,
      },
      people: rows.map((r) => ({
        id: r.id,
        name: r.soldiers?.full_name ?? "?",
        role: r.role,
        status: r.status,
        replaced_id: r.replaced_assignment_id,
        is_surprise: r.is_surprise,
      })),
    };
  }

  async deleteSlot(slotId: string, reason?: string) {
    run(
      await this.sb.rpc("delete_slot", {
        p_slot: slotId,
        p_reason: reason ?? null,
      }),
    );
  }

  async deletePendingSlot(slotId: string) {
    maybe(await this.sb.rpc("delete_pending_slot", { p_slot: slotId }));
  }

  async snapshotRanks(cycleId: string, soldierIds: string[]) {
    return check(await this.sb.rpc("snapshot_ranks", { p_cycle: cycleId, p_soldiers: soldierIds })) as {
      soldier_id: string;
      cycle_rank: string | null;
      card_rank: string | null;
    }[];
  }

  async unassignPublished(assignmentId: string, reason: string) {
    maybe(
      await this.sb.rpc("unassign_published", {
        p_assignment: assignmentId,
        p_reason: reason,
      }),
    );
  }

  async undoReserveActivation(reserveId: string) {
    maybe(
      await this.sb.rpc("undo_reserve_activation", { p_reserve: reserveId }),
    );
  }

  async activateReserve(
    reserveId: string,
    fromUnit: number,
    performerId: string | null,
    note: string | null,
  ) {
    maybe(
      await this.sb.rpc("activate_reserve", {
        p_reserve: reserveId,
        p_from_unit: fromUnit,
        p_performer: performerId,
        p_note: note,
      }),
    );
  }

  async publishAdditions(cycleId: string) {
    return Number(
      check(await this.sb.rpc("publish_additions", { p_cycle: cycleId })),
    );
  }

  async redispatchSchedule(jobId: string) {
    return String(
      check(await this.sb.rpc("redispatch_schedule", { p_job: jobId })),
    );
  }

  async cancelScheduleJob(jobId: string) {
    maybe(await this.sb.rpc("cancel_schedule_job", { p_job: jobId }));
  }

  async dispatchConfigured() {
    return Boolean(maybe(await this.sb.rpc("dispatch_configured")));
  }

  async dispatchResponse(jobId: string) {
    return maybe(
      await this.sb.rpc("schedule_dispatch_response", { p_job: jobId }),
    ) as {
      status_code: number | null;
      error: string | null;
      body: string | null;
    } | null;
  }

  // ----- draft editor -----

  async draftAssignments(cycleId: string): Promise<DraftAssignment[]> {
    const out: DraftAssignment[] = [];
    // paged: a half-year cycle has ~600 rows, above PostgREST's default page in some setups
    for (let from = 0; ; from += 1000) {
      const rows = check(
        await this.sb
          .from("assignments")
          .select(
            "id, slot_id, soldier_id, role, status, source, points, normalized_points, weekend_units, explanation, manual_reason, is_surprise, slots!inner(cycle_id)",
          )
          .eq("slots.cycle_id", cycleId)
          .not("status", "in", "(dropped,cancelled_approved,swapped_out)")
          .range(from, from + 999),
      ) as unknown as (DraftAssignment & { slots: unknown })[];
      out.push(
        ...rows.map(({ slots: _s, ...r }) => ({
          ...r,
          points: Number(r.points),
          normalized_points: Number(r.normalized_points),
        })),
      );
      if (rows.length < 1000) break;
    }
    return out;
  }

  async qualifyingPriority(slotId: string): Promise<string[]> {
    return (
      (check(await this.sb.rpc("qualifying_priority", { p_slot: slotId })) as
        string[] | null) ?? []
    );
  }

  async slotCandidates(slotId: string): Promise<Candidate[]> {
    const rows = check(
      await this.sb.rpc("slot_candidates", { p_slot: slotId }),
    ) as Candidate[];
    return rows.map((r) => ({
      ...r,
      cycle_points: Number(r.cycle_points),
      conflicts: r.conflicts ?? [],
    }));
  }

  async assignPublished(
    slotId: string,
    role: DraftRole,
    soldierId: string,
    reason: string | null,
  ): Promise<string> {
    return check(
      await this.sb.rpc("assign_published", {
        p_slot: slotId,
        p_role: role,
        p_soldier: soldierId,
        p_reason: reason,
      }),
    ) as string;
  }

  async manualAssign(
    slotId: string,
    role: DraftRole,
    soldierId: string,
    replaceId: string | null,
    reason: string,
  ) {
    return String(
      check(
        await this.sb.rpc("manual_assign", {
          p_slot: slotId,
          p_role: role,
          p_soldier: soldierId,
          p_replace: replaceId,
          p_reason: reason,
        }),
      ),
    );
  }

  async removeAssignment(assignmentId: string, reason: string) {
    maybe(
      await this.sb.rpc("remove_assignment", {
        p_assignment: assignmentId,
        p_reason: reason,
      }),
    );
  }

  async publishCycle(cycleId: string) {
    return Number(
      check(await this.sb.rpc("publish_cycle", { p_cycle: cycleId })),
    );
  }

  async listUsers(): Promise<AppUser[]> {
    return check(await this.sb.rpc("list_users")) as AppUser[];
  }

  async createUser(
    username: string,
    password: string,
    soldierId: string | null,
    role: CreatableRole = "gaf_commander",
  ) {
    return check(
      await this.sb.rpc("create_user", {
        p_username: username,
        p_password: password,
        p_role: role,
        p_soldier: soldierId,
      }),
    ) as string;
  }

  async resetUserMfa(userId: string) {
    maybe(await this.sb.rpc("reset_user_mfa", { p_user: userId }));
  }

  async grantUserRole(userId: string, role: CreatableRole) {
    maybe(
      await this.sb.rpc("grant_user_role", { p_user: userId, p_role: role }),
    );
  }

  async revokeUserRole(userId: string, role: Role) {
    maybe(
      await this.sb.rpc("revoke_user_role", { p_user: userId, p_role: role }),
    );
  }

  async addSoldier(row: AddSoldierRow): Promise<AddSoldierResult> {
    return check(
      await this.sb.rpc("add_soldier", { p: row }),
    ) as AddSoldierResult;
  }

  async reactivateSoldier(soldierId: string, joinDate: string) {
    maybe(
      await this.sb.rpc("reactivate_soldier", {
        p_soldier: soldierId,
        p_join: joinDate,
      }),
    );
  }

  async removeFromUnitMany(soldierIds: string[], fromDay: string) {
    return check(
      await this.sb.rpc("remove_from_unit_many", {
        p_soldiers: soldierIds,
        p_from: fromDay,
      }),
    ) as {
      removed: number;
      duties_dropped: number;
    };
  }

  async deleteSoldiers(soldierIds: string[]) {
    return check(
      await this.sb.rpc("delete_soldiers", { p_soldiers: soldierIds }),
    ) as {
      deleted: number;
      accounts: number;
      blocked: { id: string; name: string }[];
    };
  }

  async removeFromUnit(soldierId: string, fromDay: string): Promise<number> {
    return check(
      await this.sb.rpc("remove_from_unit", {
        p_soldier: soldierId,
        p_from: fromDay,
      }),
    ) as number;
  }

  async futureDuties(soldierId: string, fromDay: string): Promise<number> {
    return check(
      await this.sb.rpc("future_duties", {
        p_soldier: soldierId,
        p_from: fromDay,
      }),
    ) as number;
  }

  async resetUserPassword(userId: string, password: string) {
    maybe(
      await this.sb.rpc("reset_user_password", {
        p_user: userId,
        p_password: password,
      }),
    );
  }

  async setCommanderGaf(userId: string, gafId: string | null): Promise<void> {
    check(
      await this.sb.rpc("set_commander_gaf", { p_user: userId, p_gaf: gafId }),
    );
  }

  async renameUser(userId: string, username: string): Promise<void> {
    run(
      await this.sb.rpc("rename_user", {
        p_user: userId,
        p_username: username,
      }),
    );
  }

  async deleteUser(userId: string) {
    return check(await this.sb.rpc("delete_user", { p_user: userId })) as
      "deleted" | "closed";
  }

  async setUserLocked(userId: string, locked: boolean) {
    maybe(
      await this.sb.rpc("set_user_locked", {
        p_user: userId,
        p_locked: locked,
      }),
    );
  }

  async setUserSoldier(userId: string, soldierId: string | null) {
    maybe(
      await this.sb.rpc("set_user_soldier", {
        p_user: userId,
        p_soldier: soldierId,
      }),
    );
  }

  async unpublishCycle(cycleId: string) {
    return Number(
      check(await this.sb.rpc("unpublish_cycle", { p_cycle: cycleId })),
    );
  }

  async markInvitesSent(soldierIds: string[]) {
    run(await this.sb.rpc("mark_invites_sent", { p_soldiers: soldierIds }));
  }

  async createSoldierInvites(soldierIds: string[], days: number) {
    return check(
      await this.sb.rpc("create_soldier_invites", {
        p_soldiers: soldierIds,
        p_days: days,
      }),
    ) as { soldier_id: string; code: string }[];
  }

  async revokeSoldierInvites(soldierIds: string[]) {
    return Number(
      check(
        await this.sb.rpc("revoke_soldier_invites", { p_soldiers: soldierIds }),
      ),
    );
  }

  async soldierAccounts(): Promise<SoldierAccount[]> {
    return check(
      await this.sb.rpc("soldier_account_status"),
    ) as SoldierAccount[];
  }

  async redeemInvite(code: string, username: string, password: string) {
    return check(
      await this.sb.rpc("redeem_invite", {
        p_code: code,
        p_username: username,
        p_password: password,
      }),
    ) as string;
  }

  async myDuties(): Promise<MyDuty[]> {
    return (check(await this.sb.rpc("my_duties")) as MyDuty[]).map((d) => ({
      ...d,
      points: Number(d.points),
    }));
  }

  async swapOptions(assignmentId: string): Promise<SwapOptions> {
    return check(
      await this.sb.rpc("swap_options", { p_assignment: assignmentId }),
    ) as SwapOptions;
  }

  async requestSwap(
    assignmentId: string,
    targetSoldierId: string,
    counterAssignmentId: string | null = null,
  ): Promise<string> {
    return check(
      await this.sb.rpc("request_swap", {
        p_assignment: assignmentId,
        p_target: targetSoldierId,
        p_counter: counterAssignmentId,
      }),
    ) as string;
  }

  async answerSwap(requestId: string, accept: boolean) {
    return check(
      await this.sb.rpc("answer_swap", {
        p_request: requestId,
        p_accept: accept,
      }),
    ) as { status: string; reason?: string };
  }

  async cancelSwap(requestId: string) {
    maybe(await this.sb.rpc("cancel_swap", { p_request: requestId }));
  }

  async decideSwap(requestId: string, approve: boolean, reason: string | null = null) {
    return check(
      await this.sb.rpc("decide_swap", { p_request: requestId, p_approve: approve, p_reason: reason }),
    ) as { status: string; reason?: string };
  }

  async mySwaps(): Promise<MySwap[]> {
    return check(await this.sb.rpc("my_swaps")) as MySwap[];
  }

  async logSwapAttempt(
    assignmentId: string,
    kind: SwapAttemptKind,
    tab: "handover" | "mutual" | null = null,
    targetSoldierId: string | null = null,
    reason: string | null = null,
  ): Promise<void> {
    try {
      await this.sb.rpc("log_swap_attempt", {
        p_assignment: assignmentId,
        p_kind: kind,
        p_tab: tab,
        p_target: targetSoldierId,
        p_reason: reason,
      });
    } catch {
      /* keeping a try is never in the employee's way */
    }
  }

  async swapAttempts(cycleId: string): Promise<SwapAttemptRow[]> {
    return check(await this.sb.rpc("swap_attempts_log", { p_cycle: cycleId })) as SwapAttemptRow[];
  }

  async swapLog(): Promise<SwapLogRow[]> {
    return check(await this.sb.rpc("swap_log")) as SwapLogRow[];
  }

  async myInputOptions(): Promise<InputOptions> {
    return check(await this.sb.rpc("my_input_options")) as InputOptions;
  }

  async myRequests(): Promise<MyRequests> {
    return check(await this.sb.rpc("my_requests")) as MyRequests;
  }

  async myCycle(): Promise<MyCycle | null> {
    return (check(await this.sb.rpc("my_cycle")) as MyCycle | null) ?? null;
  }

  async myProfile(): Promise<MyProfile | null> {
    return (check(await this.sb.rpc("my_profile")) as MyProfile | null) ?? null;
  }

  async requestProfileFix(field: string, current: string | null, text: string) {
    maybe(
      await this.sb.rpc("request_profile_fix", {
        p_field: field,
        p_current: current,
        p_text: text,
      }),
    );
  }

  async profileFixes(soldierId?: string): Promise<StaffFixRequest[]> {
    let q = this.sb
      .from("profile_fix_requests")
      .select(
        "id, soldier_id, field, current, requested, status, reply, created_at, handled_at",
      )
      .eq("status", "open")
      .order("created_at");
    if (soldierId) q = q.eq("soldier_id", soldierId);
    return check(await q) as StaffFixRequest[];
  }

  async handleProfileFix(
    id: string,
    status: "fixed" | "dismissed",
    reply: string,
  ) {
    maybe(
      await this.sb.rpc("handle_profile_fix", {
        p_id: id,
        p_status: status,
        p_reply: reply,
      }),
    );
  }

  async myRange(): Promise<MyRange | null> {
    return (check(await this.sb.rpc("my_range")) as MyRange | null) ?? null;
  }

  async updateMyRange(lastIso: string): Promise<string> {
    return check(
      await this.sb.rpc("update_my_range", { p_last: lastIso }),
    ) as string;
  }

  async plannedRanges(): Promise<PlannedRange[]> {
    const today = new Date().toLocaleDateString("en-CA", {
      timeZone: "Asia/Jerusalem",
    });
    const rows = check(
      await this.sb
        .from("planned_ranges")
        .select("id, day, starts, ends, place, note")
        .gte("day", today)
        .order("day")
        .order("starts"),
    ) as PlannedRange[];
    return rows.map((r) => ({
      ...r,
      starts: r.starts?.slice(0, 5) ?? null,
      ends: r.ends?.slice(0, 5) ?? null,
    }));
  }

  async savePlannedRange(r: PlannedRangeInput) {
    const row = {
      day: r.day,
      starts: r.starts || null,
      ends: r.ends || null,
      place: r.place?.trim() || null,
      note: r.note?.trim() || null,
    };
    if (r.id)
      maybe(await this.sb.from("planned_ranges").update(row).eq("id", r.id));
    else maybe(await this.sb.from("planned_ranges").insert(row));
  }

  async deletePlannedRange(id: string) {
    maybe(await this.sb.from("planned_ranges").delete().eq("id", id));
  }

  async submitExemption(
    typeId: string,
    from: string,
    to: string,
    taskTypeIds?: string[],
  ) {
    maybe(
      await this.sb.rpc("submit_exemption", {
        p_type: typeId,
        p_start: from,
        p_end: to,
        p_tasks: taskTypeIds?.length ? taskTypeIds : null,
      }),
    );
  }

  async withdrawMyExemption(id: string) {
    maybe(await this.sb.rpc("withdraw_my_exemption", { p_id: id }));
  }

  async addMyDateBlock(day: string, reason: string) {
    maybe(
      await this.sb.rpc("add_my_date_block", { p_day: day, p_reason: reason }),
    );
  }

  async cancelMyDateBlock(id: string) {
    maybe(await this.sb.rpc("cancel_my_date_block", { p_id: id }));
  }

  async addMyAbsence(
    typeId: string,
    from: string,
    to: string,
    reason?: string,
  ) {
    maybe(
      await this.sb.rpc("add_my_absence", {
        p_type: typeId,
        p_from: from,
        p_to: to,
        p_reason: reason?.trim() || null,
      }),
    );
  }

  async cancelMyAbsence(id: string) {
    maybe(await this.sb.rpc("cancel_my_absence", { p_id: id }));
  }

  async unitDashboard(mine = false): Promise<UnitDashboard> {
    return check(
      await this.sb.rpc("unit_dashboard", { p_mine: mine }),
    ) as UnitDashboard;
  }

  async myNotifications(): Promise<AppNotification[]> {
    return check(await this.sb.rpc("my_notifications")) as AppNotification[];
  }

  async markNotificationsRead(ids: string[] | null) {
    maybe(await this.sb.rpc("mark_notifications_read", { p_ids: ids }));
  }

  async ackNotification(id: string) {
    maybe(await this.sb.rpc("ack_notification", { p_id: id }));
  }

  async vapidPublicKey() {
    return (
      (check(await this.sb.rpc("vapid_public_key")) as string | null) ?? null
    );
  }

  async savePushSubscription(s: {
    endpoint: string;
    p256dh: string;
    auth: string;
  }) {
    maybe(
      await this.sb.rpc("save_push_subscription", {
        p_endpoint: s.endpoint,
        p_p256dh: s.p256dh,
        p_auth: s.auth,
        p_user_agent: navigator.userAgent,
      }),
    );
  }

  async deletePushSubscription(endpoint: string) {
    maybe(
      await this.sb.rpc("delete_push_subscription", { p_endpoint: endpoint }),
    );
  }

  async scoringRules(): Promise<ScoringRules> {
    const { data, error } = await this.sb.rpc("scoring_rules");
    if (error) throw error;
    const r = data as ScoringRules;
    return {
      ...r,
      tasks: r.tasks.map((t) => ({ ...t, weight: Number(t.weight) })),
      additions: r.additions
        .map((a) => ({ ...a, value: Number(a.value) }))
        .filter((a) => a.value > 0),
      surprise_multiplier: Number(r.surprise_multiplier),
      load_roles: (r.load_roles ?? []).map((l) => ({
        ...l,
        factor: Number(l.factor),
      })),
      fairness_tolerance_pct: Number(r.fairness_tolerance_pct),
    };
  }

  async ackDuties(assignmentIds: string[]): Promise<number> {
    return check(
      await this.sb.rpc("ack_duties", { p_ids: assignmentIds }),
    ) as number;
  }

  async staffAck(assignmentId: string) {
    maybe(await this.sb.rpc("staff_ack", { p_assignment: assignmentId }));
  }

  async unackedDuties(hours = 72, cycleId?: string): Promise<UnackedDuty[]> {
    return check(
      await this.sb.rpc("unacked_duties", { p_hours: hours, p_cycle: cycleId ?? null }),
    ) as UnackedDuty[];
  }

  async dutyMessage(q: {
    soldierId?: string;
    assignmentId?: string;
    cycleId?: string;
  }): Promise<DutyMessage> {
    return check(
      await this.sb.rpc("duty_message", {
        p_soldier: q.soldierId ?? null,
        p_assignment: q.assignmentId ?? null,
        p_cycle: q.cycleId ?? null,
      }),
    ) as DutyMessage;
  }

  async noAccountDuties(cycleId: string): Promise<NoAccountRow[]> {
    return check(
      await this.sb.rpc("no_account_duties", { p_cycle: cycleId }),
    ) as NoAccountRow[];
  }

  async myScores(): Promise<MyScore[]> {
    return (check(await this.sb.rpc("my_scores")) as MyScore[]).map((x) => ({
      ...x,
      points: Number(x.points),
      credit: x.credit == null ? null : Number(x.credit),
      group_mean: x.group_mean === null ? null : Number(x.group_mean),
    }));
  }
}
