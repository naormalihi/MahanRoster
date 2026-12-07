import CheckCircleIcon from "@mui/icons-material/CheckCircle";
import MoreVertIcon from "@mui/icons-material/MoreVert";
import PlayArrowIcon from "@mui/icons-material/PlayArrow";
import RefreshIcon from "@mui/icons-material/Refresh";
import InfoIcon from "@mui/icons-material/InfoOutlined";
import ExpandMoreIcon from "@mui/icons-material/ExpandMore";
import PublishIcon from "@mui/icons-material/Publish";
import {
  Alert,
  AlertTitle,
  Box,
  Button,
  Chip,
  CircularProgress,
  Collapse,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  LinearProgress,
  Paper,
  Stack,
  Typography,
  IconButton,
  Tooltip,
  Menu,
  MenuItem,
  useMediaQuery,
  useTheme,
} from "@mui/material";
import { useCallback, useEffect, useRef, useState } from "react";
import { useAuth } from "../lib/auth";
import { isStaff } from "../lib/api";
import { useCycle } from "../lib/cycleContext";
import type { SlotRow } from "../lib/baseSchedule";
import type { TaskType } from "../lib/catalog";
import type { Cycle } from "../lib/cycles";
import { dayKey, dayLabel, TZ } from "../lib/dates";
import { UnpublishDialog, type UnpublishImpact } from "../components/UnpublishDialog";
import { WorkingOwl } from "../components/EmptyState";
import { REASON_LABEL } from "../lib/potential";
import { OFFLINE_TEXT, pollFailures } from "../lib/network";
import {
  JOB_STATUS_LABEL,
  poolName,
  poolNames,
  warningText,
  elapsed,
  isActive,
  looksStuck,
  mmss,
  topReasons,
  type PoolStats,
  type ScheduleJob,
  type UnfilledOut,
  typicalRunSeconds,
  jobErrorText,
} from "../lib/schedule";
import { useLiveTick } from "../lib/live";
import { CheckRow, ChecksCard } from "../components/DraftChecks";
import { shortGroupName } from "../lib/fairness";

const tsFmt = new Intl.DateTimeFormat("he-IL", { timeZone: TZ, day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false });
const fmtDate = (iso: string) => iso.slice(0, 10).split("-").reverse().join("/");
const fmtTs = (iso: string | null) => (iso ? tsFmt.format(new Date(iso)) : "—");
const dowFmt = new Intl.DateTimeFormat("he-IL", { timeZone: TZ, weekday: "short", day: "2-digit", month: "2-digit" });

function Loading() {
  return (
    <Box sx={{ py: 6, display: "grid", placeItems: "center" }}>
      <CircularProgress />
    </Box>
  );
}

function SetupHelp() {
  return (
    <Alert severity="warning">
      <AlertTitle>ההפעלה האוטומטית של מנוע השיבוץ עוד לא מוגדרת</AlertTitle>
      <Typography variant="body2" component="div">
        אפשר להריץ גם עכשיו: אחרי "הרצת שיבוץ", פתח ב-GitHub את <b>Actions › solve › Run workflow</b>. כדי שההרצה תתחיל לבד:
        <ol style={{ margin: "8px 0", paddingInlineStart: 20 }}>
          <li>
            ב-GitHub: Settings › Developer settings › Personal access tokens › <b>Fine-grained tokens</b> › Generate new token. Repository access: רק
            MahanRoster. Permissions › Repository › <b>Actions: Read and write</b>. תוקף: שנה.
          </li>
          <li>
            ב-Supabase: SQL Editor, להריץ (עם הטוקן במקום ה-X):
            <Box component="pre" dir="ltr" sx={{ bgcolor: "action.hover", p: 1, borderRadius: 1, fontSize: 12, overflowX: "auto", my: 0.5 }}>
              select vault.create_secret('XXXX', 'github_dispatch_token');
            </Box>
          </li>
        </ol>
        הטוקן נשמר מוצפן ב-Supabase Vault ולא עובר בדפדפן.
      </Typography>
    </Alert>
  );
}

function ActiveJob({ job, typical, onChanged }: { job: ScheduleJob; typical: number | null; onChanged: () => void }) {
  const { api } = useAuth();
  const [now, setNow] = useState(Date.now());
  const [resp, setResp] = useState<string | null>(null);
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  const stuck = looksStuck(job, now);
  useEffect(() => {
    if (!stuck) return;
    api!
      .dispatchResponse(job.id)
      .then((r) => setResp(r ? (r.status_code === 204 ? "GitHub קיבל את הבקשה" : `GitHub החזיר ${r.status_code ?? ""} ${r.error ?? r.body ?? ""}`) : null))
      .catch(() => setResp(null));
  }, [api, job.id, stuck]);

  return (
    <Paper variant="outlined" sx={{ p: { xs: 2, sm: 3 } }}>
      <Stack spacing={1.5}>
        <Stack direction="row" spacing={1} sx={{ alignItems: "center", flexWrap: "wrap", gap: 1 }}>
          <WorkingOwl />
          <Typography variant="h3" sx={{ flex: 1 }}>
            {job.status === "queued" ? "ממתין שמנוע השיבוץ יתחיל" : job.kind === "update" ? "מעדכן את השיבוץ" : "מנוע השיבוץ רץ"}
          </Typography>
          {job.status === "running" && job.params.slots ? (
            <Typography variant="body2" sx={{ fontWeight: 700 }} title="משבצות שאוישו עד עכשיו מתוך כל המשבצות">
              {job.params.attempts && job.params.attempts > 1 && job.params.phase !== "floor" && job.params.phase !== "balance" ? `ניסיון ${job.params.attempt ?? 1} מתוך ${job.params.attempts} · ` : ""}
              {`\u2066${job.params.staffed ?? 0}/${job.params.slots}\u2069`} שובצו
              {job.params.months && job.params.months > 1 ? ` · חודש ${Math.min((job.params.month ?? 0) + 1, job.params.months)} מתוך ${job.params.months}` : ""}
              <Typography component="span" variant="caption" color="text.secondary" sx={{ display: "block", fontWeight: 400 }}>
                {job.params.phase === "floor"
                  ? "שלב אחרון: המנוע מחפש את מינימום החריגות על כל המחזור, ומוכיח אותו"
                  : job.params.phase === "balance"
                    ? "שלב אחרון: איזון הניקוד בתוך מינימום החריגות"
                    : job.params.phase === "polishing"
                      ? "ליטוש: המנוע מאזן את הקבוצות על פני כל המחזור"
                      : job.params.phase === "improving"
                        ? "נמצא שיבוץ – המנוע משפר את האיזון בין העובדים"
                        : "המנוע מחפש שיבוץ"}
                {job.params.best ? ` · הטוב עד עכשיו: ${job.params.best}` : ""}
              </Typography>
            </Typography>
          ) : null}
          <Typography variant="body2" color="text.secondary">
            {mmss(elapsed(job.started_at ?? job.created_at, now))}
          </Typography>
        </Stack>
        <LinearProgress variant={job.status === "running" ? "determinate" : "indeterminate"} value={job.progress} />
        <Typography variant="body2" color="text.secondary">
          {job.status === "queued"
            ? "ההרצה מתחילה בדרך כלל תוך דקה."
            : job.kind === "update"
              ? `הפוטנציאל חושב מחדש. המנוע בודק את הטיוטה חודש אחרי חודש: חודש שהכול בו עדיין חוקי נשאר כמו שהוא, וחודש שהשתנה בו משהו משובץ מחדש מהטיוטה. בסוף – ליטוש האיזון.${typical ? ` בהרצות הקודמות זה לקח בממוצע ${mmss(Math.round(typical))}.` : ""} אפשר לסגור את הדף ולחזור.`
              : `המנוע משבץ חודש אחרי חודש.${typical ? ` בהרצות הקודמות זה לקח בממוצע ${mmss(Math.round(typical))}.` : ""} אפשר לסגור את הדף ולחזור.`}
        </Typography>
        {stuck && (
          <Alert severity="warning">
            ההרצה עוד לא התחילה.{" "}
            {job.params.dispatch === "sent"
              ? resp ?? "בקשת ההפעלה נשלחה ל-GitHub."
              : job.params.dispatch === "no_token"
                ? "חסר טוקן GitHub ב-Vault, ולכן לא נשלחה בקשת הפעלה."
                : "ההפעלה האוטומטית לא זמינה."}{" "}
            אפשר להפעיל ידנית ב-GitHub: Actions › solve › Run workflow.
          </Alert>
        )}
        <Stack direction="row" spacing={1}>
          {job.status === "queued" && (
            <Button
              onClick={async () => {
                await api!.redispatchSchedule(job.id);
                onChanged();
              }}
            >
              שליחת בקשת הפעלה שוב
            </Button>
          )}
          <Button
            color="error"
            onClick={async () => {
              await api!.cancelScheduleJob(job.id);
              onChanged();
            }}
          >
            ביטול ההרצה
          </Button>
        </Stack>
      </Stack>
    </Paper>
  );
}

/** A fairness group of the run: the short name and the spread; the details on a tap (2.96.2). */
function PoolRow({ p, name }: { p: PoolStats; name: string }) {
  const [open, setOpen] = useState(false);
  const short = shortGroupName(name);
  const cats = name.split(" · ").slice(1).join(" · ").split(" + ").filter(Boolean);
  const cell = (label: string, value: string | number) => (
    <Box sx={{ textAlign: "center", minWidth: 0 }}>
      <Typography variant="caption" color="text.secondary" sx={{ display: "block" }} noWrap>
        {label}
      </Typography>
      <Typography sx={{ fontWeight: 700, fontSize: 14 }}>{value}</Typography>
    </Box>
  );
  return (
    <Box sx={{ borderBottom: 1, borderColor: "divider", "&:last-of-type": { borderBottom: 0 } }}>
      <Box
        component="button"
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        sx={{ all: "unset", boxSizing: "border-box", width: "100%", display: "flex", alignItems: "center", gap: 1, px: 1, py: 1, cursor: "pointer", borderRadius: 1.5, "&:hover": { bgcolor: "action.hover" } }}
      >
        <Box sx={{ flex: 1, minWidth: 0 }}>
          <Typography noWrap sx={{ fontSize: 14, fontWeight: 500 }}>
            {short}
          </Typography>
          <Typography variant="caption" color="text.secondary">
            {p.soldiers} עובדים
          </Typography>
        </Box>
        <Typography variant="body2" color="text.secondary" sx={{ whiteSpace: "nowrap" }}>
          ממוצע {p.mean_after.toFixed(1)}
        </Typography>
        <ExpandMoreIcon fontSize="small" sx={{ color: "text.disabled", transform: open ? "rotate(180deg)" : undefined, transition: "transform .15s" }} />
      </Box>
      <Collapse in={open} unmountOnExit>
        <Box sx={{ px: 1, pb: 1.5 }}>
          <Box sx={{ display: "grid", gridTemplateColumns: "repeat(3, minmax(0, 1fr))", rowGap: 1, py: 1, borderTop: 1, borderColor: "divider" }}>
            {cell("מינ׳", p.min_after.toFixed(1))}
            {cell("ממוצע", p.mean_after.toFixed(1))}
            {cell("מקס׳", p.max_after.toFixed(1))}
            {cell("ממוצע לפני", p.mean_before.toFixed(1))}
            {cell("מקס׳ סופ״ש", p.max_weekends)}
            {cell("מקס׳ עתודות", p.max_reserves)}
          </Box>
          {cats.length > 1 && (
            <Stack direction="row" useFlexGap spacing={0.5} sx={{ flexWrap: "wrap" }}>
              {cats.map((c) => (
                <Chip key={c} size="small" variant="outlined" label={c} sx={{ maxWidth: "100%", color: "text.secondary", borderColor: "divider" }} />
              ))}
            </Stack>
          )}
        </Box>
      </Collapse>
    </Box>
  );
}

/** One duty left empty: when, what, what is missing; why on a tap. */
function UnfilledRow({ u, slot, task }: { u: UnfilledOut; slot: SlotRow | undefined; task: string }) {
  const [open, setOpen] = useState(false);
  const why = topReasons(u.reasons, REASON_LABEL);
  return (
    <Box sx={{ borderBottom: 1, borderColor: "divider", "&:last-of-type": { borderBottom: 0 } }}>
      <Box sx={{ display: "flex", alignItems: "center", gap: 1, px: 1, minHeight: 40 }}>
        <Box sx={{ width: 8, height: 8, borderRadius: "50%", flexShrink: 0, bgcolor: u.role === "performer" ? "error.main" : "warning.main" }} />
        <Typography variant="body2" noWrap sx={{ flex: 1, minWidth: 0 }}>
          {slot ? `${dowFmt.format(new Date(slot.starts_at))} · ${task}` : "משבצת שנמחקה"}
        </Typography>
        <Typography variant="body2" sx={{ whiteSpace: "nowrap", color: u.role === "performer" ? "error.main" : "warning.main", fontWeight: 600 }}>
          {u.missing} {u.role === "performer" ? "מבצע" : "עתודה"}
        </Typography>
        <IconButton size="small" aria-label="למה" aria-expanded={open} onClick={() => setOpen((o) => !o)} sx={{ color: open ? "primary.main" : "text.secondary" }}>
          <InfoIcon fontSize="small" />
        </IconButton>
      </Box>
      <Collapse in={open} unmountOnExit>
        <Typography variant="caption" color="text.secondary" sx={{ display: "block", bgcolor: "action.hover", borderRadius: 1, px: 1, py: 0.75, mx: 1, mb: 1 }}>
          {u.eligible_count} זכאים. {why ? `למה אחרים לא מתאימים: ${why}` : ""}
        </Typography>
      </Collapse>
    </Box>
  );
}

/** The run's outcome, in the cards of the draft screen (2.96.2): staffing and the comparison, the
 * notes folded, the groups and the empty duties as rows that open. */
function Result({ job, slots, tasks, pools, names }: { job: ScheduleJob; slots: Map<string, SlotRow>; tasks: Map<string, TaskType>; pools: Map<string, string>; names: Map<string, string> }) {
  const [notesOpen, setNotesOpen] = useState(false);
  const slotLabel = (id: string) => {
    const k = slots.get(id);
    return k ? `${tasks.get(k.task_type_id)?.name ?? "משימה"} (${dayLabel(k.starts_at)})` : "משבצת שנמחקה";
  };
  const unfilled = job.unfilled ?? [];
  const missingP = unfilled.filter((u) => u.role === "performer").reduce((n, u) => n + u.missing, 0);
  const missingR = unfilled.filter((u) => u.role === "reserve").reduce((n, u) => n + u.missing, 0);
  const ok = job.status === "done";
  const warnings = job.warnings ?? [];
  const outcome = warnings.find((w) => w.startsWith("נמצא שיבוץ פחות טוב מהטיוטה") || w.startsWith("נבחר הטוב מבין"));
  const kept = outcome?.startsWith("נמצא שיבוץ פחות טוב");
  const notes = warnings.filter((w) => w !== outcome);
  const when = `${fmtTs(job.finished_at)}${job.wall_time ? ` · ${shortMinutes(job.wall_time)}` : ""}`;

  if (!ok)
    return (
      <Alert severity="error">
        ההרצה נכשלה ({when}). {jobErrorText(job.error?.split("\n").slice(-2).join(" ") || job.result_status, job.diagnosis)}
      </Alert>
    );
  return (
    <Stack spacing={1.5}>
      <ChecksCard title="תוצאת ההרצה" summary={{ tone: "default", text: when }}>
        <CheckRow
          tone={missingP ? "error" : missingR ? "warning" : "success"}
          title="איוש"
          value={missingP || missingR ? [missingP ? `חסרים ${missingP} מבצעים` : "", missingR ? `${missingR} עתודות` : ""].filter(Boolean).join(" · ") : "✓ הכול מאויש"}
        />
        {outcome && <CheckRow tone={kept ? "default" : "success"} title="ניסיונות" value={kept ? "הטיוטה נשמרה" : outcome.replace(/^נבחר הטוב מבין (\d+) ניסיונות.*$/, "✓ הטוב מבין $1")} />}
        {outcome && (
          <Typography variant="caption" color="text.secondary" sx={{ display: "block", px: 1, pb: 0.5 }}>
            {outcome}
          </Typography>
        )}
        {notes.length > 0 && (
          <>
            <CheckRow tone="default" title="הערות" value={`${notes.length}`} onClick={() => setNotesOpen((o) => !o)} />
            <Collapse in={notesOpen} unmountOnExit>
              <Stack spacing={0.5} sx={{ px: 1, pb: 1 }}>
                {notes.slice(0, 20).map((w, i) => (
                  <Typography key={i} variant="caption" color="text.secondary">
                    • {warningText(w, slotLabel, (id) => names.get(id) ?? "עובד לא מוכר", REASON_LABEL, (id) => slots.has(id))}
                  </Typography>
                ))}
                {notes.length > 20 && (
                  <Typography variant="caption" color="text.secondary">
                    ועוד {notes.length - 20}.
                  </Typography>
                )}
              </Stack>
            </Collapse>
          </>
        )}
      </ChecksCard>

      {unfilled.length > 0 && (
        <ChecksCard title="לא אוישו" summary={{ tone: missingP ? "error" : "warning", text: `${unfilled.length} משבצות` }}>
          {unfilled.map((u, i) => {
            const k = slots.get(u.slot_id);
            return <UnfilledRow key={i} u={u} slot={k} task={k ? (tasks.get(k.task_type_id)?.name ?? "משימה") : ""} />;
          })}
        </ChecksCard>
      )}

      {job.pools && job.pools.length > 0 && (
        <ChecksCard title="איזון לפי קבוצה" summary={{ tone: "default", text: "ניקוד צפוי" }}>
          {job.pools.map((p) => (
            <PoolRow key={p.population} p={p} name={poolName(pools, p.population)} />
          ))}
        </ChecksCard>
      )}
    </Stack>
  );
}

/** The cycle's earlier runs, one line each. */
function RunHistory({ jobs }: { jobs: ScheduleJob[] }) {
  const kind = (j: ScheduleJob) => (j.params as { alternative_of?: string }).alternative_of ? "הוחלף בבחירה" : j.kind === "update" ? "עדכון" : j.kind === "full" ? "מלא" : j.kind === "stability" ? "יציבות" : "סימולציה";
  return (
    <ChecksCard title="הרצות קודמות">
      {jobs.map((j) => {
        const missing = j.unfilled ? j.unfilled.reduce((n, u) => n + u.missing, 0) : null;
        const tone = j.status === "failed" ? "error" : j.status === "done" ? (missing ? "warning" : "success") : "default";
        return (
          <CheckRow
            key={j.id}
            tone={tone}
            title={`${fmtTs(j.created_at)} · ${kind(j)}`}
            value={j.status !== "done" ? JOB_STATUS_LABEL[j.status] : `${j.wall_time ? shortMinutes(j.wall_time) : ""}${missing ? ` · ${missing} חסרים` : ""}`}
          />
        );
      })}
    </ChecksCard>
  );
}

/**
 * The engine's status card at the top of the scheduling screen: a run in progress, the draft that is
 * ready (re-run and run details in the ⋮ menu), or – before any run, or after a failed one – the run
 * button with what it does. onDone fires when a run finishes, so the draft below reloads.
 */
/** "3 דק׳" – for the two run buttons side by side on a phone */
function shortMinutes(seconds: number): string {
  const m = Math.round(seconds / 60);
  return m < 1 ? "פחות מדקה" : `${m} דק׳`;
}

export function SchedulePage({ onDone, onPublish }: { onDone?: () => void; onPublish?: (() => void) | null } = {}) {
  const live = useLiveTick();
  const { api, me } = useAuth();
  const [cycles, setCycles] = useState<Cycle[] | null>(null);
  const { cycleId, reload: reloadCycle } = useCycle();
  const [tasks, setTasks] = useState<Map<string, TaskType>>(new Map());
  const [slots, setSlots] = useState<SlotRow[] | null>(null);
  const [jobs, setJobs] = useState<ScheduleJob[] | null>(null);
  const [configured, setConfigured] = useState<boolean | null>(null);
  const [confirm, setConfirm] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pools, setPools] = useState<Map<string, string>>(new Map());
  const [names, setNames] = useState<Map<string, string>>(new Map());
  useEffect(() => {
    api!.soldiers().then((s) => setNames(new Map(s.map((x) => [x.id, x.full_name])))).catch(() => setNames(new Map()));
  }, [api, live]);

  useEffect(() => {
    if (!cycleId) return;
    api!.snapshotSoldiers(cycleId).then((sn) => setPools(poolNames(sn))).catch(() => setPools(new Map()));
  }, [api, cycleId, jobs?.length, live]);

  useEffect(() => {
    // whether the automatic start is set up is a staff question; a reader just watches
    Promise.all([api!.cycles(), api!.taskTypes(), isStaff(me) ? api!.dispatchConfigured() : Promise.resolve(null)])
      .then(([c, t, conf]) => {
        setCycles(c);
        setTasks(new Map(t.map((x) => [x.id, x])));
        setConfigured(conf);
      })
      .catch((e) => setError((e as Error).message));
  }, [api, me, live]);

  // a dropped connection during a run is retried quietly; it shows only if it lasts
  const polls = useRef(pollFailures());
  const loadJobs = useCallback(async () => {
    if (!cycleId) return;
    try {
      setJobs(await api!.scheduleJobs(cycleId));
      polls.current.ok();
      setError((err) => (err === OFFLINE_TEXT ? null : err));
    } catch (e) {
      const text = polls.current.fail(e);
      if (text) setError(text);
    }
  }, [api, cycleId]);

  // another cycle: start empty; a live change: load over what is shown
  useEffect(() => {
    setJobs(null);
    setSlots(null);
  }, [cycleId]);
  useEffect(() => {
    if (!cycleId) return;
    void loadJobs();
    api!.cycleSlots(cycleId).then(setSlots).catch((e) => setError((e as Error).message));
  }, [api, cycleId, loadJobs, live]);

  const active = jobs?.find(isActive);
  useEffect(() => {
    if (!active) return;
    const t = setInterval(() => void loadJobs(), 4000);
    return () => clearInterval(t);
  }, [active, loadJobs]);
  // a run that just finished: the draft below reloads
  const wasActive = useRef(false);
  useEffect(() => {
    if (wasActive.current && jobs && !active) onDone?.();
    wasActive.current = !!active;
  }, [active, jobs, onDone]);
  const [menu, setMenu] = useState<HTMLElement | null>(null);
  const [details, setDetails] = useState(false);
  const phone = useMediaQuery(useTheme().breakpoints.down("sm"));
  const [unpublishing, setUnpublishing] = useState<UnpublishImpact | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  /** Unpublish lives in the card's menu: what it would undo is counted when it's asked for. */
  async function askUnpublish() {
    setMenu(null);
    try {
      const as = await api!.draftAssignments(cycleId);
      const now = Date.now();
      setUnpublishing({
        assignments: as.filter((a) => a.status === "assigned" || a.status === "reserve_idle").length,
        nextWeek: (slots ?? []).filter((s) => Date.parse(s.starts_at) - now < 7 * 86_400_000).length,
      });
    } catch (e) {
      setError((e as Error).message);
    }
  }

  const [taking, setTaking] = useState(false);
  /** the run kept the draft – take its own best anyway (2.96.1) */
  async function takeAlternative(jobId: string) {
    setTaking(false);
    setError(null);
    try {
      await api!.applyJobAlternative(jobId);
      await loadJobs();
      onDone?.();
    } catch (e) {
      setError((e as Error).message);
    }
  }
  async function run(kind: "full" | "update" = "full") {
    setConfirm(false);
    setError(null);
    try {
      await api!.requestSchedule(cycleId, kind);
      await loadJobs();
      setCycles(await api!.cycles());
      void reloadCycle();
    } catch (e) {
      setError((e as Error).message);
    }
  }

  if (!cycles) return error ? <Alert severity="error">{error}</Alert> : <Loading />;
  const cycle = cycles.find((c) => c.id === cycleId);
  // a repair of the published board (3.6.4) has its own card in the draft – not "the run" of the cycle
  const last = jobs?.find((j) => !isActive(j) && j.kind !== "repair");
  // a published cycle keeps showing its published run, even when a later run failed
  const shown = last?.status === "done" ? last : (jobs?.find((j) => j.status === "done" && j.kind !== "repair") ?? last);
  const slotMap = new Map((slots ?? []).map((s) => [s.id, s]));

  return (
    <Stack spacing={2}>
      {error && <Alert severity="error">{error}</Alert>}
      {notice && (
        <Alert severity="success" onClose={() => setNotice(null)}>
          {notice}
        </Alert>
      )}
      {!cycle ? (
        <Alert severity="info">צריך קודם ליצור מחזור בניהול המחזורים.</Alert>
      ) : (
        <>
          {configured === false && <SetupHelp />}
          {!jobs ? (
            <Loading />
          ) : active ? (
            <ActiveJob job={active} typical={typicalRunSeconds(jobs ?? [], active.kind)} onChanged={loadJobs} />
          ) : last && (last.status === "done" || cycle.status === "published" || cycle.status === "closed") ? (
            <Paper variant="outlined" sx={{ p: { xs: 1.5, sm: 2 } }}>
              <Stack direction="row" spacing={1.5} sx={{ alignItems: "center" }}>
                <CheckCircleIcon color="success" />
                <Box sx={{ flex: 1, minWidth: 0 }}>
                  <Typography sx={{ fontWeight: 700 }}>
                    {cycle.status === "published" || cycle.status === "closed" ? "הלוח פורסם" : "טיוטה מוכנה"}
                  </Typography>
                  {cycle.status === "published" && (
                    <Typography variant="body2" color="text.secondary">
                      {cycle.published_at ? `פורסם ב-${fmtDate(cycle.published_at)} · ` : ""}נעול – שינויים נעשים בתפעול. פטורים והיעדרויות אפשר עדיין להזין.
                    </Typography>
                  )}
                  <Typography variant="caption" color="text.secondary">
                    הרצה אחרונה {fmtTs(shown!.finished_at ?? shown!.created_at)}
                    {shown!.wall_time ? ` · ${Math.round(shown!.wall_time)} ש׳` : ""}
                    {shown!.unfilled?.length ? ` · ${shown!.unfilled.reduce((n, u) => n + u.missing, 0)} לא אוישו` : ""}
                  </Typography>
                </Box>
                <IconButton aria-label="פעולות על ההרצה" onClick={(e) => setMenu(e.currentTarget)}>
                  <MoreVertIcon />
                </IconButton>
                <Menu anchorEl={menu} open={!!menu} onClose={() => setMenu(null)}>
                  <MenuItem
                    onClick={() => {
                      setMenu(null);
                      setDetails(true);
                    }}
                  >
                    פרטי ההרצה וההיסטוריה
                  </MenuItem>
                  {cycle.status === "published" && me?.roles.includes("coordinator") && (() => {
                    const started = cycle.start_date <= dayKey(new Date()) || (slots ?? []).some((s) => Date.parse(s.starts_at) <= Date.now());
                    return (
                      <MenuItem disabled={started} onClick={() => void askUnpublish()} sx={{ color: "error.main", whiteSpace: "normal", maxWidth: 280 }}>
                        <Box>
                          ביטול פרסום
                          <Typography variant="caption" color="text.secondary" sx={{ display: "block" }}>
                            {started ? "המחזור כבר התחיל – שינויים בתפעול השוטף" : "מחזיר לטיוטה כדי לתקן ולפרסם שוב"}
                          </Typography>
                        </Box>
                      </MenuItem>
                    );
                  })()}
                </Menu>
              </Stack>
              {last.status === "failed" && (
                <Alert severity="warning" sx={{ mt: 1.5 }}>
                  הרצה מ-{fmtTs(last.finished_at ?? last.created_at)} נכשלה, והלוח המפורסם לא השתנה. הפרטים בתפריט ⋮ ← פרטי ההרצה.
                  {cycle.status === "published" && " כדי להריץ שוב: ⋮ ← ביטול פרסום."}
                </Alert>
              )}
              {(() => {
                // the outcome of the attempts and of the comparison with the draft, in one line (2.96.1)
                const best = last.status === "done" ? last.warnings?.find((w) => w.startsWith("נבחר הטוב מבין")) : undefined;
                const kept = last.status === "done" ? last.warnings?.find((w) => w.startsWith("נמצא שיבוץ פחות טוב מהטיוטה")) : undefined;
                if (!best && !kept) return null;
                return (
                  <Alert
                    severity={kept ? "info" : "success"}
                    sx={{ mt: 1.5 }}
                    action={
                      kept && last.alternative && cycle?.status !== "published" && cycle?.status !== "closed" ? (
                        <Button color="inherit" size="small" onClick={() => setTaking(true)} sx={{ whiteSpace: "nowrap" }}>
                          להחליף בכל זאת
                        </Button>
                      ) : undefined
                    }
                  >
                    {kept ?? best}
                  </Alert>
                );
              })()}
              {last.kind === "update" && last.warnings?.[0]?.startsWith("עדכון שיבוץ:") && (
                <Alert severity="success" sx={{ mt: 1.5 }}>
                  {last.warnings[0].replace("עדכון שיבוץ:", "העדכון הסתיים:")}.
                </Alert>
              )}
              {cycle.status !== "published" && cycle.status !== "closed" && !!slots?.length && (
                <Stack spacing={1} sx={{ mt: 1.5 }}>
                  {onPublish && (
                    <Button variant="contained" size="large" startIcon={<PublishIcon />} onClick={onPublish} fullWidth>
                      פרסום
                    </Button>
                  )}
                  <Stack direction="row" spacing={1} sx={{ alignItems: "center" }}>
                    <Button
                      variant={onPublish ? "outlined" : "contained"}
                      startIcon={<RefreshIcon />}
                      onClick={() => void run("update")}
                      sx={{ flex: 1, whiteSpace: "nowrap" }}
                    >
                      עדכון · {shortMinutes(typicalRunSeconds(jobs ?? [], "update") ?? 120)}
                    </Button>
                    <Button variant="outlined" onClick={() => setConfirm(true)} sx={{ flex: 1, whiteSpace: "nowrap" }}>
                      מלא מחדש · {shortMinutes(typicalRunSeconds(jobs ?? [], "full") ?? 420)}
                    </Button>
                    <Tooltip
                      enterTouchDelay={0}
                      leaveTouchDelay={8000}
                      title={
                        <>
                          <b>עדכון</b> – יוצא מהטיוטה הנוכחית: מסיר רק שיבוצים שכבר לא חוקיים, משבץ את מה שחסר ומאזן מחדש. שינויים ידניים נשמרים.
                          <br />
                          <b>מלא מחדש</b> – מתחיל מאפס ומחליף את כל הטיוטה. אחרי שינוי גדול בלוח המשימות או בכוח האדם.
                        </>
                      }
                    >
                      <IconButton size="small" aria-label="מה ההבדל">
                        <InfoIcon fontSize="small" />
                      </IconButton>
                    </Tooltip>
                  </Stack>
                </Stack>
              )}
            </Paper>
          ) : (
            <>
          <Paper variant="outlined" sx={{ p: { xs: 2, sm: 3 } }}>
              <Stack spacing={1.5}>
                <Stack direction="row" spacing={1} sx={{ flexWrap: "wrap", gap: 1 }}>
                  <Chip label={slots ? `${slots.length} משבצות` : "…"} color={slots && !slots.length ? "warning" : "default"} />
                  <Chip
                    label={cycle.potential_computed_at ? "דרגות ואוכלוסיות נעולות" : "פוטנציאל לא חושב – יינעל בהרצה"}
                    color={cycle.potential_computed_at ? "default" : "warning"}
                    variant="outlined"
                  />
                </Stack>
                <Typography variant="body2" color="text.secondary">
                  המנוע משבץ מבצע ועתודה לכל משבצת, לפי כללי הזכאות, החפיפות והאילוצים, ומאזן ניקוד, סופי שבוע ועתודות בתוך כל אוכלוסייה. לפני
                  ההרצה הפוטנציאל מחושב מחדש. הרצה חדשה מחליפה את הטיוטה הקודמת של המנוע; שיבוצים ידניים נשמרים.
                </Typography>
                <Box>
                  <Button
                    variant="contained"
                    startIcon={<PlayArrowIcon />}
                    disabled={!!active || !slots?.length || !jobs || cycle.status === "published" || cycle.status === "closed"}
                    onClick={() => setConfirm(true)}
                  >
                    הרצת שיבוץ
                  </Button>
                  {(cycle.status === "published" || cycle.status === "closed") && (
                    <Typography component="span" variant="body2" color="text.secondary" sx={{ mr: 1.5 }}>
                      המחזור פורסם – שינויים מעכשיו דרך הניהול השוטף.
                    </Typography>
                  )}
                  {slots && !slots.length && (
                    <Typography component="span" variant="body2" color="text.secondary" sx={{ mr: 1.5 }}>
                      קודם צריך לקלוט את לוח המשימות.
                    </Typography>
                  )}
                </Box>
              </Stack>
            </Paper>
              {last?.status === "failed" && <Result job={last} slots={slotMap} tasks={tasks} pools={pools} names={names} />}
            </>
          )}
          {unpublishing && (
            <UnpublishDialog
              cycle={cycle}
              impact={unpublishing}
              onClose={() => setUnpublishing(null)}
              onDone={(n) => {
                setUnpublishing(null);
                setNotice(`הפרסום בוטל: ${n} שיבוצים חזרו לטיוטה, והמחזור הוסר מהלוח המפורסם.`);
                void api!.cycles().then(setCycles);
                void reloadCycle();
                onDone?.();
              }}
            />
          )}
          <Dialog open={details} onClose={() => setDetails(false)} maxWidth="sm" fullWidth fullScreen={phone}>
            <DialogTitle>פרטי ההרצה</DialogTitle>
            <DialogContent dividers sx={{ px: { xs: 1.5, sm: 2 } }}>
              <Stack spacing={1.5}>
                {last && <Result job={last} slots={slotMap} tasks={tasks} pools={pools} names={names} />}
                {jobs && jobs.length > 1 && <RunHistory jobs={jobs} />}
              </Stack>
            </DialogContent>
            <DialogActions>
              <Button onClick={() => setDetails(false)}>סגירה</Button>
            </DialogActions>
          </Dialog>
        </>
      )}
      <Dialog open={taking} onClose={() => setTaking(false)} maxWidth="xs" fullWidth>
        <DialogTitle>להחליף את הטיוטה?</DialogTitle>
        <DialogContent dividers>
          <Typography variant="body2">
            הטיוטה הנוכחית תוחלף בשיבוץ שההרצה האחרונה מצאה, גם אם לפי בדיקות הטיוטה הוא פחות טוב ממנה. שיבוצים ידניים ומשבצות שפורסמו לא ישתנו.
          </Typography>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setTaking(false)}>ביטול</Button>
          <Button variant="contained" onClick={() => last && void takeAlternative(last.id)}>
            להחליף
          </Button>
        </DialogActions>
      </Dialog>
      <Dialog open={confirm} onClose={() => setConfirm(false)} maxWidth="xs" fullWidth>
        <DialogTitle>{last?.status === "done" ? "שיבוץ מלא מחדש" : "הרצת שיבוץ"}</DialogTitle>
        <DialogContent dividers>
          <Typography variant="body2">
            המנוע ישבץ את {slots?.length ?? 0} המשבצות של {cycle?.name} מאפס, בכמה ניסיונות, וישמור את הטוב ביותר.
            {last?.status === "done" && " אם הטיוטה הנוכחית טובה יותר לפי בדיקות הטיוטה – היא נשארת כמו שהיא."}
            {" "}שיבוצים ידניים ומשבצות שכבר פורסמו לא ישתנו.
            {!cycle?.potential_computed_at && " הדרגות והאוכלוסיות יינעלו עכשיו למחזור."}
          </Typography>
          <Typography variant="caption" color="text.secondary" sx={{ display: "block", mt: 1 }}>
            לשינוי קטן מספיק "עדכון" – הוא יוצא מהטיוטה הנוכחית ומהיר יותר.
          </Typography>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setConfirm(false)}>ביטול</Button>
          <Button variant="contained" onClick={() => void run("full")}>
            הרצה
          </Button>
        </DialogActions>
      </Dialog>
    </Stack>
  );
}
