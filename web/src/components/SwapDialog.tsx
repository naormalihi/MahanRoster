import SwapIcon from "@mui/icons-material/SwapHoriz";
import { IconBadge } from "./IconBadge";
import {
  Alert,
  Autocomplete,
  Box,
  Button,
  Chip,
  CircularProgress,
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
import { dayLabel, spanLabel } from "../lib/dates";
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

/** For אחראי השיבוצים: the swaps between employees lately – the ones waiting for approval first (3.11.0). */
export function SwapLogCard({ all = false }: { all?: boolean } = {}) {
  const { api, me } = useAuth();
  const [rows, setRows] = useState<SwapLogRow[] | null>(null);
  const load = () => {
    api!.swapLog().then(
      (r) => setRows(r.slice().sort((a, b) => Number(b.status === "pending_approval") - Number(a.status === "pending_approval"))),
      () => setRows([]),
    );
  };
  useEffect(load, [api]); // eslint-disable-line react-hooks/exhaustive-deps
  const decides = !!me && isStaff(me);
  if (!rows) return null;
  if (!rows.length)
    return all ? (
      <Typography variant="body2" color="text.secondary" sx={{ p: 2 }}>
        אין החלפות ב-60 הימים האחרונים.
      </Typography>
    ) : null;
  return (
    <Paper variant="outlined" sx={{ p: 2, pb: 1, borderRadius: 3, ...(all ? { border: 0 } : {}) }}>
      <Stack direction="row" sx={{ alignItems: "center", gap: 1.25, mb: 0.75, flexWrap: "wrap", rowGap: 0.5 }}>
        <IconBadge icon={<SwapIcon />} tone="info" size={30} />
        <Typography variant="h3" sx={{ flex: 1, whiteSpace: "nowrap" }}>
          החלפות בין עובדים
        </Typography>
        <Typography variant="caption" color="text.secondary">
          עד 24 שעות לפני · שני העובדים מסכימים, ואחראי השיבוצים מאשר
        </Typography>
      </Stack>
      {/* two columns on a wide screen – a short line each (2.75) */}
      <Box sx={{ display: "grid", gridTemplateColumns: { xs: "minmax(0, 1fr)", md: "repeat(2, minmax(0, 1fr))" }, columnGap: 3 }}>
        {(all ? rows : rows.slice(0, 12)).map((r) => {
          const label = swapStatusLabel({ status: r.status, expired: false, mine: true });
          return (
            <Box key={r.id} sx={{ py: 0.75, borderTop: 1, borderColor: "divider" }}>
            <Stack direction="row" spacing={1} sx={{ alignItems: "center" }}>
              <Box sx={{ flex: 1, minWidth: 0 }}>
                <Typography variant="body2" sx={{ fontWeight: 600 }}>
                  {r.requester} {r.kind === "mutual" ? "⇄" : "←"} {r.target}
                </Typography>
                <Typography variant="caption" color="text.secondary" noWrap component="div">
                  {r.give_task} · {dayLabel(r.give_starts_at)}
                  {r.take_task && r.take_starts_at ? ` ⇄ ${r.take_task} · ${dayLabel(r.take_starts_at)}` : ""}
                </Typography>
                {(r.status === "cancelled" || r.status === "rejected") && r.reason && (
                  <Typography variant="caption" color="warning.main" component="div">
                    {r.reason}
                  </Typography>
                )}
              </Box>
              <Chip size="small" color={label.tone} variant={label.tone === "default" ? "outlined" : "filled"} label={r.status === "pending_peer" ? "ממתין" : label.text} />
            </Stack>
            {r.status === "pending_approval" && decides && <SwapDecision id={r.id} onDone={load} />}
            </Box>
          );
        })}
      </Box>
    </Paper>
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
  if (!rows) return null;
  const list = [...rows.filter((r) => !r.managed), ...rows.filter((r) => r.managed)];
  const open = rows.filter((r) => !r.managed).length;
  return (
    <Paper variant="outlined" sx={{ p: 2, pb: 1, borderRadius: 3, border: 0 }}>
      <Stack direction="row" sx={{ alignItems: "center", gap: 1.25, mb: 0.75, flexWrap: "wrap", rowGap: 0.5 }}>
        <IconBadge icon={<SwapIcon />} tone="warning" size={30} />
        <Typography variant="h3" sx={{ flex: 1, whiteSpace: "nowrap" }}>
          ניסיונות שלא הצליחו
        </Typography>
        <Typography variant="caption" color="text.secondary">
          במחזור · {open ? `${open} עדיין בלי בקשה` : "כולם ביקשו בסוף"}
        </Typography>
      </Stack>
      {!list.length ? (
        <Typography variant="body2" color="text.secondary" sx={{ py: 1 }}>
          אין ניסיונות שלא הצליחו במחזור.
        </Typography>
      ) : (
        <Box sx={{ display: "grid", gridTemplateColumns: { xs: "minmax(0, 1fr)", md: "repeat(2, minmax(0, 1fr))" }, columnGap: 3 }}>
          {list.map((r, i) => (
            <Stack key={i} direction="row" spacing={1} sx={{ py: 0.75, alignItems: "center", borderTop: 1, borderColor: "divider", opacity: r.managed ? 0.55 : 1 }}>
              <Box sx={{ flex: 1, minWidth: 0 }}>
                <Typography variant="body2" sx={{ fontWeight: 600 }}>
                  {r.name}
                  {r.task && (
                    <Typography component="span" variant="caption" color="text.secondary">
                      {" "}
                      · {r.task}
                      {r.starts_at ? ` · ${dayLabel(r.starts_at)}` : ""}
                    </Typography>
                  )}
                </Typography>
                <Typography variant="caption" color={r.kind === "error" ? "warning.main" : "text.secondary"} component="div">
                  {swapAttemptText(r)}
                </Typography>
              </Box>
              <Chip size="small" variant="outlined" label={r.managed ? "ביקש אחר כך" : dayLabel(r.at)} />
            </Stack>
          ))}
        </Box>
      )}
    </Paper>
  );
}
