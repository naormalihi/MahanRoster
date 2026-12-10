import BoltIcon from "@mui/icons-material/BoltOutlined";
import SearchIcon from "@mui/icons-material/Search";
import CheckIcon from "@mui/icons-material/CheckCircleOutlined";
import WarningIcon from "@mui/icons-material/WarningAmber";
import PeopleIcon from "@mui/icons-material/GroupsOutlined";
import ExpandMoreIcon from "@mui/icons-material/ExpandMore";
import InfoIcon from "@mui/icons-material/InfoOutlined";
import NoteAddIcon from "@mui/icons-material/AddCommentOutlined";
import { DutyNote } from "../components/DutyNote";
import {
  Alert,
  Box,
  Button,
  Chip,
  CircularProgress,
  Collapse,
  IconButton,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  FormControlLabel,
  InputAdornment,
  List,
  ListItemButton,
  ListItemText,
  MenuItem,
  Paper,
  Stack,
  Switch,
  Tab,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableRow,
  Tabs,
  TextField,
  Tooltip,
  Typography,
  useMediaQuery,
  useTheme,
  Menu,
} from "@mui/material";
import { SoldierFactors } from "../components/SoldierFactors";
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useAuth } from "../lib/auth";
import { useCycle } from "../lib/cycleContext";
import { useCanEdit } from "../components/ReadOnly";
import { Mascot } from "../components/Mascot";
import type { SlotRow } from "../lib/baseSchedule";
import { israeliHolidays, type TaskType } from "../lib/catalog";
import { slotName } from "../lib/baseSchedule";
import { absenceDays, type Cycle } from "../lib/cycles";
import { TZ, dayKey, dayLabel, spanLabel } from "../lib/dates";
import { barScale, fairRows, oneDutyByCategory, shortGroupName, verdicts, type FairRow, type Inversion } from "../lib/fairness";
import { SlotActionsDialog } from "../components/SlotActions";
import { NoAccountDialog } from "../components/NoAccountDialog";
import { CheckRow, ChecksCard, DraftChecksBoard, PublishChecksDialog, useDraftChecks } from "../components/DraftChecks";
import { isStaff } from "../lib/api";
import {
  ROLE_LABEL,
  byProfile,
  bySlot,
  countOff,
  dutiesByType,
  loads,
  targetByType,
  performs,
  rankCandidates,
  summarizeReasons,
  type SlotView,
  type WhyItem,
  type Candidate,
  type DraftAssignment,
  type SoldierLoad,
  type Role,
} from "../lib/draft";
import { effective, REASON_LABEL, reasonText, type PotentialCell, type SnapshotSoldier } from "../lib/potential";
import { awayCause, eligibilityOf, noWork, noWorkGroups, noWorkText, slotsByCategory, type EligRow } from "../lib/eligibility";
import type { ExistingSoldier } from "../lib/roster";
import { POOL_LABEL, poolName, poolNames } from "../lib/schedule";
import { careerSwitch } from "../lib/soldiers";
import { useLiveTick } from "../lib/live";
import { inParts } from "../lib/parts";

const dayFmt = new Intl.DateTimeFormat("he-IL", { timeZone: TZ, weekday: "long", day: "numeric", month: "numeric" });
const dm = new Intl.DateTimeFormat("he-IL", { timeZone: TZ, day: "numeric", month: "numeric" });
/** "08:00 – 17:00", "09:00 – 09:00 למחרת", "08:00 – 08:00, יום ג׳ 13.1" – reads right in RTL (3.1.2) */
const span = spanLabel;

function Loading() {
  return (
    <Box sx={{ py: 6, display: "grid", placeItems: "center" }}>
      <CircularProgress />
    </Box>
  );
}

export interface Ctx {
  cycle: Cycle;
  slots: SlotRow[];
  tasks: Map<string, TaskType>;
  soldiers: Map<string, ExistingSoldier>;
  assignments: DraftAssignment[];
  reload: () => void;
  locked: boolean;
  /** Published and editable by this user: a duty opens the board's actions (activate, remove, replace). */
  operate?: boolean;
}

// ---------------------------------------------------------------------------
// Assign / replace dialog
// ---------------------------------------------------------------------------

/**
 * Picks a soldier for a duty: candidates ranked by fit and load, with what each one breaks.
 * Before publishing it edits the draft (a reason always); after publishing ("published") it puts
 * the soldier straight onto the board, and asks for a reason only when a rule is broken.
 */
export function AssignDialog(props: { ctx: Ctx; slot: SlotRow; role: Role; current: DraftAssignment | null; onClose: () => void; published?: boolean }) {
  const live = useLiveTick();
  const { api } = useAuth();
  const { ctx, slot, current } = props;
  const fullScreen = useMediaQuery(useTheme().breakpoints.down("sm"));
  const [cands, setCands] = useState<Candidate[] | null>(null);
  // ממלכ"ת יום: those with priority (parents, qualifying exemption, listed populations) first
  const [priority, setPriority] = useState<Set<string>>(new Set());
  const [q, setQ] = useState("");
  const [showAll, setShowAll] = useState(false);
  const [chosen, setChosen] = useState<Candidate | null>(null);
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    Promise.all([api!.slotCandidates(slot.id), api!.qualifyingPriority(slot.id).catch(() => [] as string[])])
      .then(([c, p]) => {
        const set = new Set(p);
        setPriority(set);
        setCands(rankCandidates(c, set));
      })
      .catch((e) => setError((e as Error).message));
  }, [api, slot.id, live]);

  const shown = (cands ?? []).filter((c) => {
    const s = ctx.soldiers.get(c.soldier_id);
    if (q && !s?.full_name.includes(q.trim())) return false;
    if (!showAll && (c.reasons.length > 0 || c.in_slot)) return false;
    return true;
  });

  async function run(f: () => Promise<unknown>) {
    if (!reason.trim() && (!props.published || warn)) return setError(props.published ? "העובד מפר כלל – חובה לכתוב סיבה" : "חובה לכתוב נימוק");
    setBusy(true);
    setError(null);
    try {
      await f();
      props.onClose();
      ctx.reload();
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  }

  const task = ctx.tasks.get(slot.task_type_id);
  // another duty at the same hours: no one holds two duties at once – not selectable at all
  const overlapOf = (c: Candidate) => c.conflicts.filter((x) => Date.parse(x.starts_at) < Date.parse(slot.ends_at) && Date.parse(x.ends_at) > Date.parse(slot.starts_at));
  const warn = chosen && (chosen.reasons.length > 0 || chosen.conflicts.length > 0);

  return (
    <Dialog open onClose={props.onClose} fullScreen={fullScreen} maxWidth="sm" fullWidth>
      <DialogTitle>
        {current ? `החלפת ${ROLE_LABEL[current.role]}` : `שיבוץ ${ROLE_LABEL[props.role]}`} – {task?.name}
        <Typography variant="body2" color="text.secondary">
          {dayFmt.format(new Date(slot.starts_at))}, {span(slot.starts_at, slot.ends_at)}
        </Typography>
      </DialogTitle>
      <DialogContent dividers>
        <Stack spacing={1.5}>
          {slot.instructions && <DutyNote note={slot.instructions} size={14} />}
          {current && (
            <Alert severity="info" icon={false}>
              <b>{ctx.soldiers.get(current.soldier_id)?.full_name}</b> · {current.explanation}
            </Alert>
          )}
          <Stack direction="row" spacing={1} sx={{ alignItems: "center", flexWrap: "wrap", gap: 1 }}>
            <TextField
              size="small"
              placeholder="חיפוש לפי שם"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              slotProps={{ input: { startAdornment: <InputAdornment position="start"><SearchIcon fontSize="small" /></InputAdornment> } }}
              sx={{ flex: 1, minWidth: 160 }}
            />
            <FormControlLabel control={<Switch checked={showAll} onChange={(e) => setShowAll(e.target.checked)} />} label="גם לא זכאים" />
          </Stack>
          {!cands ? (
            <Loading />
          ) : (
            <List dense sx={{ maxHeight: 340, overflow: "auto", border: 1, borderColor: "divider", borderRadius: 1 }}>
              {shown.slice(0, 150).map((c) => {
                const s = ctx.soldiers.get(c.soldier_id);
                const bad = c.reasons.length > 0;
                const newcomer = c.reasons.includes("grace");
                const clash = overlapOf(c);
                return (
                  <ListItemButton key={c.soldier_id} selected={chosen?.soldier_id === c.soldier_id} onClick={() => setChosen(c)} disabled={!!c.in_slot || clash.length > 0}>
                    <ListItemText
                      primary={
                        <Stack direction="row" spacing={1} sx={{ alignItems: "center", flexWrap: "wrap" }}>
                          <span>{s?.full_name ?? "?"}</span>
                          <Typography component="span" variant="caption" color="text.secondary">
                            {s?.gaf_name} · {s?.rank_name}
                          </Typography>
                          {c.in_slot && <Chip size="small" label={`כבר ${ROLE_LABEL[c.in_slot]}`} />}
                          {newcomer && <Chip size="small" color="info" variant="outlined" label="חדש ביחידה" />}
                          {s?.career_start_date && !s.with_career && careerSwitch(s.career_start_date, ctx.cycle.start_date, ctx.cycle.end_date) && (
                            <Chip size="small" color="secondary" variant="outlined" label={`עובר לקבע ${s.career_start_date.slice(8, 10)}/${s.career_start_date.slice(5, 7)}`} />
                          )}
                          {priority.has(c.soldier_id) && <Chip size="small" color="success" variant="outlined" label="עדיפות – זכאי" />}
                          {bad && !(newcomer && c.reasons.length === 1) && <Chip size="small" color="error" variant="outlined" label="לא זכאי" />}
                          {clash.length > 0 ? (
                            <Chip size="small" color="error" label="משובץ באותו זמן" />
                          ) : (
                            c.conflicts.length > 0 && <Chip size="small" color="warning" variant="outlined" label="מנוחה" />
                          )}
                        </Stack>
                      }
                      secondary={
                        <>
                          ניקוד צפוי {c.cycle_points.toFixed(1)} · {c.cycle_duties} משימות במחזור
                          {bad && ` · ${reasonText(c.reasons)}`}
                          {c.conflicts.length > 0 &&
                            ` · ${c.conflicts.map((x) => `${x.task} ${dm.format(new Date(x.starts_at))}`).join(", ")}`}
                        </>
                      }
                    />
                  </ListItemButton>
                );
              })}
              {shown.length === 0 && (
                <Typography variant="body2" color="text.secondary" sx={{ p: 2 }}>
                  אין עובדים זכאים פנויים. הפעל "גם לא זכאים" כדי לראות את כולם והסיבות.
                </Typography>
              )}
            </List>
          )}
          {warn && (
            <Alert severity="warning">
              {chosen!.reasons.includes("grace") && (
                <div>
                  <b>חדש ביחידה, בתקופת החסד:</b> המנוע לא משבץ אותו. שיבוץ ידני עכשיו ייחשב הקפצה – הוא יקבל ניקוד הקפצה כפיצוי.
                </div>
              )}
              {chosen!.reasons.some((x) => x !== "grace") && <div>לא זכאי: {reasonText(chosen!.reasons.filter((x) => x !== "grace"))}.</div>}
              {chosen!.conflicts.length > 0 && <div>בלי מספיק מנוחה ממשימה אחרת.</div>}
              אפשר לשבץ בכל זאת – {props.published ? "עם סיבה, שנשמרת ביומן" : "הנימוק נשמר ביומן"}.
            </Alert>
          )}
          <TextField
            label={props.published ? (warn ? "סיבה (חובה – העובד מפר כלל)" : "הערה (לא חובה)") : "נימוק (חובה)"}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            fullWidth
          />
          {error && <Alert severity="error">{error}</Alert>}
        </Stack>
      </DialogContent>
      <DialogActions>
        {current && (
          <Button color="error" disabled={busy} onClick={() => run(() => api!.removeAssignment(current.id, reason))} sx={{ ml: "auto" }}>
            הסרה בלי מחליף
          </Button>
        )}
        <Button onClick={props.onClose}>ביטול</Button>
        <Button
          variant="contained"
          disabled={busy || !chosen}
          onClick={() =>
            run(() =>
              props.published
                ? api!.assignPublished(slot.id, props.role, chosen!.soldier_id, reason.trim() || null)
                : api!.manualAssign(slot.id, props.role, chosen!.soldier_id, current?.id ?? null, reason),
            )
          }
        >
          {current ? "החלפה" : "שיבוץ"}
        </Button>
      </DialogActions>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------
// By slot
// ---------------------------------------------------------------------------

type BoardFilter = "" | "missing" | "manual" | "weekend";

/**
 * The whole cycle as one list, day by day (the day stays on top while scrolling). One search finds
 * a soldier, a duty or a date ("6.1"); chips narrow to gaps, manual changes or weekends. A name
 * opens a menu: the soldier's details, or replacing him.
 */
/** The duty's note from the draft (3.8.3): the same "הערה למשימה" the board shows (2.51) – ≤ 300,
 * line breaks kept. While in draft nobody is told; after publishing, the holders are (server). */
const NOTE_MAX = 300;
function NoteDialog({ slot, title, onClose, onSaved }: { slot: SlotRow; title: string; onClose: () => void; onSaved: () => void }) {
  const { api } = useAuth();
  const [text, setText] = useState(slot.instructions ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const save = async (v: string | null) => {
    setBusy(true);
    setError(null);
    try {
      await api!.setSlotNote(slot.id, v);
      onSaved();
      onClose();
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };
  return (
    <Dialog open onClose={onClose} fullWidth maxWidth="xs">
      <DialogTitle>
        הערה למשימה – {title}
        <Typography variant="body2" color="text.secondary">
          {dayFmt.format(new Date(slot.starts_at))}, {span(slot.starts_at, slot.ends_at)}
        </Typography>
      </DialogTitle>
      <DialogContent dividers>
        <TextField
          fullWidth
          multiline
          minRows={3}
          autoFocus
          value={text}
          onChange={(e) => setText(e.target.value.slice(0, NOTE_MAX))}
          placeholder="להביא ציוד, להתייצב בשער הצפוני…"
          helperText={`${text.length}/${NOTE_MAX} · אחרי הפרסום גלויה לכל מי שרואה את הלוח – בלי טלפונים או פרטים אישיים`}
        />
        {error && (
          <Alert severity="error" sx={{ mt: 1 }}>
            {error}
          </Alert>
        )}
      </DialogContent>
      <DialogActions>
        {slot.instructions && (
          <Button color="error" disabled={busy} onClick={() => void save(null)} sx={{ marginInlineEnd: "auto" }}>
            מחיקה
          </Button>
        )}
        <Button onClick={onClose}>ביטול</Button>
        <Button variant="contained" disabled={busy} onClick={() => void save(text.trim() || null)}>
          שמירה
        </Button>
      </DialogActions>
    </Dialog>
  );
}

function BoardView({
  ctx,
  q,
  filter,
  setFilter,
  who,
  setWho,
  onOpenSoldier,
}: {
  ctx: Ctx;
  q: string;
  filter: BoardFilter;
  setFilter: (f: BoardFilter) => void;
  who: string | null;
  setWho: (id: string | null) => void;
  onOpenSoldier: (id: string) => void;
}) {
  const [editing, setEditing] = useState<{ slot: SlotRow; role: Role; current: DraftAssignment | null } | null>(null);
  const [acting, setActing] = useState<string | null>(null);
  const [noting, setNoting] = useState<SlotRow | null>(null);
  // where the chip was when clicked: the chips re-render when the menu opens, so the element itself
  // would be gone and the menu would jump to the corner of the screen
  const [menu, setMenu] = useState<{ at: { top: number; left: number }; a: DraftAssignment; slot: SlotRow } | null>(null);
  const views = useMemo(() => bySlot(ctx.slots, ctx.assignments), [ctx.slots, ctx.assignments]);
  const name = (id: string) => ctx.soldiers.get(id)?.full_name ?? "";
  const terms = q.trim().split(/\s+/).filter(Boolean);
  const dateWords = (iso: string) => {
    const [y, m, d] = dayKey(iso).split("-").map(Number);
    return `${d}.${m} ${d}/${m} ${String(d).padStart(2, "0")}/${String(m).padStart(2, "0")} ${d}.${m}.${y}`;
  };
  const isWeekend = (k: SlotRow, v: SlotView) =>
    [...v.performers, ...v.reserves].some((a) => (a.weekend_units ?? 0) > 0) || [5, 6].includes(new Date(dayKey(k.starts_at) + "T12:00:00Z").getUTCDay());

  const counts = { missing: 0, manual: 0, weekend: 0 };
  for (const k of ctx.slots) {
    const v = views.get(k.id)!;
    if (v.missingPerformers + v.missingReserves > 0) counts.missing++;
    if ([...v.performers, ...v.reserves].some((a) => a.source === "manual")) counts.manual++;
    if (isWeekend(k, v)) counts.weekend++;
  }
  const shown = ctx.slots.filter((k) => {
    const v = views.get(k.id)!;
    const people = [...v.performers, ...v.reserves];
    if (who && !people.some((a) => a.soldier_id === who)) return false;
    if (filter === "missing" && v.missingPerformers + v.missingReserves === 0) return false;
    if (filter === "manual" && !people.some((a) => a.source === "manual")) return false;
    if (filter === "weekend" && !isWeekend(k, v)) return false;
    if (terms.length) {
      const hay = [slotName(k, (id) => ctx.tasks.get(id)?.name), ...people.map((a) => name(a.soldier_id)), dateWords(k.starts_at)].join(" ");
      if (!terms.every((t) => hay.includes(t))) return false;
    }
    return true;
  });
  const byDay = new Map<string, SlotRow[]>();
  for (const k of shown) byDay.set(dayKey(k.starts_at), [...(byDay.get(dayKey(k.starts_at)) ?? []), k]);

  const Name = ({ a, slot }: { a: DraftAssignment; slot: SlotRow }) => {
    const s = ctx.soldiers.get(a.soldier_id);
    return (
      <Tooltip title={a.explanation ?? ""}>
        <Chip
          size="small"
          variant={performs(a) ? "filled" : "outlined"}
          color={a.source === "manual" ? "secondary" : "default"}
          icon={a.is_surprise ? <BoltIcon /> : undefined}
          label={`${a.status === "reserve_activated" ? "עתודה שהופעלה: " : a.role === "reserve" ? "עתודה: " : ""}${s?.full_name ?? "?"}`}
          onClick={(e) => {
            e.stopPropagation();
            const r = e.currentTarget.getBoundingClientRect();
            setMenu({ at: { top: r.bottom, left: r.left + r.width / 2 }, a, slot });
          }}
          sx={{ maxWidth: "100%" }}
        />
      </Tooltip>
    );
  };
  const Missing = ({ slot, role, n }: { slot: SlotRow; role: Role; n: number }) =>
    n > 0 ? (
      <Chip
        size="small"
        color="error"
        label={`חסר ${ROLE_LABEL[role]}${n > 1 ? ` ×${n}` : ""}`}
        onClick={ctx.locked ? undefined : () => setEditing({ slot, role, current: null })}
      />
    ) : null;
  const chip = (f: BoardFilter, label: string) => (
    <Chip
      key={f || "all"}
      label={label}
      color={filter === f ? "primary" : "default"}
      variant={filter === f ? "filled" : "outlined"}
      onClick={() => setFilter(f)}
    />
  );

  return (
    <Stack spacing={1.5}>
      <Stack direction="row" spacing={1} sx={{ overflowX: "auto", pb: 0.5, "& > *": { flexShrink: 0 } }}>
        {chip("", `הכל · ${ctx.slots.length}`)}
        {counts.missing > 0 && chip("missing", `חסרים · ${counts.missing}`)}
        {counts.manual > 0 && chip("manual", `ידני · ${counts.manual}`)}
        {chip("weekend", `סופ״ש וחגים · ${counts.weekend}`)}
      </Stack>
      {who && (
        <Alert
          severity="info"
          action={
            <Button color="inherit" size="small" onClick={() => setWho(null)}>
              הכול
            </Button>
          }
        >
          {shown.length ? (
            <>
              המשימות של <b>{name(who)}</b> ({shown.length})
            </>
          ) : (
            <>
              ל<b>{name(who)}</b> אין משימות בטיוטה.{" "}
              <Button size="small" onClick={() => onOpenSoldier(who)}>
                למה?
              </Button>
            </>
          )}
        </Alert>
      )}
      {shown.length === 0 && !who && <Alert severity="info">אין משבצות שמתאימות לחיפוש.</Alert>}
      {[...byDay].map(([day, list]) => (
        <Box key={day}>
          <Typography
            variant="subtitle1"
            sx={{
              position: "sticky",
              top: { xs: 56, sm: 64 },
              zIndex: 2,
              bgcolor: "background.default",
              py: 0.5,
              fontWeight: 700,
              color: "primary.main",
            }}
          >
            {dayFmt.format(new Date(day + "T12:00:00Z"))}
          </Typography>
          <Stack spacing={1}>
            {list.map((k) => {
              const v = views.get(k.id)!;
              const t = ctx.tasks.get(k.task_type_id);
              return (
                <Paper
                  key={k.id}
                  variant="outlined"
                  onClick={ctx.operate ? () => setActing(k.id) : undefined}
                  sx={{ p: 1.25, borderInlineStart: `4px solid ${t?.color ?? "#999"}`, minWidth: 0, cursor: ctx.operate ? "pointer" : undefined }}
                >
                  <Stack direction="row" sx={{ alignItems: "baseline", mb: 0.75, flexWrap: "wrap", columnGap: 1 }}>
                    <Typography sx={{ fontWeight: 600, flex: 1, minWidth: 0 }}>{t?.name}</Typography>
                    <Typography variant="caption" color="text.secondary" sx={{ whiteSpace: "nowrap" }}>
                      {span(k.starts_at, k.ends_at)}
                    </Typography>
                    {/* the duty's note from the draft (3.8.3) */}
                    {!ctx.locked && !k.instructions && (
                      <IconButton
                        size="small"
                        aria-label="הוספת הערה"
                        title="הוספת הערה"
                        onClick={(e) => {
                          e.stopPropagation();
                          setNoting(k);
                        }}
                        sx={{ p: 0.25, alignSelf: "center" }}
                      >
                        <NoteAddIcon sx={{ fontSize: 17 }} />
                      </IconButton>
                    )}
                  </Stack>
                  {k.instructions && (
                    <Box
                      onClick={
                        ctx.locked
                          ? undefined
                          : (e) => {
                              e.stopPropagation();
                              setNoting(k);
                            }
                      }
                      title={ctx.locked ? undefined : "עריכת ההערה"}
                      sx={{
                        mb: 0.75,
                        cursor: ctx.locked ? undefined : "pointer",
                        display: "-webkit-box",
                        WebkitLineClamp: 2,
                        WebkitBoxOrient: "vertical",
                        overflow: "hidden",
                      }}
                    >
                      <DutyNote note={k.instructions} />
                    </Box>
                  )}
                  <Stack direction="row" sx={{ flexWrap: "wrap", gap: 0.75 }}>
                    {v.performers.map((a) => (
                      <Name key={a.id} a={a} slot={k} />
                    ))}
                    <Missing slot={k} role="performer" n={v.missingPerformers} />
                    {v.reserves.map((a) => (
                      <Name key={a.id} a={a} slot={k} />
                    ))}
                    <Missing slot={k} role="reserve" n={v.missingReserves} />
                  </Stack>
                </Paper>
              );
            })}
          </Stack>
        </Box>
      ))}
      <Menu
        open={!!menu}
        anchorReference="anchorPosition"
        anchorPosition={menu?.at}
        transformOrigin={{ vertical: "top", horizontal: "center" }}
        onClose={() => setMenu(null)}
      >
        <MenuItem
          onClick={() => {
            onOpenSoldier(menu!.a.soldier_id);
            setMenu(null);
          }}
        >
          פרטי {name(menu?.a.soldier_id ?? "")}
        </MenuItem>
        {!ctx.locked && (
          <MenuItem
            onClick={() => {
              setEditing({ slot: menu!.slot, role: menu!.a.role, current: menu!.a });
              setMenu(null);
            }}
          >
            החלפה או הסרה
          </MenuItem>
        )}
      </Menu>
      {editing && <AssignDialog ctx={ctx} {...editing} onClose={() => setEditing(null)} />}
      {acting && <SlotActionsDialog slotId={acting} onClose={() => setActing(null)} onChanged={ctx.reload} />}
      {noting && <NoteDialog slot={noting} title={ctx.tasks.get(noting.task_type_id)?.name ?? ""} onClose={() => setNoting(null)} onSaved={ctx.reload} />}
    </Stack>
  );
}

// ---------------------------------------------------------------------------
// Load per soldier
// ---------------------------------------------------------------------------

/** What the draft page showed last, per cycle – shown at once when coming back, refreshed behind it. */
const draftCache = new Map<
  string,
  { slots: SlotRow[]; assignments: DraftAssignment[]; snapshot: SnapshotSoldier[]; cells: PotentialCell[] | null }
>();
/** The out-of-turn check, per cycle, likewise. */
const inversionCache = new Map<string, Inversion[]>();
/** slots per request of the out-of-turn check (3.4.1: each slot about 10 ms since the candidates list got faster) */
const INVERSION_PART = 25;

/** The fairness picture of the draft – shared by the health tile and the soldiers view. */
function useFairness(ctx: Ctx, snapshot: SnapshotSoldier[], cells: PotentialCell[] | null, categories: Map<string, string>, tolerance: number) {
  const live = useLiveTick();
  const ls = useMemo(() => loads(snapshot, ctx.assignments), [snapshot, ctx.assignments]);
  const groupName = useMemo(() => poolNames(snapshot), [snapshot]);
  const rank = useMemo(() => new Map(snapshot.map((s) => [s.soldier_id, s.rank_name])), [snapshot]);
  // the duty categories each soldier is open to, by name (the potential matrix)
  const openNames = useMemo(() => {
    const m = new Map<string, string[]>();
    for (const c of cells ?? []) if (effective(c) > 0) m.set(c.soldier_id, [...(m.get(c.soldier_id) ?? []), categories.get(c.category_id) ?? "?"]);
    return m;
  }, [cells, categories]);
  const profileOf = useCallback(
    (id: string) => (cells ? [...(openNames.get(id) ?? [])].sort((a, b) => a.localeCompare(b, "he")).join(" + ") : "הכול"),
    [cells, openNames],
  );
  // what one duty open to each soldier is worth this cycle: a gap within it evens out next cycle
  const oneDutyOf = useMemo(() => {
    const slotCat = new Map(ctx.slots.map((k) => [k.id, ctx.tasks.get(k.task_type_id)?.category_id ?? undefined]));
    const byCat = oneDutyByCategory(ctx.assignments, (id) => slotCat.get(id) ?? undefined);
    const top = Math.max(0, ...byCat.values());
    const open = new Map<string, string[]>();
    for (const c of cells ?? []) if (effective(c) > 0) open.set(c.soldier_id, [...(open.get(c.soldier_id) ?? []), c.category_id]);
    return (id: string) => {
      const v = Math.max(0, ...(open.get(id) ?? []).map((c) => byCat.get(c) ?? 0));
      return v || top;
    };
  }, [ctx.slots, ctx.tasks, ctx.assignments, cells]);
  // leaving during the cycle: not compared – there is no next cycle to even him out
  const leaving = useCallback(
    (id: string) => {
      const r = ctx.soldiers.get(id)?.release_date;
      return r && r >= ctx.cycle.start_date && r < ctx.cycle.end_date ? `משתחרר ${Number(r.slice(8, 10))}.${Number(r.slice(5, 7))}` : null;
    },
    [ctx.soldiers, ctx.cycle.start_date, ctx.cycle.end_date],
  );
  const rows = useMemo(() => fairRows(ls, profileOf, tolerance, oneDutyOf, leaving), [ls, profileOf, tolerance, oneDutyOf, leaving]);
  // duties given out of turn – asked from the server, which checks who was free that day
  const { api } = useAuth();
  const [inversions, setInversions] = useState<Inversion[] | null>(() => inversionCache.get(ctx.cycle.id) ?? null);
  // asked in parts (3.2.4): a few slots per request – a full cycle at once ran past the time limit;
  // a part that fails twice is "לא נבדק", never "✓ תקין"
  const [invProgress, setInvProgress] = useState<{ done: number; total: number } | null>(null);
  const [invFailed, setInvFailed] = useState(false);
  const [invRetry, setInvRetry] = useState(0);
  useEffect(() => {
    if (!ctx.assignments.length) return setInversions([]);
    let on = true;
    const t = setTimeout(async () => {
      const now = Date.now();
      const current = (r: Inversion[]) => r.filter((i) => Date.parse(i.ends_at) > now);
      // 3.3: the server keeps the check (the worker computes it after each run) – shown at once
      const kept = await api!.inversionCache(ctx.cycle.id).catch(() => null);
      if (!on) return;
      if (kept?.rows) {
        const r = current(kept.rows);
        inversionCache.set(ctx.cycle.id, r);
        setInversions(r);
        setInvFailed(false);
      }
      if (kept?.fresh) return setInvProgress(null);
      // the draft changed since (or nothing kept yet): checked again in parts, the kept result shown
      // meanwhile, and the new one kept for the next time
      const future = new Set(ctx.slots.filter((k) => Date.parse(k.ends_at) > now).map((k) => k.id));
      const slotIds = [...new Set(ctx.assignments.filter((a) => a.role === "performer" && future.has(a.slot_id)).map((a) => a.slot_id))];
      inParts(slotIds, INVERSION_PART, (part) => api!.orderInversions(ctx.cycle.id, part), {
        parallel: 3,
        onProgress: (_p, _t, done, total) => on && setInvProgress({ done, total }),
        cancelled: () => !on,
      }).then(
        (r) => {
          if (!on) return;
          inversionCache.set(ctx.cycle.id, r);
          setInversions(r);
          setInvFailed(false);
          setInvProgress(null);
          if (kept) void api!.saveInversionCache(ctx.cycle.id, kept.stamp, r).catch(() => undefined);
        },
        () => {
          if (!on) return;
          setInvProgress(null);
          // a kept result stays on screen; with none, it is "לא נבדק", never "✓ תקין"
          if (!kept?.rows) {
            setInversions([]);
            setInvFailed(true);
          }
        },
      );
    }, 400);
    return () => {
      on = false;
      clearTimeout(t);
    };
  }, [api, ctx.cycle.id, ctx.assignments, ctx.slots, live, invRetry]);
  const retryInversions = useCallback(() => {
    inversionCache.delete(ctx.cycle.id);
    setInvFailed(false);
    setInversions(null);
    setInvRetry((n) => n + 1);
  }, [ctx.cycle.id]);
  const verdict = useMemo(() => verdicts(rows), [rows]);
  const outliers = useMemo(() => rows.filter((r) => r.outlier).length, [rows]);
  // what each soldier can be given at all: open categories and the slots the cycle has for them
  const perCategory = useMemo(() => slotsByCategory(ctx.slots, ctx.tasks), [ctx.slots, ctx.tasks]);
  const cellsOf = useMemo(() => {
    const m = new Map<string, PotentialCell[]>();
    for (const c of cells ?? []) m.set(c.soldier_id, [...(m.get(c.soldier_id) ?? []), c]);
    return m;
  }, [cells]);
  const elig = useCallback(
    (id: string): EligRow[] => eligibilityOf(id, cellsOf.get(id) ?? [], categories, perCategory),
    [cellsOf, categories, perCategory],
  );
  const idle = useMemo(
    () => noWorkGroups(snapshot.map((s) => s.soldier_id), elig, (id) => rank.get(id) ?? ""),
    [snapshot, elig, rank],
  );
  // only the real ones: an explained row is the engine's own order of concerns (3.3.2)
  const problems = outliers + (inversions?.filter((i) => !i.explained).length ?? 0) + (invFailed ? 1 : 0);
  // the verdict needs every piece: the potential matrix (who is compared with whom, who has no duty) and
  // the server's out-of-turn check – until then it is "בודק…", never a partial count that changes
  const ready = !!cells && inversions !== null;
  return {
    ls, groupName, rank, openNames, rows, verdict, outliers, inversions, problems, tolerance, hasCells: !!cells, ready, elig, idle,
    invProgress, invFailed, retryInversions,
  };
}
type Fairness = ReturnType<typeof useFairness>;

function LoadTab({
  ctx,
  fair,
  q,
  onlyOut,
  setOnlyOut,
  onOpen,
  flash = 0,
}: {
  ctx: Ctx;
  fair: Fairness;
  q: string;
  onlyOut: boolean;
  setOnlyOut: (v: boolean) => void;
  onOpen: (soldierId: string) => void;
  /** bumped when "איזון" was tapped: the group shown flashes */
  flash?: number;
}) {
  const { ls, groupName, rank, openNames, rows, verdict } = fair;
  // groups that need a look first (most outliers first), then the big ones
  const keys = [...verdict.keys()].sort(
    (a, b) => verdict.get(b)!.outliers.length - verdict.get(a)!.outliers.length || verdict.get(b)!.soldiers - verdict.get(a)!.soldiers,
  );
  const [picked, setPool] = useState("");
  const [breakdown, setBreakdown] = useState(false);
  const [catsOpen, setCatsOpen] = useState(false);
  const pool = keys.includes(picked) ? picked : keys[0] ?? "";
  const v = verdict.get(pool);
  const credited = ls.some((l) => l.creditDays > 0);

  const [gaf, setGaf] = useState("");
  const [sort, setSort] = useState<"diff" | "score" | "name" | "most" | "fewest">("score");
  const [showExplained, setShowExplained] = useState(false);

  const inPool = rows.filter((r) => r.pool === pool);
  const gafim = [...new Set(inPool.map((r) => ctx.soldiers.get(r.soldier_id)?.gaf_name ?? ""))].filter(Boolean).sort();
  const name = (id: string) => ctx.soldiers.get(id)?.full_name ?? "?";
  const shown = inPool
    .filter((r) => (!q || name(r.soldier_id).includes(q.trim())) && (!gaf || ctx.soldiers.get(r.soldier_id)?.gaf_name === gaf) && (!onlyOut || r.outlier))
    .sort((a, b) =>
      sort === "name"
        ? name(a.soldier_id).localeCompare(name(b.soldier_id), "he")
        : sort === "diff"
          ? Math.abs(b.diff) - Math.abs(a.diff)
          : // by duties this cycle (ties: by score)
            sort === "most"
            ? b.duties - a.duties || b.expected - a.expected
            : sort === "fewest"
              ? a.duties - b.duties || a.expected - b.expected
              : b.expected - a.expected,
    );
  // the group's own scale (3.2.5): opening, credit and this cycle's points are visible apart
  const scale = barScale(inPool);
  const profiles = fair.hasCells ? byProfile(inPool, (id) => [...(openNames.get(id) ?? [])]) : [];
  const notCompared = inPool.filter((r) => !r.compared).length;
  // min / mean / max of the compared ones: the cumulative score and this cycle's duties (2.95)
  const cmp = inPool.filter((r) => r.compared);
  const stat = (f: (r: (typeof inPool)[number]) => number) => {
    if (!cmp.length) return null;
    const vals = cmp.map(f);
    const lo = Math.min(...vals);
    const hi = Math.max(...vals);
    return {
      lo,
      hi,
      mean: vals.reduce((a, b) => a + b, 0) / vals.length,
      loIds: cmp.filter((r) => f(r) === lo).map((r) => r.soldier_id),
      hiIds: cmp.filter((r) => f(r) === hi).map((r) => r.soldier_id),
    };
  };
  const scoreStat = stat((r) => Math.round(r.expected * 10) / 10);
  const dutyStat = stat((r) => r.duties);
  const listRef = useRef<HTMLDivElement>(null);
  /** a min/max: one employee – his window; several – the list, sorted to them */
  const showWho = (ids: string[], by: "most" | "fewest" | "score") => {
    if (ids.length === 1) return onOpen(ids[0]);
    setOnlyOut(false);
    setSort(by);
    setTimeout(() => listRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }), 60);
  };
  // a signed number keeps its sign on the left inside Hebrew text
  const sign = (n: number) => `\u2066${n > 0 ? "+" : ""}${n.toFixed(1)}\u2069`;
  // a real duty out of turn, and one the engine kept for a concern it puts first (3.3.2)
  const realInv = (fair.inversions ?? []).filter((x) => !x.explained);
  const explainedInv = (fair.inversions ?? []).filter((x) => !!x.explained);
  const invRow = (x: Inversion) => (
    <Box key={x.assignment_id} sx={{ py: 0.75 }}>
      <Typography variant="body2" sx={{ fontWeight: 600 }}>
        {x.task_name} · {dayLabel(x.starts_at)}
      </Typography>
      <Typography variant="body2">
        שובץ:{" "}
        <Box component="span" role="button" tabIndex={0} onClick={() => onOpen(x.assigned_id)} sx={{ fontWeight: 600, cursor: "pointer", textDecoration: "underline" }}>
          {name(x.assigned_id)}
        </Box>{" "}
        ({Number(x.assigned_total).toFixed(1)} נק׳) · היה פנוי:{" "}
        <Box component="span" role="button" tabIndex={0} onClick={() => onOpen(x.skipped_id)} sx={{ fontWeight: 600, cursor: "pointer", textDecoration: "underline" }}>
          {name(x.skipped_id)}
        </Box>{" "}
        ({Number(x.skipped_total).toFixed(1)} נק׳) · המשימה {Number(x.points).toFixed(1)} נק׳
      </Typography>
      {x.explained && (
        <Typography variant="caption" color="text.secondary" component="div">
          למה: {x.explained}
        </Typography>
      )}
    </Box>
  );

  if (!fair.ready)
    return (
      <Stack direction="row" spacing={1} sx={{ alignItems: "center", justifyContent: "center", py: 4, color: "text.secondary" }}>
        <CircularProgress size={18} />
        <Typography variant="body2">בודק את האיזון…</Typography>
      </Stack>
    );

  return (
    <Stack spacing={1.5}>
      {!!realInv.length && (
        <Paper variant="outlined" sx={{ p: 1.5, borderColor: "warning.main" }}>
          <Stack direction="row" spacing={1} sx={{ alignItems: "flex-start", mb: 0.5 }}>
            <WarningIcon color="warning" fontSize="small" sx={{ mt: 0.25 }} />
            <Box>
              <Typography sx={{ fontWeight: 700, fontSize: 14 }}>שיבוץ לא לפי התור – {realInv.length}</Typography>
              <Typography variant="body2" color="text.secondary">
                מישהו מאותה קבוצה היה פנוי וזכאי, הניקוד שלו נמוך לפחות בפעם וחצי ממה שהמשימה שווה (החלפה הייתה מקרבת אותם), והיא לא הייתה פוגעת ביעד המשימות או בסופי השבוע.
              </Typography>
            </Box>
          </Stack>
          <Stack divider={<Box sx={{ borderTop: 1, borderColor: "divider" }} />}>
            {realInv.slice(0, 10).map(invRow)}
          </Stack>
          {realInv.length > 10 && (
            <Typography variant="caption" color="text.secondary">
              ועוד {realInv.length - 10}.
            </Typography>
          )}
        </Paper>
      )}
      {!!explainedInv.length && (
        <Paper variant="outlined" sx={{ p: 1.5 }}>
          <Box
            role="button"
            tabIndex={0}
            onClick={() => setShowExplained((v) => !v)}
            onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && (e.preventDefault(), setShowExplained((v) => !v))}
            sx={{ display: "flex", alignItems: "center", gap: 1, cursor: "pointer" }}
          >
            <Typography sx={{ fontWeight: 600, fontSize: 14, color: "text.secondary", flex: 1 }}>
              לא לפי הניקוד, מוסבר – {explainedInv.length}
            </Typography>
            <ExpandMoreIcon sx={{ color: "text.disabled", transform: showExplained ? "rotate(180deg)" : undefined }} />
          </Box>
          <Collapse in={showExplained}>
            <Typography variant="body2" color="text.secondary" sx={{ mt: 0.5 }}>
              היה פנוי מישהו עם ניקוד נמוך יותר, אבל החלפה כמעט לא הייתה מקרבת אותם, או שהייתה פוגעת ביעד המשימות או בסופי השבוע – שהמנוע מעדיף קודם. לא בעיה.
            </Typography>
            <Stack divider={<Box sx={{ borderTop: 1, borderColor: "divider" }} />}>
              {explainedInv.map(invRow)}
            </Stack>
          </Collapse>
        </Paper>
      )}
      <GroupList
        groups={keys.map((p) => ({ key: p, name: poolName(groupName, p), soldiers: verdict.get(p)!.soldiers, problems: verdict.get(p)!.outliers.length }))}
        selected={pool}
        onSelect={setPool}
      />

      {v && (
        <Paper
          key={`g${flash}`}
          variant="outlined"
          sx={(t) => ({
            p: 1.5,
            ...(flash > 0 && {
              "@keyframes groupFlash": { "0%": { boxShadow: `0 0 0 2px ${t.palette.primary.main}` }, "100%": { boxShadow: "0 0 0 0 transparent" } },
              animation: "groupFlash 1.6s ease-out",
            }),
          })}
        >
          {/* the group: its name, one verdict line; the categories and the explanations on a tap */}
          <Stack direction="row" spacing={1} sx={{ alignItems: "flex-start", mb: 0.5 }}>
            {v.outliers.length ? <WarningIcon color="warning" fontSize="small" sx={{ mt: 0.25 }} /> : <CheckIcon color="success" fontSize="small" sx={{ mt: 0.25 }} />}
            <Box sx={{ flex: 1, minWidth: 0 }}>
              {(() => {
                // "קבע · א + ב + ג": the population as the title, the categories behind a chevron
                const full = poolName(groupName, pool);
                const [pop, ...rest] = full.split(" · ");
                const cats = rest.join(" · ").split(" + ").filter(Boolean);
                return (
                  <>
                    <Box
                      component={cats.length ? "button" : "div"}
                      type={cats.length ? "button" : undefined}
                      onClick={cats.length ? () => setCatsOpen((o) => !o) : undefined}
                      sx={{ all: "unset", cursor: cats.length ? "pointer" : "default", display: "flex", alignItems: "center", gap: 0.5 }}
                    >
                      <Typography sx={{ fontWeight: 700, fontSize: 15 }}>
                        {pop}
                        {cats.length > 0 && (
                          <Typography component="span" color="text.secondary" sx={{ fontWeight: 400, fontSize: 14 }}>
                            {" "}· {cats.length === 1 ? cats[0] : `${cats.length} קטגוריות`}
                          </Typography>
                        )}
                      </Typography>
                      {cats.length > 1 && (
                        <ExpandMoreIcon fontSize="small" sx={{ color: "text.secondary", transform: catsOpen ? "rotate(180deg)" : undefined, transition: "transform .15s" }} />
                      )}
                    </Box>
                    <Collapse in={catsOpen && cats.length > 1} unmountOnExit>
                      <Stack direction="row" useFlexGap spacing={0.5} sx={{ flexWrap: "wrap", mt: 0.75 }}>
                        {cats.map((c) => (
                          <Chip key={c} size="small" variant="outlined" label={c} sx={{ maxWidth: "100%", color: "text.secondary", borderColor: "divider" }} />
                        ))}
                      </Stack>
                    </Collapse>
                  </>
                );
              })()}
              <Typography variant="body2" color="text.secondary" sx={{ mt: 0.5 }}>
                {v.outliers.length === 0 ? (
                  <>
                    <Box component="span" sx={{ color: "success.main", fontWeight: 700 }}>
                      מאוזן
                    </Box>{" "}
                    · {v.compared} נבדקו
                  </>
                ) : (
                  <>
                    <Box component="span" sx={{ color: "warning.main", fontWeight: 700 }}>
                      {v.outliers.length} עם פער
                    </Box>{" "}
                    · הכי רחוק:{" "}
                    <Box
                      component="span"
                      role="button"
                      tabIndex={0}
                      onClick={() => onOpen(v.outliers[0].soldier_id)}
                      sx={{ fontWeight: 700, color: "text.primary", cursor: "pointer", textDecoration: "underline", textUnderlineOffset: 3 }}
                    >
                      {name(v.outliers[0].soldier_id)}
                    </Box>{" "}
                    <Box component="span" dir="ltr" sx={{ fontWeight: 600 }}>
                      {sign(v.outliers[0].diff)}
                    </Box>{" "}
                    נק׳
                  </>
                )}
              </Typography>
              {scoreStat && dutyStat && (
                <Box
                  sx={{
                    display: "grid",
                    gridTemplateColumns: "56px repeat(3, minmax(0, 1fr))",
                    alignItems: "center",
                    rowGap: 0.25,
                    my: 1,
                    py: 0.75,
                    borderTop: 1,
                    borderBottom: 1,
                    borderColor: "divider",
                  }}
                >
                  <span />
                  {["מינ׳", "ממוצע", "מקס׳"].map((h) => (
                    <Typography key={h} variant="caption" color="text.secondary" sx={{ textAlign: "center" }}>
                      {h}
                    </Typography>
                  ))}
                  {(
                    [
                      ["ניקוד", scoreStat, (n: number) => n.toFixed(1), "score", "score"],
                      ["משימות", dutyStat, (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(1)), "fewest", "most"],
                    ] as const
                  ).map(([label, st, fmt, loSort, hiSort]) => (
                    <Fragment key={label}>
                      <Typography variant="body2" color="text.secondary">
                        {label}
                      </Typography>
                      {(
                        [
                          [st.lo, st.loIds, loSort],
                          [st.mean, null, null],
                          [st.hi, st.hiIds, hiSort],
                        ] as const
                      ).map(([val, ids, by], i) => (
                        <Box
                          key={i}
                          component={ids ? "button" : "div"}
                          type={ids ? "button" : undefined}
                          onClick={ids && by ? () => showWho([...ids], by) : undefined}
                          sx={{
                            all: "unset",
                            boxSizing: "border-box",
                            textAlign: "center",
                            borderRadius: 1,
                            px: 0.5,
                            py: 0.25,
                            minWidth: 0,
                            cursor: ids ? "pointer" : "default",
                            "&:hover": ids ? { bgcolor: "action.hover" } : undefined,
                            "&:focus-visible": { outline: 2, outlineColor: "primary.main" },
                          }}
                        >
                          <Typography sx={{ fontWeight: 700, fontSize: 15, lineHeight: 1.3 }}>{fmt(val)}</Typography>
                          <Typography variant="caption" color="text.secondary" noWrap sx={{ display: "block" }}>
                            {ids ? (ids.length === 1 ? name(ids[0]) : `${ids.length} עובדים`) : "\u00a0"}
                          </Typography>
                        </Box>
                      ))}
                    </Fragment>
                  ))}
                </Box>
              )}
              <Button size="small" sx={{ px: 0, minWidth: 0 }} onClick={() => setBreakdown((b) => !b)} endIcon={<ExpandMoreIcon sx={{ transform: breakdown ? "rotate(180deg)" : undefined }} />}>
                פירוט לפי קטגוריות{notCompared ? ` · ${notCompared} לא נבדקו` : ""}
              </Button>
            </Box>
            <Tooltip
              enterTouchDelay={0}
              leaveTouchDelay={6000}
              title={
                <>
                  פער = יותר ממשימה אחת מהממוצע של מי שזכאים לאותן משימות, כולל מחזורים קודמים. פער של עד משימה אחת – כך המשימות מתחלקות במחזור קצר, וזה
                  יתאזן במחזור הבא.
                  {v.outliers.length > 0 && ` הכי רחוק: ממוצע עמיתיו ${v.outliers[0].ref.toFixed(1)}, משימה אחת עד ${v.outliers[0].oneDuty.toFixed(1)}.`}
                  <br />
                  הפס = הניקוד הצפוי (קודם + זיכוי + המחזור). הקו = ממוצע מי שזכאים לאותן משימות, והרקע סביבו = הטווח המותר. לחיצה על עובד מציגה את
                  הפירוט.
                </>
              }
            >
              <IconButton size="small" aria-label="מה רואים בגרף">
                <InfoIcon fontSize="small" />
              </IconButton>
            </Tooltip>
          </Stack>

          <Collapse in={breakdown} unmountOnExit>
            <Stack spacing={1.5} sx={{ mb: 1.5, p: 1.5, bgcolor: "action.hover", borderRadius: 1 }}>
              <Typography variant="body2" color="text.secondary">
                קבוצה = עובדים מאותה אוכלוסייה שיכולים להתחלק בעומס. בתוכה, כל עובד נמדד מול מי שזכאים לאותן קטגוריות משימה. עובד שלא זכאי לאף
                קטגוריה, או שהוא היחיד בצירוף שלו, לא נבדק.
                {credited && " זיכוי = ימים מחוץ ליחידה שלא מבחירה, כפול העומס היומי הממוצע של הקבוצה."}
                {ls.some((l) => l.dutyTarget != null) &&
                  " יעד = מספר המשימות שהמנוע כיוון אליו: חלקו ההוגן בכל משימה שהוא כשיר לה (עד ±1 בלי מחיר); בכתום – רחוק מהיעד ביותר מ-2."}
              </Typography>
              {profiles.length > 0 && (
                <Box sx={{ overflowX: "auto" }}>
                  <Table size="small">
                    <TableHead>
                      <TableRow>
                        {["קטגוריות פתוחות", "עובדים", "ממוצע", "מינימום", "מקסימום"].map((h) => (
                          <TableCell key={h}>{h}</TableCell>
                        ))}
                      </TableRow>
                    </TableHead>
                    <TableBody>
                      {profiles.map((p) => (
                        <TableRow key={p.key}>
                          <TableCell>{p.key}</TableCell>
                          <TableCell>{p.soldiers}</TableCell>
                          <TableCell sx={{ fontWeight: 600 }}>{p.mean.toFixed(1)}</TableCell>
                          <TableCell>{p.min.toFixed(1)}</TableCell>
                          <TableCell>{p.max.toFixed(1)}</TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </Box>
              )}
            </Stack>
          </Collapse>

          <Box ref={listRef} sx={{ display: "grid", gap: 1, gridTemplateColumns: "1fr 1fr auto", alignItems: "center", mb: 1, scrollMarginTop: 88 }}>
            <TextField size="small" select label="מסגרת" value={gaf} onChange={(e) => setGaf(e.target.value)}>
              <MenuItem value="">כל המסגרות</MenuItem>
              {gafim.map((g) => (
                <MenuItem key={g} value={g}>
                  {g}
                </MenuItem>
              ))}
            </TextField>
            <TextField size="small" select label="מיון" value={sort} onChange={(e) => setSort(e.target.value as typeof sort)}>
              <MenuItem value="score">לפי ניקוד</MenuItem>
              <MenuItem value="diff">לפי פער מהממוצע</MenuItem>
              <MenuItem value="most">הכי הרבה משימות</MenuItem>
              <MenuItem value="fewest">הכי מעט משימות</MenuItem>
              <MenuItem value="name">לפי שם</MenuItem>
            </TextField>
            <FormControlLabel
              sx={{ mx: 0, "& .MuiFormControlLabel-label": { fontSize: 13, whiteSpace: "nowrap" } }}
              control={<Switch size="small" checked={onlyOut} onChange={(e) => setOnlyOut(e.target.checked)} />}
              label="רק בעיות"
            />
          </Box>
        <BarLegend />
        <Stack divider={<Box sx={{ borderTop: 1, borderColor: "divider" }} />}>
          {shown.map((r) => {
            const s = ctx.soldiers.get(r.soldier_id);
            const pct = (n: number) => `${Math.max(0, Math.min(100, ((n - scale.lo) / (scale.hi - scale.lo)) * 100))}%`;
            const span = (a: number, b: number) => `calc(${pct(b)} - ${pct(a)})`;
            const clipped = r.baseline < scale.lo;
            const cycleColor = !r.compared ? "grey.400" : r.outlier ? (r.diff > 0 ? "warning.main" : "info.main") : "primary.main";
            return (
              <Box
                key={r.soldier_id}
                role="button"
                tabIndex={0}
                onClick={() => onOpen(r.soldier_id)}
                onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && (e.preventDefault(), onOpen(r.soldier_id))}
                sx={{
                  display: "grid",
                  gridTemplateColumns: { xs: "1fr 76px", sm: "200px 1fr 92px" },
                  gap: { xs: 0.5, sm: 1.5 },
                  alignItems: "center",
                  py: 0.75,
                  px: 0.5,
                  cursor: "pointer",
                  borderRadius: 1,
                  "&:hover": { bgcolor: "action.hover" },
                }}
              >
                <Box sx={{ minWidth: 0 }}>
                  <Typography sx={{ fontWeight: 600, fontSize: 14 }} noWrap>
                    {s?.full_name}
                    {r.manual > 0 && <Chip size="small" color="secondary" variant="outlined" label="ידני" sx={{ mr: 0.5, height: 18 }} />}
                  </Typography>
                  <Typography variant="caption" color="text.secondary" noWrap component="div">
                    {s?.gaf_name} · {rank.get(r.soldier_id)} ·{" "}
                    <Box component="span" sx={{ color: countOff(r) != null && Math.abs(countOff(r)!) > 2 ? "warning.main" : undefined }}>
                      {r.duties} משימות{r.dutyTarget != null ? ` (יעד ${r.dutyTarget.toFixed(1)})` : ""}
                    </Box>
                    {r.weekends ? ` · ${r.weekends} סופ״ש` : ""}
                    {r.reserves ? ` · ${r.reserves} עתודות` : ""}
                  </Typography>
                </Box>
                <Box sx={{ gridColumn: { xs: "1 / -1", sm: "auto" }, gridRow: { xs: 2, sm: "auto" }, minWidth: 0 }}>
                <Box sx={{ position: "relative", height: 14 }}>
                  {r.compared && (
                    <Box
                      sx={{
                        position: "absolute",
                        insetInlineStart: pct(Math.max(0, r.ref - r.limit)),
                        width: `calc(${pct(r.ref + r.limit)} - ${pct(Math.max(0, r.ref - r.limit))})`,
                        top: 0,
                        bottom: 0,
                        bgcolor: "action.selected",
                        borderRadius: 0.5,
                      }}
                    />
                  )}
                  {/* opening · credit · this cycle (3.2.5) */}
                  <Box sx={{ position: "absolute", insetInlineStart: 0, width: pct(r.baseline), top: 3, bottom: 3, bgcolor: r.compared ? "grey.600" : "grey.500", borderStartStartRadius: 2, borderEndStartRadius: 2 }} />
                  {r.credit > 0 && (
                    <Box sx={{ position: "absolute", insetInlineStart: pct(r.baseline), width: span(r.baseline, r.baseline + r.credit), top: 3, bottom: 3, bgcolor: "success.light" }} />
                  )}
                  {r.points > 0 && (
                    <Box
                      sx={{
                        position: "absolute",
                        insetInlineStart: pct(r.baseline + r.credit),
                        width: span(r.baseline + r.credit, r.expected),
                        top: 3,
                        bottom: 3,
                        bgcolor: cycleColor,
                        borderStartEndRadius: 2,
                        borderEndEndRadius: 2,
                      }}
                    />
                  )}
                  {r.compared && (
                    <Box sx={{ position: "absolute", insetInlineStart: pct(r.ref), top: -2, bottom: -2, width: 2, bgcolor: "text.primary" }} />
                  )}
                  {/* an opening far below the group: starts off the scale */}
                  {clipped && (
                    <Box component="span" sx={{ position: "absolute", insetInlineStart: -9, top: 0, fontSize: 11, lineHeight: "14px", color: "text.secondary" }}>
                      ▸
                    </Box>
                  )}
                </Box>
                <Typography variant="caption" component="div" sx={{ color: "text.disabled", fontSize: 11, mt: 0.25 }} noWrap>
                  {clipped ? "פתיחה מחוץ לסולם · " : ""}
                  {r.baseline.toFixed(1)}
                  {r.credit > 0 ? ` + זיכוי ${r.credit.toFixed(1)}` : ""} + מחזור {r.points.toFixed(1)}
                </Typography>
                </Box>
                <Box sx={{ textAlign: "end" }}>
                  <Typography sx={{ fontWeight: 700, fontSize: 14 }}>{r.expected.toFixed(1)}</Typography>
                  <Typography
                    variant="caption"
                    sx={{ color: !r.compared ? "text.disabled" : r.outlier ? (r.diff > 0 ? "warning.dark" : "info.dark") : "text.secondary" }}
                  >
                    {r.compared ? sign(r.diff) : r.excludedWhy ? r.excludedWhy : noWork(fair.elig(r.soldier_id)) ? "אין משימה" : "לא נבדק"}
                  </Typography>
                </Box>
              </Box>
            );
          })}
          {shown.length === 0 && (
            <Typography color="text.secondary" sx={{ py: 2 }}>
              {onlyOut ? "אין בעיות בקבוצה הזו." : "אין עובדים שמתאימים לחיפוש."}
            </Typography>
          )}
        </Stack>
        <Typography variant="caption" component="div" sx={{ color: "text.disabled", textAlign: "center", pt: 0.5 }}>
          סולם הקבוצה: מ-{scale.lo} עד {scale.hi}
        </Typography>
        </Paper>
      )}
    </Stack>
  );
}

/** Soldiers the cycle has nothing for – a catalog/board matter, not the balance. */
function IdleDialog({ fair, ctx, onClose, onOpen }: { fair: Fairness; ctx: Ctx; onClose: () => void; onOpen: (id: string) => void }) {
  const { api } = useAuth();
  const name = (id: string) => ctx.soldiers.get(id)?.full_name ?? "?";
  // why each one is away the whole cycle – his own exemptions, absences and dates (2.79.1)
  const [cause, setCause] = useState<Map<string, string> | null>(null);
  const away = fair.idle.find((g) => g.key === "why:unavailable")?.ids;
  useEffect(() => {
    if (!away?.length) return;
    const { start_date: a, end_date: b } = ctx.cycle;
    Promise.all([api!.exemptions(a, b), api!.absences(a, b), api!.exemptionTypes(), api!.absenceTypes()]).then(
      ([ex, ab, et, at]) => {
        const en = new Map(et.map((t) => [t.id, t.name]));
        const an = new Map(at.map((t) => [t.id, t.name]));
        const m = new Map<string, string>();
        for (const id of away) {
          const s = ctx.soldiers.get(id);
          if (!s) continue;
          m.set(
            id,
            awayCause(
              s,
              ctx.cycle,
              ex.filter((e) => e.soldier_id === id).map((e) => ({ ...e, type: en.get(e.exemption_type_id) ?? "פטור" })),
              ab.filter((x) => x.soldier_id === id && x.status === "active").map((x) => ({ ...absenceDays(x), type: an.get(x.absence_type_id) ?? "היעדרות" })),
            ),
          );
        }
        setCause(m);
      },
      () => setCause(new Map()),
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api, ctx.cycle.id, away?.join()]);
  return (
    <Dialog open onClose={onClose} maxWidth="sm" fullWidth>
      <DialogTitle>עובדים בלי אף משימה אפשרית במחזור</DialogTitle>
      <DialogContent dividers>
        <Stack spacing={1.5}>
          <Typography variant="body2" color="text.secondary">
            זה לא בגלל האיזון: הם לא כשירים לאף קטגוריה, או כשירים רק לקטגוריות שאין להן משבצות במחזור. מה שקובע זה רשימת הדרגות של כל סוג משימה
            בקטלוג וסוגי המשבצות בלוח המשימות.
          </Typography>
          {fair.idle.map((g) => (
            <Box key={g.key}>
              <Typography variant="body2" sx={{ fontWeight: 600 }}>
                {g.label} ({g.ids.length})
              </Typography>
              <Stack direction="row" sx={{ flexWrap: "wrap", gap: 0.5, mt: 0.5 }}>
                {g.ids
                  .map((id) => ({ id, n: name(id) }))
                  .sort((a, b) => a.n.localeCompare(b.n, "he"))
                  .map(({ id, n }) => (
                    <Chip
                      key={id}
                      size="small"
                      variant="outlined"
                      label={`${n} · ${fair.rank.get(id) ?? ""}${g.key === "why:unavailable" && cause?.get(id) ? ` · ${cause.get(id)}` : ""}`}
                      onClick={() => onOpen(id)}
                    />
                  ))}
              </Stack>
            </Box>
          ))}
        </Stack>
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose}>סגירה</Button>
      </DialogActions>
    </Dialog>
  );
}

/** The categories in a narrow table (2.96): what he can do first; why – behind an ⓘ, the ones he can't folded. */
/** What the score bar's parts are (3.2.5). */
function BarLegend() {
  const item = (bgcolor: string, label: string, w = 10) => (
    <Stack direction="row" spacing={0.5} sx={{ alignItems: "center" }}>
      <Box sx={{ width: w, height: w === 2 ? 12 : 10, borderRadius: "2px", bgcolor, flexShrink: 0 }} />
      <span>{label}</span>
    </Stack>
  );
  return (
    <Stack direction="row" sx={{ flexWrap: "wrap", columnGap: 1.5, rowGap: 0.25, fontSize: 12, color: "text.secondary", pb: 0.75, mb: 0.5, borderBottom: 1, borderColor: "divider" }}>
      {item("grey.600", "פתיחה")}
      {item("success.light", "זיכוי")}
      {item("primary.main", "המחזור")}
      {item("text.primary", "ממוצע הקבוצה", 2)}
      {item("action.selected", "טווח תקין", 14)}
    </Stack>
  );
}

function EligibilityRows({ elig }: { elig: EligRow[] }) {
  const [openWhy, setOpenWhy] = useState<Set<string>>(new Set());
  const [showNo, setShowNo] = useState(false);
  const yes = elig.filter((e) => e.open);
  const no = elig.filter((e) => !e.open);
  const why = (e: EligRow): string =>
    e.open
      ? [
          e.value < 1 ? `זמין רק לחלק מהמחזור (${Math.round(e.value * 100)}%).` : "",
          e.slots === 0 ? "אין משימות מהסוג הזה במחזור." : "",
          e.override ? "הכשירות נקבעה ידנית." : "",
          reasonText(e.reasons),
        ]
          .filter(Boolean)
          .join(" ")
      : reasonText(e.reasons) || "לא כשיר.";
  const cols = "minmax(0, 1fr) 52px 60px 32px";
  const row = (e: EligRow) => {
    const text = why(e);
    const isOpen = openWhy.has(e.category_id);
    return (
      <Box key={e.category_id} sx={{ borderBottom: 1, borderColor: "divider" }}>
        <Box sx={{ display: "grid", gridTemplateColumns: cols, alignItems: "center", minHeight: 40 }}>
          <Typography variant="body2" sx={{ color: e.open ? "text.primary" : "text.secondary", pe: 1 }}>
            {e.name}
          </Typography>
          <Typography variant="body2" sx={{ textAlign: "center", color: e.open ? "success.main" : "text.disabled", fontWeight: 700, whiteSpace: "nowrap" }}>
            {e.open ? (e.value < 1 ? `${Math.round(e.value * 100)}%` : "✓") : "✗"}
            {e.override && (
              <Box component="span" sx={{ fontSize: 10, fontWeight: 400, color: "text.secondary", border: 1, borderColor: "divider", borderRadius: 1, px: 0.5, ms: 0.5 }}>
                ידני
              </Box>
            )}
          </Typography>
          <Typography
            variant="body2"
            sx={{ textAlign: "center", color: !e.open ? "text.disabled" : e.slots === 0 ? "warning.main" : "text.primary", fontWeight: e.open && e.slots === 0 ? 700 : 400 }}
          >
            {e.slots}
          </Typography>
          {text && (e.slots === 0 || !e.open || e.value < 1 || e.override) ? (
            <IconButton
              size="small"
              aria-label={`למה – ${e.name}`}
              aria-expanded={isOpen}
              onClick={() =>
                setOpenWhy((s) => {
                  const n = new Set(s);
                  if (n.has(e.category_id)) n.delete(e.category_id);
                  else n.add(e.category_id);
                  return n;
                })
              }
              sx={{ color: isOpen ? "primary.main" : "text.secondary" }}
            >
              <InfoIcon fontSize="small" />
            </IconButton>
          ) : (
            <span />
          )}
        </Box>
        <Collapse in={isOpen} unmountOnExit>
          <Typography variant="caption" color="text.secondary" sx={{ display: "block", bgcolor: "action.hover", borderRadius: 1, px: 1, py: 0.75, mb: 1 }}>
            {text}
          </Typography>
        </Collapse>
      </Box>
    );
  };
  return (
    <Box>
      <Box sx={{ display: "grid", gridTemplateColumns: cols, pb: 0.5, borderBottom: 1, borderColor: "divider" }}>
        {["קטגוריה", "כשיר", "במחזור", ""].map((h, i) => (
          <Typography key={i} variant="caption" color="text.secondary" sx={{ textAlign: i ? "center" : "start" }}>
            {h}
          </Typography>
        ))}
      </Box>
      {yes.length ? yes.map(row) : (
        <Typography variant="body2" color="text.secondary" sx={{ py: 1 }}>
          לא כשיר לאף קטגוריה במחזור.
        </Typography>
      )}
      {no.length > 0 && (
        <>
          <Box
            component="button"
            type="button"
            onClick={() => setShowNo((v) => !v)}
            aria-expanded={showNo}
            sx={{ all: "unset", cursor: "pointer", display: "flex", alignItems: "center", gap: 0.5, py: 1, color: "text.secondary", "&:focus-visible": { outline: 2, outlineColor: "primary.main" } }}
          >
            <Typography variant="body2">לא כשיר ל-{no.length} {no.length === 1 ? "קטגוריה" : "קטגוריות"}</Typography>
            <ExpandMoreIcon fontSize="small" sx={{ transform: showNo ? "rotate(180deg)" : undefined, transition: "transform .15s" }} />
          </Box>
          <Collapse in={showNo} unmountOnExit>
            <Box sx={{ borderTop: "1px dashed", borderTopColor: "divider" }}>{no.map(row)}</Box>
          </Collapse>
        </>
      )}
    </Box>
  );
}

/** What he can be given in the cycle: each duty category – open or why not. */
function EligibilityCard({ elig, rankName }: { elig: EligRow[]; rankName: string }) {
  // rank and service are in the dialog's title, parent and exemptions in "what steers his schedule"
  const why = noWorkText(elig, rankName);
  return (
    <Paper variant="outlined" sx={{ p: 1.5 }}>
      <Typography variant="subtitle2" gutterBottom>
        כשירות במחזור
      </Typography>
      {why && (
        <Alert severity="warning" sx={{ mb: 1 }}>
          {why} לכן אין לו משימות – זה לא האיזון. משנים ברשימת הדרגות של סוג המשימה בקטלוג או בלוח המשימות.
        </Alert>
      )}
      {elig.length === 0 ? (
        <Typography variant="body2" color="text.secondary">
          הפוטנציאל לא חושב, אז אין פירוט כשירות.
        </Typography>
      ) : (
        <EligibilityRows elig={elig} />
      )}
    </Paper>
  );
}

const shortDay = new Intl.DateTimeFormat("he-IL", { timeZone: TZ, weekday: "narrow" });
const shortDate = new Intl.DateTimeFormat("he-IL", { timeZone: TZ, day: "numeric", month: "numeric" });
/** "ב׳ 4.1" */
const dmShort = (iso: string) => shortDate.format(new Date(iso)).replace("/", ".");
const dayDm = (iso: string) => `${shortDay.format(new Date(iso))} ${dmShort(iso)}`;
const WHY_LIST_MAX = 10;

/** One "why not" reason: the count, and on click the duties themselves – by date, or grouped by duty when many. */
function WhyReasonRow(props: {
  count: number;
  label: string;
  free: boolean;
  busy: boolean;
  items: WhyItem[];
  open: boolean;
  onToggle: () => void;
  slotOf: Map<string, SlotRow>;
  taskName: (taskTypeId: string) => string;
}) {
  const [all, setAll] = useState(false);
  const rows = props.items
    .map((it) => ({ it, k: props.slotOf.get(it.slot_id) }))
    .filter((x): x is { it: WhyItem; k: SlotRow } => !!x.k)
    .sort((a, b) => a.k.starts_at.localeCompare(b.k.starts_at));
  const busyText = (it: WhyItem, k: SlotRow) => {
    const c = it.conflict;
    if (!c) return "";
    const overlaps = c.starts_at < k.ends_at && k.starts_at < c.ends_at;
    return ` (${overlaps ? "חופף ל" : "מנוחה אחרי"}: ${c.task} ${dmShort(c.starts_at)})`;
  };
  const groups = new Map<string, SlotRow[]>();
  for (const { k } of rows) groups.set(k.task_type_id, [...(groups.get(k.task_type_id) ?? []), k]);
  const grouped = rows.length > WHY_LIST_MAX && !all;
  return (
    <>
      <TableRow hover onClick={props.onToggle} sx={{ cursor: "pointer", "& td": props.open ? { borderBottom: "none" } : undefined }}>
        <TableCell sx={{ width: 64, fontWeight: 600 }}>{props.count}</TableCell>
        <TableCell sx={{ color: props.free ? "success.main" : undefined }}>
          <Stack direction="row" sx={{ alignItems: "center", justifyContent: "space-between" }}>
            <span>{props.label}</span>
            <ExpandMoreIcon fontSize="small" sx={{ color: "text.secondary", transform: props.open ? "rotate(180deg)" : undefined }} />
          </Stack>
        </TableCell>
      </TableRow>
      {props.open && (
        <TableRow>
          <TableCell colSpan={2} sx={{ pt: 0 }}>
            <Box sx={{ bgcolor: "action.hover", borderRadius: 1, px: 1.5, py: 1 }}>
              {grouped
                ? [...groups].map(([tt, ks]) => (
                    <Typography key={tt} variant="body2">
                      {props.taskName(tt)} · {ks.length} משימות · {dmShort(ks[0].starts_at)}
                      {ks.length > 1 ? `–${dmShort(ks[ks.length - 1].starts_at)}` : ""}
                    </Typography>
                  ))
                : rows.map(({ it, k }) => (
                    <Typography key={it.slot_id} variant="body2">
                      {dayDm(k.starts_at)} · {k.special_name || props.taskName(k.task_type_id)}
                      {props.busy && (
                        <Typography component="span" variant="body2" color="text.secondary">
                          {busyText(it, k)}
                        </Typography>
                      )}
                    </Typography>
                  ))}
              {rows.length > WHY_LIST_MAX && (
                <Button size="small" sx={{ mt: 0.5, px: 0 }} onClick={() => setAll(!all)}>
                  {all ? "קיבוץ לפי משימה" : `הצג את כל ה-${rows.length}`}
                </Button>
              )}
            </Box>
          </TableCell>
        </TableRow>
      )}
    </>
  );
}

/** One soldier's load: how the score is built, and his duties in the draft. */
function SoldierLoadDialog(props: {
  ctx: Ctx;
  row: FairRow;
  rankName: string;
  tolerance: number;
  /** his eligibility per duty category (empty when no potential was computed) */
  elig: EligRow[];
  snap: SnapshotSoldier | undefined;
  onClose: () => void;
  onShowSlots: () => void;
}) {
  const { ctx, row: r } = props;
  const { api } = useAuth();
  const fullScreen = useMediaQuery(useTheme().breakpoints.down("sm"));
  const s = ctx.soldiers.get(r.soldier_id);
  const slotOf = new Map(ctx.slots.map((k) => [k.id, k]));
  // "why few duties": the candidate check of every slot, a few at a time, summed for him
  const [why, setWhy] = useState<{ reason: string; slots: number; items: WhyItem[] }[] | null>(null);
  const [openWhy, setOpenWhy] = useState<string | null>(null);
  const [whyProgress, setWhyProgress] = useState<number | null>(null);
  async function checkWhy() {
    const ids = ctx.slots.map((k) => k.id);
    const found: (Candidate | undefined)[] = [];
    setWhyProgress(0);
    for (let i = 0; i < ids.length; i += 8) {
      const batch = await Promise.all(ids.slice(i, i + 8).map((id) => api!.slotCandidates(id).catch(() => [] as Candidate[])));
      for (const cs of batch) found.push(cs.find((c) => c.soldier_id === r.soldier_id));
      setWhyProgress(Math.min(ids.length, i + 8) / ids.length);
    }
    setWhy(summarizeReasons(found, ids));
    setWhyProgress(null);
  }
  const WHY_LABEL: Record<string, string> = {
    ...REASON_LABEL,
    busy: "משובץ באותו זמן במשימה אחרת (כולל מנוחה)",
    assigned: "משובץ בה",
    free: "זכאי ופנוי – המנוע בחר אחרים לטובת האיזון",
  };
  // holiday days of the cycle, to say when a duty's weight already covers the holiday
  const holidayDays = useMemo(
    () => new Set(israeliHolidays(ctx.cycle.start_date, ctx.cycle.end_date).map((d) => d.day)),
    [ctx.cycle.start_date, ctx.cycle.end_date],
  );
  const mine = ctx.assignments
    .filter((a) => a.soldier_id === r.soldier_id && !["dropped", "swapped_out", "cancelled_approved"].includes(a.status))
    .map((a) => ({ a, k: slotOf.get(a.slot_id) }))
    .filter((x) => x.k)
    .sort((x, y) => x.k!.starts_at.localeCompare(y.k!.starts_at));
  return (
    <Dialog open onClose={props.onClose} fullScreen={fullScreen} maxWidth="sm" fullWidth>
      <DialogTitle>
        {s?.full_name}
        <Typography variant="body2" color="text.secondary">
          {s?.gaf_name} · {props.rankName}
          {props.snap ? ` · ${props.snap.service_type === "career" ? "קבע" : "חובה"}` : ""}
        </Typography>
      </DialogTitle>
      <DialogContent dividers>
        <Stack spacing={2}>
          <Box sx={{ display: "grid", gridTemplateColumns: "repeat(4, 1fr)", gap: 1, textAlign: "center" }}>
            {(
              [
                // the credits of earlier cycles are part of the baseline – shown with the credit, not as duties (2.86)
                ["קודם", r.baseline - r.earlierCredit],
                ["זיכוי", r.earlierCredit + r.credit],
                ["במחזור", r.points],
                ["צפוי", r.expected],
              ] as [string, number][]
            ).map(([label, n]) => (
              <Paper key={label} variant="outlined" sx={{ p: 1 }}>
                <Typography variant="caption" color="text.secondary">
                  {label}
                </Typography>
                <Typography sx={{ fontWeight: label === "צפוי" ? 700 : 500 }}>{n.toFixed(1)}</Typography>
              </Paper>
            ))}
          </Box>
          <SoldierFactors
            api={api!}
            cycle={{ id: ctx.cycle.id, start: ctx.cycle.start_date, end: ctx.cycle.end_date }}
            soldierId={r.soldier_id}
            creditDays={r.creditDays}
            credit={r.credit}
            taskName={(id) => ctx.tasks.get(id)?.name ?? "משימה"}
          />
          <EligibilityCard elig={props.elig} rankName={props.rankName} />
          {r.compared ? (
            <Alert severity={r.outlier ? "warning" : r.small ? "info" : "success"} icon={false}>
              ממוצע מי שזכאים לאותן משימות: {r.ref.toFixed(1)} · הפער המצטבר: {`\u2066${r.diff > 0 ? "+" : ""}${r.diff.toFixed(1)}\u2069`}
              {r.outlier
                ? ` – יותר ממשימה אחת (${r.oneDuty.toFixed(1)} נק׳): פער שצריך לבדוק`
                : r.small
                  ? ` – עד משימה אחת (${r.oneDuty.toFixed(1)} נק׳): יתאזן במחזור הבא`
                  : ` – בטווח ±${props.tolerance}%`}
            </Alert>
          ) : (
            <Alert severity="info" icon={false}>
              לא נבדק:{" "}
              {r.excludedWhy
                ? `${r.excludedWhy} – אין לו מחזור הבא שבו הפער יתאזן, ולכן הוא לא מושווה לקבוצה ולא נספר בממוצע שלה. בימים שהוא ביחידה הוא משובץ כרגיל`
                : noWork(props.elig)
                ? "אין לו אף משימה אפשרית במחזור (פירוט בכשירות למעלה)"
                : r.profile
                  ? "הוא היחיד בקבוצה עם הצירוף הזה של משימות"
                  : "לא זכאי לאף קטגוריית משימה"}
              .
            </Alert>
          )}
          <Box>
            {why === null ? (
              <Button size="small" variant="outlined" onClick={checkWhy} disabled={whyProgress !== null}>
                {whyProgress === null ? "למה מעט משימות? בדיקת כל המשימות" : `בודק… ${Math.round(whyProgress * 100)}%`}
              </Button>
            ) : (
              <>
                <Typography variant="subtitle2" gutterBottom>
                  מה מנע משימות ({ctx.slots.length} משימות במחזור)
                </Typography>
                <Table size="small">
                  <TableBody>
                    {why.map((w) => (
                      <WhyReasonRow
                        key={w.reason}
                        count={w.slots}
                        label={WHY_LABEL[w.reason] ?? w.reason}
                        free={w.reason === "free"}
                        busy={w.reason === "busy"}
                        items={w.items}
                        open={openWhy === w.reason}
                        onToggle={() => setOpenWhy(openWhy === w.reason ? null : w.reason)}
                        slotOf={slotOf}
                        taskName={(id) => ctx.tasks.get(id)?.name ?? "משימה"}
                      />
                    ))}
                  </TableBody>
                </Table>
                <Typography variant="caption" color="text.secondary">
                  משימה אחת יכולה להיספר בכמה סיבות. לחיצה על שורה פותחת את התאריכים.
                </Typography>
              </>
            )}
          </Box>
          {r.dutyTarget != null && r.dutyTarget > 0 && (
            <TargetCard r={r} rows={targetByType(mine as { a: DraftAssignment; k: SlotRow }[], r.dutyTargetParts, (id) => ctx.tasks.get(id)?.name ?? "משימה")} />
          )}
          <Box>
            <Typography variant="subtitle2" gutterBottom>
              המשימות שלו בטיוטה ({mine.length})
            </Typography>
            {mine.length > 0 && (
              <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>
                לפי סוג:{" "}
                {dutiesByType(mine as { a: DraftAssignment; k: SlotRow }[], ctx.slots, (id) => ctx.tasks.get(id)?.name ?? "משימה")
                  .map((t) => `${t.name} ${t.n} (מתוך ${t.slots} במחזור)`)
                  .join(" · ")}
              </Typography>
            )}
            {mine.length === 0 ? (
              <Typography variant="body2" color="text.secondary">
                אין.
              </Typography>
            ) : (
              <Table size="small">
                <TableBody>
                  {mine.map(({ a, k }) => (
                    <TableRow key={a.id}>
                      <TableCell sx={{ whiteSpace: "nowrap" }}>{dayFmt.format(new Date(k!.starts_at))}</TableCell>
                      <TableCell>
                        {slotName(k!, (id) => ctx.tasks.get(id)?.name)}
                        {a.role === "reserve" && <Chip size="small" variant="outlined" label={a.status === "reserve_activated" ? "עתודה שהופעלה" : "עתודה"} sx={{ mr: 0.5 }} />}
                        {a.source === "manual" && <Chip size="small" color="secondary" variant="outlined" label="ידני" sx={{ mr: 0.5 }} />}
                      </TableCell>
                      <TableCell sx={{ textAlign: "end", whiteSpace: "nowrap" }}>
                        {performs(a) ? `${a.normalized_points} נק׳` : ""}
                        {performs(a) && ctx.tasks.get(k!.task_type_id)?.includes_holidays && holidayDays.has(dayKey(k!.starts_at)) && (
                          <Typography variant="caption" color="text.secondary" sx={{ display: "block" }}>
                            חג – כלול במשקל
                          </Typography>
                        )}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </Box>
        </Stack>
      </DialogContent>
      <DialogActions>
        <Button onClick={props.onShowSlots}>הצגה ב"לפי משבצת"</Button>
        <Button onClick={props.onClose}>סגירה</Button>
      </DialogActions>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------

/**
 * The draft, on one screen: three health tiles (gaps, fairness, manual changes) with the publish
 * button, one search for both views, and the two views – the board (duties day by day) and the
 * soldiers (load and fairness). A soldier's details open from either view.
 */
function DraftBody(props: {
  ctx: Ctx;
  snapshot: SnapshotSoldier[];
  cells: PotentialCell[] | null;
  categories: Map<string, string>;
  tolerance: number;
  missing: number;
  missingR: number;
  published: boolean;
  onPublish: () => void;
  /** where the run card picks up "publish" from (null: nothing to publish) */
  exposePublish?: (f: (() => void) | null) => void;
  /** the draft was loaded now (not the cached one from before the last run) */
  fresh?: boolean;
  /** the potential matrix did not load (3.3.3): "לא נבדק · שוב", not "בודק…" for ever */
  cellsFailed?: boolean;
  onRetryCells?: () => void;
}) {
  const live = useLiveTick();
  const { ctx } = props;
  const navigate = useNavigate();
  const fair = useFairness(ctx, props.snapshot, props.cells, props.categories, props.tolerance);
  const checks = useDraftChecks({ cycleId: ctx.cycle.id, assignments: ctx.assignments, slots: ctx.slots, tasks: ctx.tasks, ls: fair.ls, ready: props.fresh !== false });
  const [confirmPublish, setConfirmPublish] = useState(false);
  // "publish" lives in the run card: hand it over, asking first when a red check is open
  const { exposePublish, onPublish, published } = props;
  const blocking = checks.blocking;
  useEffect(() => {
    if (!exposePublish) return;
    exposePublish(published ? null : () => (blocking ? setConfirmPublish(true) : onPublish()));
    return () => exposePublish(null);
  }, [exposePublish, onPublish, published, blocking]);
  const [view, setView] = useState<"board" | "soldiers">("board");
  // a status row that changes what is shown below scrolls there, and the group/list flashes (2.93)
  const viewRef = useRef<HTMLDivElement>(null);
  const [flash, setFlash] = useState(0);
  const jump = () => {
    setFlash((f) => f + 1);
    setTimeout(() => viewRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }), 60);
  };
  const [q, setQ] = useState("");
  const [filter, setFilter] = useState<BoardFilter>("");
  const [who, setWho] = useState<string | null>(null);
  const [onlyOut, setOnlyOut] = useState(false);
  const [soldier, setSoldier] = useState<string | null>(null);
  const [idleOpen, setIdleOpen] = useState(false);
  // published: soldiers with duties and no account – they get no notification, so a WhatsApp each
  const { api, me } = useAuth();
  const [noAccount, setNoAccount] = useState<{ total: number; left: number } | null>(null);
  const [noAccountOpen, setNoAccountOpen] = useState(false);
  const cycleIdForMsg = ctx.cycle.id;
  const canMessage = props.ctx.operate && isStaff(me);
  useEffect(() => {
    if (!canMessage || noAccountOpen) return;
    api!.noAccountDuties(cycleIdForMsg).then(
      (r) => setNoAccount({ total: r.length, left: r.filter((x) => !x.sent).length }),
      () => setNoAccount(null),
    );
  }, [api, canMessage, cycleIdForMsg, noAccountOpen, live]);
  const idleCount = fair.idle.reduce((n, g) => n + g.ids.length, 0);
  const manual = ctx.assignments.filter((a) => a.source === "manual").length;
  const gaps = props.missing + props.missingR;
  const row = soldier ? fair.rows.find((r) => r.soldier_id === soldier) : undefined;

  // the draft's status, summed up like its checks
  const status: { tone: "error" | "warning" | "success"; text: string } = gaps
    ? { tone: "error", text: "חסרים" }
    : fair.ready && fair.problems
      ? { tone: "warning", text: "1 לבדיקה" }
      : { tone: "success", text: "✓ מוכנה" };

  return (
    <Stack spacing={2} sx={{ minWidth: 0 }}>
      <Box sx={{ display: "grid", gridTemplateColumns: { xs: "minmax(0, 1fr)", md: "repeat(2, minmax(0, 1fr))" }, gap: 1.5, alignItems: "start" }}>
        <ChecksCard title="מצב הטיוטה" summary={status}>
          <CheckRow
            tone={gaps ? "error" : "success"}
            title="איוש"
            value={
              gaps
                ? [props.missing ? `חסרים ${props.missing} מבצעים` : "", props.missingR ? `${props.missingR} עתודות` : ""].filter(Boolean).join(" · ")
                : "✓ הכול מאויש"
            }
            onClick={
              gaps
                ? () => {
                    if (props.published) return navigate("/cycle/operate");
                    setView("board");
                    setWho(null);
                    setFilter("missing");
                    jump();
                  }
                : undefined
            }
            info="האם לכל משבצת יש מבצעים ועתודות כנדרש. אדום – חסרים; בלחיצה – המשבצות החסרות בלוח."
          />
          <CheckRow
            tone={fair.invFailed || (props.cellsFailed && !fair.hasCells) ? "error" : !fair.ready ? "default" : fair.problems ? "warning" : "success"}
            title="איזון"
            value={
              fair.invFailed
                ? "לא נבדק · שוב"
                : !fair.ready
                  ? fair.invProgress && fair.invProgress.total > 0
                    ? `בודק… ${fair.invProgress.done}/${fair.invProgress.total} משבצות`
                    : props.cellsFailed
                      ? "לא נבדק · שוב"
                      : "בודק…"
                  : (fair.problems ? `${fair.problems} ${fair.problems === 1 ? "בעיה" : "בעיות"}` : "✓ תקין") +
                    (fair.invProgress ? ` · מתעדכן ${fair.invProgress.done}/${fair.invProgress.total}` : "")
            }
            onClick={() => {
              if (props.cellsFailed && !fair.hasCells) return props.onRetryCells?.();
              if (fair.invFailed) return fair.retryInversions();
              setView("soldiers");
              setOnlyOut(fair.outliers > 0);
              jump();
            }}
            info="הניקוד הצפוי בסוף המחזור של כל עובד מול ממוצע מי שזכאים לאותן משימות. חורג – רחוק יותר מהטווח שבהגדרות (כללי שיבוץ)."
          />
          <CheckRow
            // all of them for a reason (not qualified, away all cycle, only duties with no slots) – shown, not a problem
            // needs only the potential matrix, not the out-of-turn check (3.2.4)
            tone={props.cellsFailed && !fair.hasCells ? "error" : !fair.hasCells || idleCount ? "default" : "success"}
            title="בלי משימה במחזור"
            value={!fair.hasCells ? (props.cellsFailed ? "לא נבדק · שוב" : "בודק…") : idleCount ? `${idleCount} · מוסבר` : "✓ אין"}
            onClick={props.cellsFailed && !fair.hasCells ? props.onRetryCells : fair.hasCells && idleCount ? () => setIdleOpen(true) : undefined}
            info="עובדים שלא קיבלו אף משימה במחזור, וכל אחד עם הסיבה (היעדרות, כשירות, ניקוד גבוה). מוסבר – לא בעיה."
          />
          <CheckRow
            tone={manual ? "secondary" : "default"}
            title="שינויים ידניים"
            value={manual ? String(manual) : "אין"}
            onClick={
              manual
                ? () => {
                    setView("board");
                    setWho(null);
                    setFilter("manual");
                    jump();
                  }
                : undefined
            }
            info="שיבוצים שנעשו או שונו ידנית בטיוטה, אחרי הרצת המנוע."
          />
          {noAccount && noAccount.total > 0 && (
            <CheckRow
              tone={noAccount.left ? "warning" : "success"}
              title="בלי חשבון – וואטסאפ"
              value={noAccount.left ? `${noAccount.left} לא נשלחו` : "✓ נשלח לכולם"}
              onClick={() => setNoAccountOpen(true)}
              info="עובדים משובצים שאין להם חשבון במערכת – לא יקבלו התראה. בלחיצה – שליחה בוואטסאפ."
            />
          )}
        </ChecksCard>

        <DraftChecksBoard
          checks={checks}
          slots={ctx.slots}
          tasks={ctx.tasks}
          name={(id) => ctx.soldiers.get(id)?.full_name ?? "?"}
          groupNames={fair.groupName}
          onOpenSoldier={setSoldier}
          cycleId={ctx.cycle.id}
          published={ctx.cycle.status === "published"}
        />
      </Box>


      <Stack ref={viewRef} direction={{ xs: "column", sm: "row" }} spacing={1.5} sx={{ alignItems: { sm: "center" }, scrollMarginTop: 88 }}>
        <Tabs value={view} onChange={(_, v) => setView(v)} sx={{ minHeight: 40, "& .MuiTab-root": { minHeight: 40 } }}>
          <Tab value="board" label="לוח" />
          <Tab value="soldiers" label="עובדים" />
        </Tabs>
        <TextField
          size="small"
          placeholder={view === "board" ? "חיפוש: עובד, משימה או תאריך (6.1)" : "חיפוש לפי שם"}
          value={q}
          onChange={(e) => setQ(e.target.value)}
          slotProps={{ input: { startAdornment: <InputAdornment position="start"><SearchIcon fontSize="small" /></InputAdornment> } }}
          sx={{ flex: 1 }}
        />
      </Stack>

      {view === "board" ? (
        <BoardView ctx={ctx} q={q} filter={filter} setFilter={setFilter} who={who} setWho={setWho} onOpenSoldier={setSoldier} />
      ) : (
        <LoadTab ctx={ctx} fair={fair} q={q} onlyOut={onlyOut} setOnlyOut={setOnlyOut} onOpen={setSoldier} flash={flash} />
      )}

      {noAccountOpen && <NoAccountDialog cycleId={cycleIdForMsg} onClose={() => setNoAccountOpen(false)} />}
      {confirmPublish && (
        <PublishChecksDialog
          checks={checks}
          onCancel={() => setConfirmPublish(false)}
          onPublish={() => {
            setConfirmPublish(false);
            props.onPublish();
          }}
        />
      )}
      {idleOpen && (
        <IdleDialog
          fair={fair}
          ctx={ctx}
          onClose={() => setIdleOpen(false)}
          onOpen={(id) => {
            setIdleOpen(false);
            setSoldier(id);
          }}
        />
      )}
      {soldier && row && (
        <SoldierLoadDialog
          ctx={ctx}
          row={row}
          rankName={fair.rank.get(soldier) ?? ""}
          tolerance={props.tolerance}
          elig={fair.elig(soldier)}
          snap={props.snapshot.find((x) => x.soldier_id === soldier)}
          onClose={() => setSoldier(null)}
          onShowSlots={() => {
            setWho(soldier);
            setFilter("");
            setQ("");
            setView("board");
            setSoldier(null);
          }}
        />
      )}
    </Stack>
  );
}

export function DraftPage({ exposePublish }: { exposePublish?: (f: (() => void) | null) => void } = {}) {
  const live = useLiveTick();
  const { api, me } = useAuth();
  const canEdit = useCanEdit();
  const [cycles, setCycles] = useState<Cycle[] | null>(null);
  const { cycleId, reload: reloadCycle } = useCycle();
  const [tasks, setTasks] = useState<Map<string, TaskType>>(new Map());
  const [soldiers, setSoldiers] = useState<Map<string, ExistingSoldier>>(new Map());
  // coming back to the page: what was shown last time at once, refreshed behind it
  const seen = cycleId ? draftCache.get(cycleId) : undefined;
  const [slots, setSlots] = useState<SlotRow[] | null>(seen?.slots ?? null);
  const [assignments, setAssignments] = useState<DraftAssignment[] | null>(seen?.assignments ?? null);
  const [snapshot, setSnapshot] = useState<SnapshotSoldier[]>(seen?.snapshot ?? []);
  const [cells, setCells] = useState<PotentialCell[] | null>(seen?.cells ?? null);
  const [cellsFailed, setCellsFailed] = useState(false);
  const [categories, setCategories] = useState<Map<string, string>>(new Map());
  const [tolerance, setTolerance] = useState(20);
  const [publishing, setPublishing] = useState(false);
  const askPublish = useCallback(() => setPublishing(true), []);
  // what is shown may be the cached draft from before the last run – the checks wait for this one (2.94)
  const [fresh, setFresh] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [celebrate, setCelebrate] = useState(false);
  const [messaging, setMessaging] = useState(false);

  useEffect(() => {
    api!.scoringSettings().then((x) => setTolerance(x.fairness_tolerance_pct), () => undefined);
    Promise.all([api!.cycles(), api!.taskTypes(), api!.soldiers(), api!.dutyCategories()])
      .then(([c, t, s, cats]) => {
        setCategories(new Map(cats.map((x) => [x.id, x.name])));
        setCycles(c);
        setTasks(new Map(t.map((x) => [x.id, x])));
        setSoldiers(new Map(s.map((x) => [x.id, x])));
      })
      .catch((e) => setMsg({ ok: false, text: (e as Error).message }));
  }, [api, live]);

  const loadCells = useCallback(async () => {
    if (!cycleId) return;
    setCellsFailed(false);
    try {
      const cl = await api!.potentialMatrix(cycleId).catch(() => api!.potentialMatrix(cycleId));
      setCells(cl);
      draftCache.set(cycleId, { ...(draftCache.get(cycleId) ?? { slots: [], assignments: [], snapshot: [] }), cells: cl });
    } catch {
      setCellsFailed(true);
    }
  }, [api, cycleId]);
  const load = useCallback(async () => {
    if (!cycleId) return;
    try {
      // the draft first – the board shows at once; the potential matrix (the slow one) in parallel.
      // The balance tiles wait for it ("בודק…"), so they never count from half of the data.
      // tried twice; a failure is shown ("לא נבדק · שוב"), never "בודק…" for ever (3.3.3)
      const matrix = loadCells();
      const [sl, as, sn] = await Promise.all([api!.cycleSlots(cycleId), api!.draftAssignments(cycleId), api!.snapshotSoldiers(cycleId)]);
      setSlots(sl);
      setAssignments(as);
      setSnapshot(sn);
      setFresh(true);
      draftCache.set(cycleId, { slots: sl, assignments: as, snapshot: sn, cells: draftCache.get(cycleId)?.cells ?? null });
      await matrix;
    } catch (e) {
      setMsg({ ok: false, text: (e as Error).message });
    }
  }, [api, cycleId, loadCells]);
  // another cycle: start from what was shown for it (or empty); a live change: load over what is shown
  const firstCycle = useRef(cycleId);
  useEffect(() => {
    if (firstCycle.current === cycleId) return;
    firstCycle.current = cycleId;
    const c = cycleId ? draftCache.get(cycleId) : undefined;
    setSlots(c?.slots ?? null);
    setAssignments(c?.assignments ?? null);
    setSnapshot(c?.snapshot ?? []);
    setCells(c?.cells ?? null);
  }, [cycleId]);
  useEffect(() => void load(), [load, live]);

  if (!cycles) return msg ? <Alert severity="error">{msg.text}</Alert> : <Loading />;
  const cycle = cycles.find((c) => c.id === cycleId);
  const locked = !!cycle && (cycle.status === "published" || cycle.status === "closed");
  const views = slots && assignments ? bySlot(slots, assignments) : null;
  const missing = views ? [...views.values()].reduce((n, v) => n + v.missingPerformers, 0) : 0;
  const missingR = views ? [...views.values()].reduce((n, v) => n + v.missingReserves, 0) : 0;

  async function publish() {
    try {
      await api!.publishCycle(cycleId);
      setPublishing(false);
      setCelebrate(true);
      setCycles(await api!.cycles());
      void reloadCycle();
      void load();
    } catch (e) {
      setMsg({ ok: false, text: (e as Error).message });
      setPublishing(false);
    }
  }

  return (
    <Stack spacing={2}>
      <PublishedDialog
        open={celebrate}
        onClose={() => setCelebrate(false)}
        onMessage={
          isStaff(me)
            ? () => {
                setCelebrate(false);
                setMessaging(true);
              }
            : undefined
        }
      />
      {messaging && cycle && <NoAccountDialog cycleId={cycle.id} onClose={() => setMessaging(false)} />}
      {msg && (
        <Alert severity={msg.ok ? "success" : "error"} onClose={() => setMsg(null)}>
          {msg.text}
        </Alert>
      )}
      {!cycle ? (
        <Alert severity="info">אין מחזור.</Alert>
      ) : !slots || !assignments ? (
        <Loading />
      ) : assignments.length === 0 ? null : (
        <>
          <DraftBody
            ctx={{ cycle, slots, tasks, soldiers, assignments, reload: load, locked: locked || !canEdit, operate: locked && canEdit && cycle.status === "published" }}
            snapshot={snapshot}
            cells={cells}
            cellsFailed={cellsFailed}
            onRetryCells={() => void loadCells()}
            categories={categories}
            tolerance={tolerance}
            missing={missing}
            missingR={missingR}
            published={locked}
            onPublish={askPublish}
            exposePublish={exposePublish}
            fresh={fresh}
          />
        </>
      )}
      <Dialog open={publishing} onClose={() => setPublishing(false)} maxWidth="xs" fullWidth>
        <DialogTitle>פרסום הלוח</DialogTitle>
        <DialogContent dividers>
          <Stack spacing={1.5}>
            <Typography variant="body2">
              הטיוטה של {cycle?.name} תפורסם ותופיע ב"לוח השיבוצים". אחרי הפרסום הלוח נעול לעריכה בעורך; כל שינוי עובר דרך החלפה או הפלה ומתועד.
            </Typography>
            {missing + missingR > 0 && (
              <Alert severity="warning">
                חסרים {[missing ? `${missing} מבצעים` : "", missingR ? `${missingR} עתודות` : ""].filter(Boolean).join(" ו-")}. אפשר לפרסם בכל
                זאת – משבצת בלי מבצע מסומנת באדום בלוח עד שתאויש.
              </Alert>
            )}
          </Stack>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setPublishing(false)}>ביטול</Button>
          <Button variant="contained" onClick={publish}>
            פרסום
          </Button>
        </DialogActions>
      </Dialog>
    </Stack>
  );
}

/** Once, right after publishing: Turanchik cheers, and what happens next. */
export function PublishedDialog({ open, onClose, onMessage }: { open: boolean; onClose: () => void; onMessage?: () => void }) {
  return (
    <Dialog open={open} onClose={onClose} maxWidth="xs" fullWidth>
      <DialogContent sx={{ textAlign: "center", pt: 3 }}>
        <Mascot pose="cheer" height={150} sx={{ mx: "auto", mb: 1.5 }} />
        <Typography variant="h3" sx={{ mb: 0.5 }}>
          הלוח פורסם!
        </Typography>
        <Typography variant="body2" color="text.secondary">
          הוא מופיע עכשיו ב&quot;לוח השיבוצים&quot; לכל מי שיש לו גישה, והעובדים עם חשבון אישי קיבלו התראה. משלב זה שינויים נעשים בתפעול.
        </Typography>
      </DialogContent>
      <DialogActions sx={{ justifyContent: "center", pb: 2, flexWrap: "wrap", gap: 1 }}>
        {onMessage && (
          <Button variant="outlined" color="success" onClick={onMessage}>
            וואטסאפ למי שאין לו חשבון
          </Button>
        )}
        <Button variant="contained" onClick={onClose}>
          מעולה
        </Button>
      </DialogActions>
    </Dialog>
  );
}

/** The fairness groups as a quiet list – one card, a column per population, one row per group. */
export function GroupList({
  groups,
  selected,
  onSelect,
}: {
  groups: { key: string; name: string; soldiers: number; problems: number }[];
  selected: string;
  onSelect: (key: string) => void;
}) {
  const pops = [...new Set(groups.map((g) => g.key.split(":")[0]))].sort((a, b) =>
    a === "mandatory" ? -1 : b === "mandatory" ? 1 : a.localeCompare(b),
  );
  return (
    <Paper variant="outlined" sx={{ p: 1.5 }}>
      <Box sx={{ display: "grid", gap: { xs: 1.5, sm: 3 }, gridTemplateColumns: { xs: "1fr", sm: `repeat(${Math.min(pops.length, 2)}, 1fr)` } }}>
        {pops.map((pop) => {
          const list = groups.filter((g) => g.key.split(":")[0] === pop);
          const bad = list.reduce((t, g) => t + g.problems, 0);
          return (
            <Box key={pop} sx={{ minWidth: 0 }}>
              <Stack direction="row" sx={{ alignItems: "baseline", px: 1, mb: 0.5 }}>
                <Typography sx={{ fontWeight: 700, fontSize: 14, flex: 1 }}>{POOL_LABEL[pop] ?? pop}</Typography>
                <Typography variant="caption" color="text.secondary">
                  {list.length} {list.length === 1 ? "קבוצה" : "קבוצות"} · {bad ? `${bad} ${bad === 1 ? "בעיה" : "בעיות"}` : "מאוזן"}
                </Typography>
              </Stack>
              <Stack spacing={0.25}>
                {list.map((g) => {
                  const on = g.key === selected;
                  // the categories only – the population is the column's title ("כולם" when the group has no categories)
                  const cats = shortGroupName(g.name).split(" · ").slice(1).join(" · ") || "כולם";
                  return (
                    <Tooltip key={g.key} title={g.name} placement="top" enterDelay={600}>
                      <Box
                        component="button"
                        type="button"
                        onClick={() => onSelect(g.key)}
                        aria-pressed={on}
                        sx={{
                          all: "unset",
                          boxSizing: "border-box",
                          cursor: "pointer",
                          display: "flex",
                          alignItems: "center",
                          gap: 1,
                          px: 1,
                          py: 0.75,
                          borderRadius: 1.5,
                          bgcolor: on ? "action.selected" : "transparent",
                          boxShadow: on ? (t) => `inset 3px 0 0 ${t.palette.primary.main}` : "none",
                          "&:hover": { bgcolor: on ? "action.selected" : "action.hover" },
                          "&:focus-visible": { outline: 2, outlineColor: "primary.main" },
                        }}
                      >
                        <Box
                          sx={{ width: 8, height: 8, borderRadius: "50%", flexShrink: 0, bgcolor: g.problems ? "warning.main" : "success.main" }}
                        />
                        <Typography noWrap sx={{ flex: 1, minWidth: 0, fontSize: 14, fontWeight: on ? 700 : 500 }}>
                          {cats}
                        </Typography>
                        <Stack direction="row" spacing={0.25} sx={{ alignItems: "center", flexShrink: 0, color: "text.secondary" }} title={`${g.soldiers} עובדים`}>
                          <Typography variant="caption">{g.soldiers}</Typography>
                          <PeopleIcon sx={{ fontSize: 14 }} />
                        </Stack>
                        <Typography
                          variant="caption"
                          sx={{ flexShrink: 0, width: 56, textAlign: "left", fontWeight: g.problems ? 600 : 400, color: g.problems ? "warning.main" : "text.secondary" }}
                        >
                          {g.problems ? `${g.problems} ${g.problems === 1 ? "בעיה" : "בעיות"}` : "מאוזן"}
                        </Typography>
                      </Box>
                    </Tooltip>
                  );
                })}
              </Stack>
            </Box>
          );
        })}
      </Box>
    </Paper>
  );
}

/**
 * היעד במחזור (3.8.0): how many duties the engine aimed at for him, and by duty – his fair share of
 * each duty he can do – beside what he got.
 */
function TargetCard({ r, rows }: { r: SoldierLoad; rows: { name: string; target: number; n: number }[] }) {
  const off = countOff(r);
  return (
    <Paper variant="outlined" sx={{ p: 1.5 }}>
      <Stack direction="row" sx={{ justifyContent: "space-between", alignItems: "baseline", gap: 1 }}>
        <Typography variant="subtitle2">היעד במחזור</Typography>
        <Typography variant="body2" sx={{ color: off != null && Math.abs(off) > 1 ? "warning.main" : "text.secondary" }}>
          {r.duties} משימות · יעד {r.dutyTarget!.toFixed(1)}
        </Typography>
      </Stack>
      {r.dutyTargetParts && rows.length > 0 && (
        <Table size="small" sx={{ mt: 0.5, "& td, & th": { px: 0.5 } }}>
          <TableHead>
            <TableRow>
              <TableCell>משימה</TableCell>
              <TableCell align="center">יעד</TableCell>
              <TableCell align="center">בפועל</TableCell>
            </TableRow>
          </TableHead>
          <TableBody>
            {rows.map((t) => (
              <TableRow key={t.name}>
                <TableCell>{t.name}</TableCell>
                <TableCell align="center">{t.target ? t.target.toFixed(1) : "–"}</TableCell>
                <TableCell align="center">{t.n}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
      <Typography variant="caption" color="text.secondary" component="div" sx={{ mt: 0.5 }}>
        היעד = חלקו ההוגן בכל משימה שהוא כשיר לה, לפי כמה עובדים כשירים לה – משימה שמעטים כשירים לה מתחלקת ביניהם, והשאר
        עוברות קודם לאחרים. עד ±1 מהיעד זה בטווח.
      </Typography>
    </Paper>
  );
}
