import ArrowLeftIcon from "@mui/icons-material/ArrowBack";
import CheckIcon from "@mui/icons-material/CheckCircleOutlined";
import ExpandIcon from "@mui/icons-material/ExpandMore";
import SwapIcon from "@mui/icons-material/SwapHoriz";
import { alpha } from "@mui/material/styles";
import { Initials } from "./Initials";
import {
  Alert,
  Autocomplete,
  Box,
  Button,
  ButtonBase,
  Chip,
  CircularProgress,
  Collapse,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  List,
  ListItemButton,
  ListItemText,
  Paper,
  Stack,
  Tab,
  Tabs,
  TextField,
  Typography,
  useMediaQuery,
  useTheme,
} from "@mui/material";
import { useEffect, useRef, useState } from "react";
import { isStaff } from "../lib/api";
import { useAuth } from "../lib/auth";
import { dayLabel, shortDayLabel, spanLabel, timeLabel } from "../lib/dates";
import type { MyDuty } from "../lib/me";
import {
  swapAttemptText,
  swapStatusLabel,
  type MySwap,
  type SwapAttemptKind,
  type SwapAttemptRow,
  type SwapLogRow,
  type SwapOptions,
} from "../lib/swaps";

/**
 * Ask to swap one of my duties: give it to someone (handover) or trade it for one of his (mutual).
 * Only soldiers who can really take it are offered; once he accepts – and אחראי השיבוצים approves (3.11.0) – it is done.
 */
export function SwapDialog({ duty, onClose, onSent }: { duty: MyDuty; onClose: () => void; onSent: () => void }) {
  const { api } = useAuth();
  const fullScreen = useMediaQuery(useTheme().breakpoints.down("sm"));
  const [opts, setOpts] = useState<SwapOptions | null>(null);
  const [tab, setTab] = useState<"handover" | "mutual">("handover");
  const [person, setPerson] = useState<SwapOptions["handover"][number] | null>(null);
  const [trade, setTrade] = useState<SwapOptions["mutual"][number] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // 3.9.0: a try that does not end in a request is kept for אחראי השיבוצים – once each
  const logged = useRef(new Set<string>());
  const tried = useRef(false);
  const log = (kind: SwapAttemptKind, t: typeof tab | null, target: string | null = null, reason: string | null = null) => {
    const key = `${kind}|${t}|${reason}`;
    if (logged.current.has(key)) return;
    logged.current.add(key);
    tried.current = true;
    void api!.logSwapAttempt(duty.assignment_id, kind, t, target, reason);
  };

  useEffect(() => {
    api!.swapOptions(duty.assignment_id).then(setOpts, (e) => {
      setError((e as Error).message);
      log("error", null, null, (e as Error).message);
    });
  }, [api, duty.assignment_id]);

  useEffect(() => {
    if (opts && (tab === "handover" ? opts.handover : opts.mutual).length === 0) log("no_options", tab);
  }, [opts, tab]);

  /** closed with options in hand and no request sent – kept as "פתח ולא שלח" */
  function close() {
    if (opts && !tried.current && (opts.handover.length > 0 || opts.mutual.length > 0)) log("abandoned", tab);
    onClose();
  }

  async function send() {
    setBusy(true);
    setError(null);
    try {
      if (tab === "handover" && person) await api!.requestSwap(duty.assignment_id, person.soldier_id);
      if (tab === "mutual" && trade) await api!.requestSwap(duty.assignment_id, trade.soldier_id, trade.assignment_id);
      tried.current = true;
      onSent();
    } catch (e) {
      setError((e as Error).message);
      log("error", tab, tab === "handover" ? (person?.soldier_id ?? null) : (trade?.soldier_id ?? null), (e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const ready = tab === "handover" ? !!person : !!trade;
  return (
    <Dialog open onClose={close} fullScreen={fullScreen} maxWidth="sm" fullWidth>
      <DialogTitle>
        בקשת החלפה
        <Typography variant="body2" color="text.secondary">
          {duty.task_name} · {dayLabel(duty.starts_at)} · {spanLabel(duty.starts_at, duty.ends_at)}
          {duty.role === "reserve" ? " · עתודה" : ""}
        </Typography>
      </DialogTitle>
      <DialogContent dividers>
        <Tabs value={tab} onChange={(_, v) => setTab(v)} variant="fullWidth" sx={{ mb: 2 }}>
          <Tab value="handover" label="מישהו לוקח ממני" />
          <Tab value="mutual" label="מתחלפים" />
        </Tabs>
        {!opts && !error && (
          <Box sx={{ display: "grid", placeItems: "center", py: 4 }}>
            <CircularProgress />
          </Box>
        )}
        {opts && tab === "handover" && (
          <Stack spacing={1.5}>
            <Typography variant="body2" color="text.secondary">
              מוצגים רק מי שיכולים לקחת את המשימה (זכאות, מנוחה, פטורים ומשימות אחרות) ויש להם חשבון במערכת.
            </Typography>
            {opts.handover.length === 0 ? (
              <Alert severity="info">אין כרגע מי שיכול לקחת את המשימה הזו.</Alert>
            ) : (
              <Autocomplete
                options={opts.handover}
                value={person}
                onChange={(_, v) => setPerson(v)}
                getOptionLabel={(o) => o.name}
                isOptionEqualToValue={(a, b) => a.soldier_id === b.soldier_id}
                renderInput={(p) => <TextField {...p} label="למי להעביר" />}
                noOptionsText="אין התאמה"
              />
            )}
          </Stack>
        )}
        {opts && tab === "mutual" && (
          <Stack spacing={1}>
            <Typography variant="body2" color="text.secondary">
              אתה לוקח את המשימה שלו, והוא את שלך. מוצגות רק החלפות שמתאימות לשניכם.
            </Typography>
            {opts.mutual.length === 0 ? (
              <Alert severity="info">אין כרגע החלפה מתאימה.</Alert>
            ) : (
              <Paper variant="outlined" sx={{ maxHeight: 320, overflow: "auto" }}>
                <List dense disablePadding>
                  {opts.mutual.map((m) => (
                    <ListItemButton key={m.assignment_id} selected={trade?.assignment_id === m.assignment_id} onClick={() => setTrade(m)}>
                      <ListItemText primary={`${m.task} · ${dayLabel(m.starts_at)}`} secondary={`${m.name} · ${spanLabel(m.starts_at, m.ends_at)}`} />
                    </ListItemButton>
                  ))}
                </List>
              </Paper>
            )}
          </Stack>
        )}
        {error && (
          <Alert severity="error" sx={{ mt: 2 }}>
            {error}
          </Alert>
        )}
        <Typography variant="caption" color="text.secondary" sx={{ display: "block", mt: 2 }}>
          {opts?.needs_approval === false
            ? "העובד השני יקבל התראה. ברגע שהוא מאשר – ההחלפה מתבצעת והנקודות עוברות למי שעושה את המשימה. אחראי השיבוצים מקבל עדכון."
            : "העובד השני יקבל התראה. אחרי שהוא מסכים – אחראי השיבוצים מאשר, ואז המשימות עוברות והנקודות הולכות למי שעושה. מה שלא אושר עד 24 שעות לפני – לא מתבצע."}
        </Typography>
      </DialogContent>
      <DialogActions>
        <Button onClick={close}>ביטול</Button>
        <Button variant="contained" onClick={send} disabled={!ready || busy}>
          שליחת בקשה
        </Button>
      </DialogActions>
    </Dialog>
  );
}

/** One request, from my side: what moves, with whom, and what I can do with it. */
function SwapRow({ w, onDone }: { w: MySwap; onDone: () => void }) {
  const { api } = useAuth();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const label = swapStatusLabel(w);
  const give = `${w.give_task} · ${dayLabel(w.give_starts_at)}`;
  const take = w.take_task && w.take_starts_at ? `${w.take_task} · ${dayLabel(w.take_starts_at)}` : null;
  const text = w.mine
    ? take
      ? `אתה נותן ל${w.other_name} את ${give} ולוקח את ${take}`
      : `${w.other_name} לוקח ממך את ${give}`
    : take
      ? `${w.other_name} מציע: אתה לוקח את ${give}, הוא לוקח את ${take}`
      : `${w.other_name} מבקש שתיקח ממנו את ${give}`;
  const act = (f: () => Promise<unknown>) => async () => {
    setBusy(true);
    setError(null);
    try {
      const r = (await f()) as { status?: string; reason?: string } | undefined;
      if (r?.status === "cancelled" && r.reason) setError(r.reason);
      onDone();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const open = w.status === "pending_peer" && !w.expired;
  // 3.11.0: both agreed – waiting for אחראי השיבוצים; either of the two can still call it off
  const waiting = w.status === "pending_approval";
  return (
    <Box sx={{ py: 1 }}>
      <Stack direction="row" spacing={1} sx={{ alignItems: "flex-start" }}>
        <Typography variant="body2" sx={{ flex: 1 }}>
          {text}
          {w.reason && w.status !== "pending_peer" && (
            <Typography component="span" variant="caption" color="text.secondary" sx={{ display: "block" }}>
              {w.reason}
            </Typography>
          )}
        </Typography>
        <Chip size="small" color={label.tone} variant={label.tone === "default" ? "outlined" : "filled"} label={label.text} />
      </Stack>
      {waiting && (
        <Stack direction="row" spacing={1} sx={{ mt: 1, alignItems: "center" }}>
          <Typography variant="caption" color="text.secondary" sx={{ flex: 1 }}>
            שניכם הסכמתם – המשימות יעברו כשאחראי השיבוצים יאשר
          </Typography>
          <Button size="small" color="inherit" disabled={busy} onClick={act(() => api!.cancelSwap(w.id))}>
            ביטול ההחלפה
          </Button>
        </Stack>
      )}
      {open && (
        <Stack direction="row" spacing={1} sx={{ mt: 1, justifyContent: "flex-end" }}>
          {w.mine ? (
            <Button size="small" color="inherit" disabled={busy} onClick={act(() => api!.cancelSwap(w.id))}>
              ביטול הבקשה
            </Button>
          ) : (
            <>
              <Button size="small" color="inherit" disabled={busy} onClick={act(() => api!.answerSwap(w.id, false))}>
                לא יכול
              </Button>
              <Button size="small" variant="contained" disabled={busy} onClick={act(() => api!.answerSwap(w.id, true))}>
                מאשר
              </Button>
            </>
          )}
        </Stack>
      )}
      {error && (
        <Alert severity="warning" sx={{ mt: 1 }}>
          {error}
        </Alert>
      )}
    </Box>
  );
}

/** My swap requests: waiting for me first, then mine, then the last ones decided. */
export function SwapsCard({ swaps, onChange }: { swaps: MySwap[]; onChange: () => void }) {
  if (!swaps.length) return null;
  const order = (w: MySwap) =>
    w.status === "pending_peer" && !w.expired ? (w.mine ? 1 : 0) : w.status === "pending_approval" ? 1 : 2;
  const list = swaps.slice().sort((a, b) => order(a) - order(b) || b.created_at.localeCompare(a.created_at)).slice(0, 6);
  const waiting = swaps.filter((w) => !w.mine && w.status === "pending_peer" && !w.expired).length;
  return (
    <Paper variant="outlined" sx={{ p: 1.5, borderColor: waiting ? "warning.main" : undefined }}>
      <Typography variant="subtitle2" sx={{ mb: 0.5 }}>
        החלפות{waiting ? ` · ${waiting} מחכות לתשובה שלך` : ""}
      </Typography>
      <Stack divider={<Box sx={{ borderTop: 1, borderColor: "divider" }} />}>
        {list.map((w) => (
          <SwapRow key={w.id} w={w} onDone={onChange} />
        ))}
      </Stack>
    </Paper>
  );
}

/**
 * 3.11.0: אחראי השיבוצים / מ"מ decides a swap both employees agreed on – "אישור", or "דחייה" with a reason
 * (both employees see it). Approving checks the swap again; if it no longer fits, the answer says why.
 */
export function SwapDecision({ id, onDone }: { id: string; onDone: (status: string) => void }) {
  const { api } = useAuth();
  const [rejecting, setRejecting] = useState(false);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const decide = async (approve: boolean) => {
    setBusy(true);
    setError(null);
    try {
      const r = await api!.decideSwap(id, approve, approve ? null : reason.trim());
      if (r.status === "cancelled" && r.reason) setError(`ההחלפה בוטלה: ${r.reason}`);
      onDone(r.status);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Box onClick={(e) => e.stopPropagation()} sx={{ mt: 1 }}>
      {rejecting ? (
        <Stack spacing={1}>
          <TextField
            size="small"
            autoFocus
            fullWidth
            label="סיבת הדחייה"
            helperText="שני העובדים יראו אותה"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
          />
          <Stack direction="row" spacing={1} sx={{ justifyContent: "flex-end" }}>
            <Button size="small" color="inherit" disabled={busy} onClick={() => setRejecting(false)}>
              חזרה
            </Button>
            <Button size="small" variant="contained" color="error" disabled={busy || !reason.trim()} onClick={() => decide(false)}>
              דחיית ההחלפה
            </Button>
          </Stack>
        </Stack>
      ) : (
        <Stack direction="row" spacing={1} sx={{ justifyContent: "flex-end" }}>
          <Button size="small" color="inherit" disabled={busy} onClick={() => setRejecting(true)}>
            דחייה
          </Button>
          <Button size="small" variant="contained" disabled={busy} onClick={() => decide(true)}>
            אישור
          </Button>
        </Stack>
      )}
      {error && (
        <Alert severity="warning" sx={{ mt: 1 }}>
          {error}
        </Alert>
      )}
    </Box>
  );
}

/** "שער קבע צפון | 7-10, 13-16" → "שער קבע צפון": the hours are in the day line (3.11.5) */
const taskName = (t: string) => t.split("|")[0].trim();
/** "ה׳, 20.5" */
const shortDay = (iso: string) => shortDayLabel(iso).replace(/^יום /, "");

/** The four states of a swap in the window – color, title, and which statuses (3.11.6) */
type SwapState = "approval" | "peer" | "done" | "closed";
const STATES: { key: SwapState; label: string; color: "warning" | "info" | "success" | "error"; statuses: SwapLogRow["status"][] }[] = [
  { key: "approval", label: "לאישור", color: "warning", statuses: ["pending_approval"] },
  { key: "peer", label: "ממתינות לעובד", color: "info", statuses: ["pending_peer"] },
  { key: "done", label: "בוצעו", color: "success", statuses: ["approved"] },
  { key: "closed", label: "נדחו או בוטלו", color: "error", statuses: ["rejected", "cancelled"] },
];
const stateOf = (st: SwapLogRow["status"]) => STATES.find((x) => x.statuses.includes(st))!;

/** One side of a swap: the employee (initials in his own color), and the duty he gives (or "לוקח") */
function SwapSide({ name, task, at, size }: { name: string; task: string | null; at: string | null; size: number }) {
  return (
    <Box sx={{ textAlign: "center", minWidth: 0 }}>
      <Box sx={{ display: "flex", justifyContent: "center", mb: 0.5 }}>
        <Initials name={name} gafId={name} size={size} />
      </Box>
      <Typography variant="body2" sx={{ fontWeight: 600 }}>
        {name}
      </Typography>
      <Typography variant="caption" color="text.secondary" component="div">
        {task ? taskName(task) : "לוקח"}
      </Typography>
      {task && at && (
        <Typography variant="caption" color="text.secondary" component="div">
          {shortDay(at)} · {timeLabel(at)}
        </Typography>
      )}
    </Box>
  );
}

/** A swap as a pair: the two employees face to face, the swap (⇄) or handover (←) between them,
 *  tinted by its state (3.11.6) */
function SwapPair({ r, decides, onDone }: { r: SwapLogRow; decides: boolean; onDone: () => void }) {
  const st = stateOf(r.status);
  const waiting = st.key === "approval";
  const Icon = r.kind === "mutual" ? SwapIcon : ArrowLeftIcon;
  const when = r.decided_at ?? r.created_at;
  return (
    <Paper
      variant="outlined"
      sx={(t) => ({
        p: 1.5,
        borderRadius: 3,
        borderColor: alpha(t.palette[st.color].main, waiting ? 0.9 : 0.35),
        bgcolor: alpha(t.palette[st.color].main, waiting ? 0.08 : 0.04),
      })}
    >
      <Box sx={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr) 36px minmax(0, 1fr)", alignItems: "center", gap: 0.75 }}>
        <SwapSide name={r.requester} task={r.give_task} at={r.give_starts_at} size={waiting ? 40 : 32} />
        <Box
          sx={(t) => ({
            width: 32,
            height: 32,
            borderRadius: "50%",
            mx: "auto",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            color: t.palette[st.color].main,
            bgcolor: alpha(t.palette[st.color].main, 0.16),
          })}
        >
          <Icon fontSize="small" />
        </Box>
        <SwapSide name={r.target} task={r.take_task} at={r.take_starts_at} size={waiting ? 40 : 32} />
      </Box>
      {st.key === "closed" && r.reason && (
        <Typography variant="caption" color="error.main" component="div" sx={{ textAlign: "center", mt: 0.75 }}>
          {r.reason}
        </Typography>
      )}
      {waiting ? (
        <>
          <Typography variant="caption" color="text.secondary" component="div" sx={{ mt: 1 }}>
            הוסכם {shortDay(when)}, {timeLabel(when)}
          </Typography>
          {decides && <SwapDecision id={r.id} onDone={onDone} />}
        </>
      ) : (
        <Typography variant="caption" component="div" sx={{ textAlign: "center", mt: 0.75, color: `${st.color}.main` }}>
          {st.key === "peer"
            ? `ממתין לתשובת ${r.target} · נשלח ${shortDay(r.created_at)}`
            : `${swapStatusLabel({ status: r.status, expired: false, mine: true }).text} ${shortDay(when)}`}
        </Typography>
      )}
    </Paper>
  );
}

/**
 * "החלפות" in נתוני היחידה (3.11.5, 3.11.6): four colored tiles – לאישור, ממתינות לעובד, בוצעו, נדחו או בוטלו –
 * that are also the filter (a tap shows that state only; again – all). The swaps as pair cards, tinted by state;
 * the cycle's tries that came to nothing at the end.
 */
export function SwapLogCard({ cycleId }: { cycleId?: string | null }) {
  const { api, me } = useAuth();
  const [rows, setRows] = useState<SwapLogRow[] | null>(null);
  const [only, setOnly] = useState<SwapState | null>(null);
  const load = () => {
    api!.swapLog().then(setRows, () => setRows([]));
  };
  useEffect(load, [api]); // eslint-disable-line react-hooks/exhaustive-deps
  const decides = !!me && isStaff(me);
  if (!rows) return null;
  const count = (k: SwapState) => rows.filter((r) => stateOf(r.status).key === k).length;
  // waiting for approval first, then the other employee, then done, then closed
  const order = (r: SwapLogRow) => STATES.findIndex((x) => x.statuses.includes(r.status));
  const shown = rows
    .filter((r) => !only || stateOf(r.status).key === only)
    .sort((a, b) => order(a) - order(b) || b.created_at.localeCompare(a.created_at));
  return (
    <Stack spacing={2} sx={{ p: 1 }}>
      <Box sx={{ display: "grid", gridTemplateColumns: "repeat(2, minmax(0, 1fr))", gap: 1 }}>
        {STATES.map((x) => {
          const n = count(x.key);
          const on = only === x.key;
          return (
            <ButtonBase
              key={x.key}
              onClick={() => setOnly(on ? null : x.key)}
              aria-pressed={on}
              sx={(t) => ({
                justifyContent: "flex-start",
                textAlign: "start",
                p: 1.25,
                borderRadius: 2.5,
                border: 1.5,
                borderColor: on ? t.palette[x.color].main : "transparent",
                bgcolor: alpha(t.palette[x.color].main, n ? 0.16 : 0.06),
                opacity: only && !on ? 0.55 : 1,
              })}
            >
              <Box>
                <Typography sx={{ fontSize: 24, fontWeight: 700, lineHeight: 1.2, color: n ? `${x.color}.main` : "text.secondary" }}>
                  {n}
                </Typography>
                <Typography variant="caption" sx={{ color: n ? `${x.color}.main` : "text.secondary" }}>
                  {x.label}
                </Typography>
              </Box>
            </ButtonBase>
          );
        })}
      </Box>
      <Typography variant="caption" color="text.secondary">
        {only ? "מסונן – לחיצה נוספת מציגה הכל · " : ""}עד 24 שעות לפני המשימה · שני העובדים מסכימים, ואחראי השיבוצים מאשר
      </Typography>
      {!shown.length ? (
        <Typography variant="body2" color="text.secondary">
          {only ? "אין החלפות במצב הזה." : "אין החלפות ב-60 הימים האחרונים."}
        </Typography>
      ) : (
        <Box sx={{ display: "grid", gridTemplateColumns: { xs: "minmax(0, 1fr)", md: "repeat(2, minmax(0, 1fr))" }, gap: 1 }}>
          {shown.map((r) => (
            <SwapPair key={r.id} r={r} decides={decides} onDone={load} />
          ))}
        </Box>
      )}
      {cycleId && !only && <SwapAttemptsCard cycleId={cycleId} />}
    </Stack>
  );
}

/**
 * ניסיונות החלפה שלא הצליחו (3.9.0): an employee tried to swap a duty of his and no request came of it –
 * the window found no one, the request was refused, or he closed it. Those who asked later after all
 * are shown faded, at the end.
 */
export function SwapAttemptsCard({ cycleId }: { cycleId: string }) {
  const { api } = useAuth();
  const [rows, setRows] = useState<SwapAttemptRow[] | null>(null);
  useEffect(() => {
    api!.swapAttempts(cycleId).then(setRows, () => setRows([]));
  }, [api, cycleId]);
  const [open, setOpen] = useState<boolean | null>(null);
  if (!rows) return null;
  const list = [...rows.filter((r) => !r.managed), ...rows.filter((r) => r.managed)];
  const fresh = rows.filter((r) => !r.managed).length;
  // 3.11.4: nothing – one quiet line; otherwise a fold, open while some never ended in a request
  if (!list.length)
    return (
      <Stack direction="row" spacing={0.75} sx={{ alignItems: "center", color: "text.secondary" }}>
        <CheckIcon fontSize="small" color="success" />
        <Typography variant="caption">אין ניסיונות החלפה שלא הצליחו במחזור</Typography>
      </Stack>
    );
  const shown = open ?? fresh > 0;
  return (
    <Box>
      <Button
        fullWidth
        color="inherit"
        onClick={() => setOpen(!shown)}
        endIcon={<ExpandIcon sx={{ transform: shown ? "rotate(180deg)" : "none", transition: "transform .2s" }} />}
        sx={{ justifyContent: "space-between", color: fresh ? "warning.main" : "text.secondary", borderTop: 1, borderColor: "divider", borderRadius: 0 }}
      >
        ניסיונות שלא הצליחו ({list.length}{fresh ? ` · ${fresh} בלי בקשה` : ""})
      </Button>
      <Collapse in={shown}>
        <Box sx={{ display: "grid", gridTemplateColumns: { xs: "minmax(0, 1fr)", md: "repeat(2, minmax(0, 1fr))" }, columnGap: 3 }}>
          {list.map((r, i) => (
            <Stack key={i} direction="row" spacing={1} sx={{ py: 0.75, alignItems: "center", borderTop: i ? 1 : 0, borderColor: "divider", opacity: r.managed ? 0.55 : 1 }}>
              <Box sx={{ flex: 1, minWidth: 0 }}>
                <Typography variant="body2" sx={{ fontWeight: 600 }}>
                  {r.name}
                  {r.task && (
                    <Typography component="span" variant="caption" color="text.secondary">
                      {" "}
                      · {taskName(r.task)}
                      {r.starts_at ? ` · ${shortDay(r.starts_at)}` : ""}
                    </Typography>
                  )}
                </Typography>
                <Typography variant="caption" color={r.kind === "error" ? "warning.main" : "text.secondary"} component="div">
                  {swapAttemptText(r)}
                </Typography>
              </Box>
              <Typography variant="caption" color="text.secondary">
                {r.managed ? "ביקש אחר כך" : shortDay(r.at)}
              </Typography>
            </Stack>
          ))}
        </Box>
      </Collapse>
    </Box>
  );
}
