import { DateTextField } from "../components/DateTextField";
import AddIcon from "@mui/icons-material/Add";
import CheckCircleIcon from "@mui/icons-material/CheckCircle";
import ErrorIcon from "@mui/icons-material/Error";
import RadioButtonUncheckedIcon from "@mui/icons-material/RadioButtonUnchecked";
import EditIcon from "@mui/icons-material/EditOutlined";
import ArchiveIcon from "@mui/icons-material/ArchiveOutlined";
import UnarchiveIcon from "@mui/icons-material/UnarchiveOutlined";
import ExpandMoreIcon from "@mui/icons-material/ExpandMore";
import {
  Accordion,
  AccordionDetails,
  AccordionSummary,
  Alert,
  Box,
  Button,
  Chip,
  CircularProgress,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  IconButton,
  Paper,
  Stack,
  Step,
  StepButton,
  Stepper,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableRow,
  TextField,
  Tooltip,
  Typography,
  useMediaQuery,
  useTheme,
} from "@mui/material";
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { isStaff } from "../lib/api";
import { useAuth } from "../lib/auth";
import { useCycle } from "../lib/cycleContext";
import {
  STAGES,
  STAGE_SCREEN,
  addDaysIso,
  autoArchiveDay,
  canArchive,
  dayMonth,
  planningCycle,
  cycleProblems,
  cycleProgress,
  deadlineDay,
  endOfDay,
  stageIndex,
  stageLabel,
  suggestCycle,
  type Cycle,
  type CycleInput,
  type StageState,
  type StageTone,
} from "../lib/cycles";
import { dayKey } from "../lib/dates";
import { DeadlineEditor } from "../components/DeadlineEditor";
import { CardList, RowCard, useNarrow } from "../components/CardList";
import { useLiveTick } from "../lib/live";

const fmt = (iso: string | null) => (iso ? iso.slice(0, 10).split("-").reverse().join("/") : "—");
const today = () => dayKey(new Date());


const TONE_ICON: Record<StageTone, ReactNode> = {
  done: <CheckCircleIcon color="success" />,
  warn: <ErrorIcon color="warning" />,
  busy: <CircularProgress size={22} />,
  todo: <RadioButtonUncheckedIcon color="disabled" />,
};

function CycleDialog(props: { cycle: Cycle | null; all: Cycle[]; onClose: () => void; onSaved: () => void }) {
  const { api } = useAuth();
  const fullScreen = useMediaQuery(useTheme().breakpoints.down("sm"));
  const [c, setC] = useState<CycleInput>(() =>
    props.cycle
      ? { name: props.cycle.name, start_date: props.cycle.start_date, end_date: props.cycle.end_date, exemption_deadline: props.cycle.exemption_deadline }
      : suggestCycle(props.all, today()),
  );
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [days, setDays] = useState(40);
  const problems = cycleProblems(c, props.all, props.cycle?.id);
  const isNew = !props.cycle;
  // the default distance comes from the settings; a new cycle takes it as soon as it is known
  useEffect(() => {
    api!.scoringSettings().then((s) => {
      setDays(s.exemption_deadline_days);
      if (isNew) setC((cur) => (cur.start_date ? { ...cur, exemption_deadline: endOfDay(addDaysIso(cur.start_date, -s.exemption_deadline_days)) } : cur));
    }, () => undefined);
  }, [api, isNew]);

  async function save() {
    if (problems.length) return setError(problems[0]);
    setBusy(true);
    try {
      await api!.saveCycle(props.cycle?.id ?? null, { ...c, name: c.name.trim() });
      props.onSaved();
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  }

  const date = (label: string, value: string, onChange: (v: string) => void, helper?: string) => (
    <DateTextField
      label={label}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      slotProps={{ inputLabel: { shrink: true } }}
      helperText={helper}
      fullWidth
    />
  );

  return (
    <Dialog open onClose={props.onClose} fullScreen={fullScreen} maxWidth="sm" fullWidth>
      <DialogTitle>{props.cycle ? "עריכת מחזור" : "מחזור חדש"}</DialogTitle>
      <DialogContent dividers>
        <Stack spacing={2}>
          <TextField label="שם" value={c.name} onChange={(e) => setC({ ...c, name: e.target.value })} fullWidth />
          <Stack direction={{ xs: "column", sm: "row" }} spacing={2}>
            {date("תחילת המחזור", c.start_date, (v) => setC({ ...c, start_date: v }))}
            {date("סוף המחזור", c.end_date, (v) => setC({ ...c, end_date: v }))}
          </Stack>
          {date(
            "סגירת אילוצים ופטורים – היום האחרון",
            c.exemption_deadline ? deadlineDay(c.exemption_deadline) : "",
            (v) => setC({ ...c, exemption_deadline: v ? endOfDay(v) : null }),
            c.start_date
              ? `עד 23:59 ביום הזה. ברירת המחדל: ${days} יום לפני תחילת המחזור (${fmt(addDaysIso(c.start_date, -days))}). אפשר לשנות גם אחר כך, במסך האילוצים.`
              : undefined,
          )}
          {error && <Alert severity="error">{error}</Alert>}
        </Stack>
      </DialogContent>
      <DialogActions>
        <Button onClick={props.onClose}>ביטול</Button>
        <Button variant="contained" onClick={save} disabled={busy}>
          שמירה
        </Button>
      </DialogActions>
    </Dialog>
  );
}

export function StagePanel({ cycle, inWorkspace }: { cycle: Cycle; inWorkspace?: boolean }) {
  const live = useLiveTick();
  const { api, me } = useAuth();
  const staff = isStaff(me);
  const navigate = useNavigate();
  const vertical = useMediaQuery(useTheme().breakpoints.down("md"));
  const [states, setStates] = useState<StageState[] | null>(null);
  const i = stageIndex(cycle.status);
  const stage = STAGES[i];

  useEffect(() => {
    let live = true;
    api!.cycleStages(cycle.id).then((s) => live && setStates(s), () => live && setStates(null));
    return () => {
      live = false;
    };
  }, [api, cycle.id, cycle.status, cycle.exemption_deadline, cycle.potential_computed_at, cycle.published_at, live]);

  return (
    <Paper variant="outlined" sx={{ p: { xs: 2, sm: 3 } }}>
      <Stack spacing={2}>
        <Stack direction="row" spacing={1} sx={{ alignItems: "baseline", flexWrap: "wrap", gap: 1 }}>
          <Typography variant="h2" sx={{ ml: 1 }}>
            {inWorkspace ? "שלב המחזור" : cycle.name}
          </Typography>
          {!inWorkspace && (
            <Typography variant="body2" color="text.secondary">
              {dayMonth(cycle.start_date)}–{dayMonth(cycle.end_date)}
            </Typography>
          )}
          <DeadlineEditor cycle={cycle} />
        </Stack>
        <Stepper nonLinear activeStep={i} orientation={vertical ? "vertical" : "horizontal"} alternativeLabel={!vertical}>
          {STAGES.map((s) => {
            const st = states?.find((x) => x.stage === s.status);
            return (
              <Step key={s.status} completed={st ? st.tone === "done" : stageIndex(s.status) < i}>
                <StepButton
                  data-read
                  icon={st ? TONE_ICON[st.tone] : undefined}
                  optional={
                    st?.note ? (
                      <Typography variant="caption" color={st.tone === "warn" ? "warning.main" : "text.secondary"}>
                        {st.note}
                      </Typography>
                    ) : undefined
                  }
                  onClick={() => navigate(STAGE_SCREEN[s.status][staff ? "staff" : "reader"])}
                  sx={{
                    textAlign: "start",
                    borderRadius: 1,
                    "& .MuiStepLabel-label.Mui-active": { fontWeight: 700 },
                    "&:hover .MuiStepLabel-label": { color: "primary.main", textDecoration: "underline" },
                  }}
                >
                  {s.label}
                </StepButton>
              </Step>
            );
          })}
        </Stepper>
        <Alert severity="info" icon={false}>
          <b>{stage.label}:</b> {stage.hint}
        </Alert>
        <Typography variant="caption" color="text.secondary">
          השלב מתקדם לבד לפי מה שבוצע בפועל. לחיצה על שלב פותחת את המסך שלו.
        </Typography>
      </Stack>
    </Paper>
  );
}

/** A thin bar: how much of the cycle's dates has gone by, and the days left, in words (2.74). */
function TimeBar({ c }: { c: Cycle }) {
  const p = cycleProgress(c.start_date, c.end_date, today());
  const running = p.pct > 0 && p.pct < 1;
  return (
    <Stack component="span" direction="row" sx={{ alignItems: "center", gap: 1, mt: 0.75, minWidth: 140 }}>
      <Box component="span" sx={{ display: "block", flex: 1, height: 6, borderRadius: 3, bgcolor: "action.selected", overflow: "hidden" }} role="img" aria-label={p.text}>
        <Box component="span" sx={{ display: "block", height: 1, width: `${p.pct * 100}%`, bgcolor: running ? "primary.main" : "text.disabled", borderRadius: 3 }} />
      </Box>
      <Typography component="span" variant="caption" color={running ? "primary.main" : "text.secondary"} sx={{ whiteSpace: "nowrap", fontWeight: running ? 600 : undefined }}>
        {p.text}
      </Typography>
    </Stack>
  );
}

export function CyclesPage() {
  const live = useLiveTick();
  const { api } = useAuth();
  const narrow = useNarrow();
  const [cycles, setCycles] = useState<Cycle[] | null>(null);
  const [editing, setEditing] = useState<Cycle | "new" | null>(null);
  const { cycleId: selected, setCycleId: setSelected, reload: reloadContext } = useCycle();
  const [error, setError] = useState<string | null>(null);
  const [params] = useSearchParams();
  const [archiveOpen, setArchiveOpen] = useState(params.get("archive") === "1");
  const [archiving, setArchiving] = useState<Cycle | null>(null);

  const load = useCallback(async () => {
    try {
      setCycles(await api!.cycles());
      void reloadContext();
    } catch (e) {
      setError((e as Error).message);
    }
  }, [api, reloadContext]);
  useEffect(() => void load(), [load, live]);

  if (error) return <Alert severity="error">{error}</Alert>;
  if (!cycles)
    return (
      <Box sx={{ py: 6, display: "grid", placeItems: "center" }}>
        <CircularProgress />
      </Box>
    );
  const shown = cycles.find((c) => c.id === selected) ?? planningCycle(cycles, today());
  const all = cycles;
  const archived = all.filter((c) => c.archived_at);
  const active = all.filter((c) => !c.archived_at);
  async function setArchived(c: Cycle, on: boolean) {
    try {
      await api!.archiveCycle(c.id, on);
      setArchiving(null);
      setError(null);
      await load();
    } catch (e) {
      setError((e as Error).message);
    }
  }
  const archiveNote = (c: Cycle) =>
    canArchive(c, today()) ? `יעבור לארכיון אוטומטית ב-${fmt(autoArchiveDay(c))}` : null;

  return (
    <Stack spacing={2}>
      <Stack direction="row" sx={{ alignItems: "center", gap: 2, flexWrap: "wrap" }}>
        <Typography variant="h1" sx={{ flex: 1, whiteSpace: "nowrap" }}>
          ניהול מחזורים
        </Typography>
        <Button variant="contained" startIcon={<AddIcon />} onClick={() => setEditing("new")}>
          מחזור חדש
        </Button>
      </Stack>
      <Typography variant="body2" color="text.secondary">
        הגדרת המחזורים: שם, תאריכים ומועד סגירת האילוצים. לחיצה על שורה בוחרת את המחזור שבעבודה; ההתקדמות והשלבים מופיעים במסך המחזור.
      </Typography>
      {cycles.length === 0 && (
        <Alert severity="info">עוד אין מחזורים. צור את המחזור הראשון: חצי שנה, עם מועד סגירה לאילוצים ולפטורים.</Alert>
      )}
      {active.length > 0 && narrow && (
        <CardList>
          {active.map((c) => (
            <RowCard
              key={c.id}
              onClick={() => setSelected(c.id)}
              title={c.name}
              chips={
                <>
                  <Chip size="small" label={stageLabel(c.status)} color={c.status === "published" ? "success" : "default"} />
                  {c.id === shown?.id && <Chip size="small" variant="outlined" color="primary" label="בעבודה" />}
                </>
              }
              sub={
                <>
                  {fmt(c.start_date)} – {fmt(c.end_date)}
                  <TimeBar c={c} />
                </>
              }
              lines={[c.exemption_deadline ? `סגירת אילוצים ${fmt(deadlineDay(c.exemption_deadline))}` : "בלי מועד סגירת אילוצים", archiveNote(c)].filter((x): x is string => !!x)}
              actions={
                <>
                  <Button size="small" startIcon={<EditIcon fontSize="small" />} onClick={() => setEditing(c)}>
                    עריכה
                  </Button>
                  {canArchive(c, today()) && (
                    <Button size="small" startIcon={<ArchiveIcon fontSize="small" />} onClick={() => setArchiving(c)}>
                      לארכיון
                    </Button>
                  )}
                </>
              }
            />
          ))}
        </CardList>
      )}
      {active.length > 0 && !narrow && (
        <Paper variant="outlined" sx={{ overflowX: "auto" }}>
          <Table size="small">
            <TableHead>
              <TableRow>
                <TableCell>מחזור</TableCell>
                <TableCell sx={{ display: { xs: "none", sm: "table-cell" } }}>תאריכים</TableCell>
                <TableCell>סגירת אילוצים</TableCell>
                <TableCell>שלב</TableCell>
                <TableCell />
              </TableRow>
            </TableHead>
            <TableBody>
              {active.map((c) => (
                <TableRow key={c.id} hover selected={c.id === shown?.id} onClick={() => setSelected(c.id)} sx={{ cursor: "pointer" }}>
                  <TableCell sx={{ minWidth: 150 }}>
                    {c.name}
                    {c.id === shown?.id && <Chip size="small" variant="outlined" color="primary" label="בעבודה" sx={{ mr: 1 }} />}
                    <Typography variant="caption" color="text.secondary" sx={{ display: { xs: "block", sm: "none" }, whiteSpace: "nowrap" }}>
                      {fmt(c.start_date)} – {fmt(c.end_date)}
                    </Typography>
                  </TableCell>
                  <TableCell sx={{ whiteSpace: "nowrap", display: { xs: "none", sm: "table-cell" } }}>
                    {fmt(c.start_date)} – {fmt(c.end_date)}
                    <TimeBar c={c} />
                    {archiveNote(c) && (
                      <Typography variant="caption" color="text.secondary" component="div">
                        {archiveNote(c)}
                      </Typography>
                    )}
                  </TableCell>
                  <TableCell>{c.exemption_deadline ? fmt(deadlineDay(c.exemption_deadline)) : "—"}</TableCell>
                  <TableCell>
                    <Chip size="small" label={stageLabel(c.status)} color={c.status === "published" ? "success" : "default"} />
                  </TableCell>
                  <TableCell>
                    <IconButton
                      size="small"
                      aria-label="עריכה"
                      onClick={(e) => {
                        e.stopPropagation();
                        setEditing(c);
                      }}
                    >
                      <EditIcon fontSize="small" />
                    </IconButton>
                    {canArchive(c, today()) && (
                      <Tooltip title="העברה לארכיון">
                        <IconButton
                          size="small"
                          aria-label="העברה לארכיון"
                          onClick={(e) => {
                            e.stopPropagation();
                            setArchiving(c);
                          }}
                        >
                          <ArchiveIcon fontSize="small" />
                        </IconButton>
                      </Tooltip>
                    )}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </Paper>
      )}
      {archived.length > 0 && (
        <Accordion expanded={archiveOpen} onChange={(_, x) => setArchiveOpen(x)} variant="outlined" disableGutters>
          <AccordionSummary expandIcon={<ExpandMoreIcon />}>
            <ArchiveIcon fontSize="small" sx={{ ml: 1, color: "text.secondary" }} />
            <Typography sx={{ fontWeight: 600 }}>ארכיון ({archived.length})</Typography>
          </AccordionSummary>
          <AccordionDetails sx={{ pt: 0 }}>
            <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>
              מחזורים שהסתיימו – לקריאה בלבד. ההיסטוריה, ההוגנות והניקוד ממשיכים לספור אותם. מחזור עובר לכאן אוטומטית שנה אחרי סיומו.
            </Typography>
            <Stack divider={<Box sx={{ borderTop: 1, borderColor: "divider" }} />}>
              {archived.map((c) => (
                <Stack key={c.id} direction="row" spacing={1} sx={{ alignItems: "center", py: 1 }}>
                  <Box sx={{ flex: 1, minWidth: 0 }}>
                    <Typography variant="body2" sx={{ fontWeight: 600 }}>
                      {c.name}
                      {c.id === shown?.id && <Chip size="small" variant="outlined" color="primary" label="בצפייה" sx={{ mr: 1 }} />}
                    </Typography>
                    <Typography variant="caption" color="text.secondary">
                      {fmt(c.start_date)} – {fmt(c.end_date)} · בארכיון מ-{fmt(dayKey(new Date(c.archived_at!)))}
                    </Typography>
                  </Box>
                  <Button size="small" onClick={() => setSelected(c.id)} disabled={c.id === shown?.id}>
                    צפייה
                  </Button>
                  <Tooltip title="החזרה מהארכיון – יחזור לרשימות ויהיה אפשר לערוך אותו">
                    <IconButton size="small" aria-label="החזרה מהארכיון" onClick={() => void setArchived(c, false)}>
                      <UnarchiveIcon fontSize="small" />
                    </IconButton>
                  </Tooltip>
                </Stack>
              ))}
            </Stack>
          </AccordionDetails>
        </Accordion>
      )}
      <Dialog open={!!archiving} onClose={() => setArchiving(null)}>
        <DialogTitle>להעביר את "{archiving?.name}" לארכיון?</DialogTitle>
        <DialogContent>
          <Typography>
            המחזור ייצא מבורר המחזורים ומהרשימות ויהיה לקריאה בלבד. שום נתון לא נמחק: ההיסטוריה, ההוגנות והניקוד ממשיכים לספור אותו. אפשר
            להחזיר אותו מהארכיון בכל עת.
          </Typography>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setArchiving(null)}>ביטול</Button>
          <Button variant="contained" startIcon={<ArchiveIcon />} onClick={() => archiving && void setArchived(archiving, true)}>
            העברה לארכיון
          </Button>
        </DialogActions>
      </Dialog>
      {editing && (
        <CycleDialog
          cycle={editing === "new" ? null : editing}
          all={cycles}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            void load();
          }}
        />
      )}
    </Stack>
  );
}
