/**
 * Draft checks board (2.90): tiles that show at a glance whether the draft is good – back-to-back
 * duties, duty counts against the target, bunched duties, weekends, and assignments the rules no
 * longer allow. Each tile opens the list behind it; a name opens the employee's window.
 */
import { inParts } from "../lib/parts";
import InfoOutlinedIcon from "@mui/icons-material/InfoOutlined";
import {
  Box,
  Button,
  Chip,
  Collapse,
  IconButton,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Paper,
  Stack,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableRow,
  Typography,
  useMediaQuery,
  useTheme,
} from "@mui/material";
import ChevronIcon from "@mui/icons-material/ChevronLeft";
import ExpandMoreIcon from "@mui/icons-material/ExpandMore";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { alpha } from "@mui/material/styles";
import { useAuth } from "../lib/auth";
import { slotName, type SlotRow } from "../lib/baseSchedule";
import type { AnnualRepeat } from "../lib/api";
import type { TaskType } from "../lib/catalog";
import { TZ } from "../lib/dates";
import { ROLE_LABEL, type DraftAssignment, type Role, type SoldierLoad } from "../lib/draft";
import {
  closePairs,
  countStats,
  loadChecks,
  dutiesBySoldier,
  weekendChecks,
  type Duty,
  type DutyPair,
  type AnomalyFloor,
  type HolidayRepeat,
  type InvalidAssignment,
} from "../lib/draftChecks";
import { useLiveTick } from "../lib/live";
import { shortGroupName } from "../lib/fairness";
import { reasonText } from "../lib/potential";
import { poolName } from "../lib/schedule";

export type Tone = "error" | "warning" | "success" | "secondary" | "default";
type Open = "gap" | "count" | "weekend" | "invalid" | "eve" | "annual" | "load" | null;

const dm = new Intl.DateTimeFormat("he-IL", { timeZone: TZ, day: "numeric", month: "numeric" });
const day = (iso: string) => dm.format(new Date(iso)).replace("/", ".");

/** slots per request of the "no longer valid" check (3.4.1: one candidates list per slot) */
const INVALID_PART = 50;

export function useDraftChecks(p: {
  cycleId: string;
  assignments: DraftAssignment[];
  slots: SlotRow[];
  tasks: Map<string, TaskType>;
  ls: SoldierLoad[];
  /** false while the draft shown is a cached one – the checks say "בודק…" rather than judge it */
  ready?: boolean;
}) {
  const live = useLiveTick();
  const ready = p.ready !== false;
  const { api } = useAuth();
  const by = useMemo(() => dutiesBySoldier(p.assignments, p.slots), [p.assignments, p.slots]);
  const restOf = useMemo(() => (t: string) => p.tasks.get(t)?.min_rest_hours ?? 0, [p.tasks]);
  // the unit's minimum gap between two duties (2.92)
  const [minGapDays, setMinGapDays] = useState(7);
  // the load cap (3.2): the group's mean + over, at least min
  const [cap, setCap] = useState({ over: 3, min: 2 });
  useEffect(() => {
    api!.scoringSettings().then(
      (s) => {
        setMinGapDays(s.min_gap_days);
        setCap({ over: s.load_cap_over, min: s.load_cap_min });
      },
      () => undefined,
    );
  }, [api]);
  const close = useMemo(() => closePairs(by, restOf, minGapDays), [by, restOf, minGapDays]);
  const counts = useMemo(() => countStats(p.ls), [p.ls]);
  const load = useMemo(() => loadChecks(p.ls, cap.over, cap.min), [p.ls, cap]);
  const loadAbove = load.reduce((n, l) => n + l.above.length, 0);
  const weekends = useMemo(() => weekendChecks(p.ls, by), [p.ls, by]);
  const [invalid, setInvalid] = useState<InvalidAssignment[] | null>(null);
  const [eves, setEves] = useState<HolidayRepeat[] | null>(null);
  // an annual task within the year of the last one (3.1)
  const [annual, setAnnual] = useState<AnnualRepeat[] | null>(null);
  // the fewest anomalies possible, as the last run proved (2.99)
  const [floor, setFloor] = useState<AnomalyFloor | null>(null);
  // a server check that failed (a timeout…) is "לא נבדק", never "✓ אין" (3.2.2); retry asks again
  const [failed, setFailed] = useState<Set<"invalid" | "eve" | "annual">>(new Set());
  const [retry, setRetry] = useState(0);
  // "שיבוצים שכבר לא חוקיים" goes in parts (3.2.3): slots done / all, while it runs
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  useEffect(() => {
    let on = true;
    api!.anomalyFloor(p.cycleId).then(
      (f) => on && setFloor(f),
      () => on && setFloor(null),
    );
    return () => {
      on = false;
    };
  }, [api, p.cycleId, p.assignments]);
  useEffect(() => {
    if (!p.assignments.length) {
      setEves([]);
      setAnnual([]);
      return setInvalid([]);
    }
    let on = true;
    const mark = (k: "invalid" | "eve" | "annual", bad: boolean) =>
      on && setFailed((f) => (f.has(k) === bad ? f : bad ? new Set([...f, k]) : new Set([...f].filter((x) => x !== k))));
    const t = setTimeout(() => {
      // in parts of a few dozen slots, two at a time, each part tried twice: as long as it takes,
      // and no single request runs into the server's time limit
      const slotIds = [...new Set(p.assignments.map((a) => a.slot_id))];
      inParts(slotIds, INVALID_PART, (part) => api!.draftInvalid(p.cycleId, part), {
        onProgress: (_p, _t, done, total) => on && setProgress({ done, total }),
        cancelled: () => !on,
      }).then(
        (found) => on && (setInvalid(found), mark("invalid", false), setProgress(null)),
        () => on && (setInvalid([]), mark("invalid", true), setProgress(null)),
      );
      api!.draftHolidayRepeats(p.cycleId).then(
        (r) => on && (setEves(r), mark("eve", false)),
        () => on && (setEves([]), mark("eve", true)),
      );
      api!.draftAnnualRepeats(p.cycleId).then(
        (r) => on && (setAnnual(r), mark("annual", false)),
        () => on && (setAnnual([]), mark("annual", true)),
      );
    }, 500);
    return () => {
      on = false;
      clearTimeout(t);
    };
  }, [api, p.cycleId, p.assignments, live, retry]);
  const countOff = counts.reduce((n, c) => n + c.off.length, 0);
  const heavy = weekends.stats.reduce((n, s) => n + s.heavy.length, 0);
  /** what must be fixed before publishing (red) */
  // a holiday eve once a year is a hard rule (2.98): red like the gap
  // an annual task twice a year (3.1): red too – also when no one else fitted, so it is seen
  const blocking = ready ? close.length + (invalid?.length ?? 0) + (eves?.length ?? 0) + (annual?.length ?? 0) + loadAbove + failed.size : 0;
  const eveSoldiers = new Set((eves ?? []).map((e) => e.soldier_id)).size;
  // anomalies no schedule can avoid: no more than the proven floor – grey, not amber (2.99)
  const proven = floor?.proven ? floor : null;
  const countJustified = !!proven && countOff > 0 && countOff <= proven.count_off;
  const wkJustified =
    !!proven &&
    heavy + weekends.consecutive.length > 0 &&
    heavy <= proven.heavy_weekends &&
    weekends.consecutive.length <= proven.consecutive_weekends;
  const retryChecks = () => {
    setFailed(new Set());
    setInvalid(null);
    setEves(null);
    setAnnual(null);
    setRetry((n) => n + 1);
  };
  return {
    close, minGapDays, counts, countOff, weekends, heavy, invalid, eves, eveSoldiers, annual, load, loadAbove, cap, blocking, ready,
    floor: proven, countJustified, wkJustified, failed, retry: retryChecks, progress,
  };
}
export type DraftChecks = ReturnType<typeof useDraftChecks>;

/** One check: a status dot, the name, the result; opens its list when there is one. */
export function CheckRow(p: { tone: Tone; title: string; value: string; onClick?: () => void; info?: string }) {
  const color = p.tone === "default" ? "text.disabled" : `${p.tone}.main`;
  const [open, setOpen] = useState(false);
  return (
    <Box>
      <Box
        role={p.onClick ? "button" : undefined}
        tabIndex={p.onClick ? 0 : undefined}
        onClick={p.onClick}
        onKeyDown={p.onClick ? (e) => (e.key === "Enter" || e.key === " ") && (e.preventDefault(), p.onClick!()) : undefined}
        sx={{
          display: "flex",
          width: "100%",
          alignItems: "center",
          gap: 1,
          px: 1,
          py: 0.5,
          minHeight: 40,
          borderRadius: 1.5,
          cursor: p.onClick ? "pointer" : "default",
          "&:hover": p.onClick ? { bgcolor: "action.hover" } : undefined,
          "&:focus-visible": { outline: 2, outlineColor: "primary.main" },
        }}
      >
        <Box sx={{ width: 8, height: 8, borderRadius: "50%", flexShrink: 0, bgcolor: color }} />
        <Typography noWrap sx={{ minWidth: 0, fontSize: 14, fontWeight: 500 }}>
          {p.title}
        </Typography>
        {/* a short explanation of the check (3.2) – its own tap, not the row's */}
        {p.info && (
          <IconButton
            size="small"
            aria-label={`הסבר – ${p.title}`}
            onClick={(e) => {
              e.stopPropagation();
              setOpen((o) => !o);
            }}
            onKeyDown={(e) => e.stopPropagation()}
            sx={{ p: 0.25, color: open ? "primary.main" : "text.disabled" }}
          >
            <InfoOutlinedIcon sx={{ fontSize: 16 }} />
          </IconButton>
        )}
        <Box sx={{ flex: 1 }} />
        <Typography noWrap variant="body2" sx={{ flexShrink: 0, fontWeight: p.tone === "success" || p.tone === "default" ? 400 : 600, color: p.tone === "success" || p.tone === "default" ? "text.secondary" : color }}>
          {p.value}
        </Typography>
        <ChevronIcon sx={{ fontSize: 18, flexShrink: 0, color: "text.disabled", visibility: p.onClick ? "visible" : "hidden" }} />
      </Box>
      {p.info && (
        <Collapse in={open}>
          <Typography variant="caption" color="text.secondary" component="div" sx={{ bgcolor: "action.hover", borderRadius: 1, px: 1.25, py: 0.75, mx: 1, mb: 0.75 }}>
            {p.info}
          </Typography>
        </Collapse>
      )}
    </Box>
  );
}

/** The engine proved no schedule does better (2.99): what is left is unavoidable. */
function ProvenNote(p: { what: string }) {
  return (
    <Typography variant="body2" sx={{ color: "success.main", my: 1 }}>
      ✓ מוצדק – המנוע הוכיח שאין שיבוץ עם {p.what} (בלי לפגוע באיזון ובאיוש)
    </Typography>
  );
}

/** A card of check rows with a title and a one-line summary – the draft's status and its checks look alike. */
export function ChecksCard(p: { title: string; summary?: { tone: Tone; text: string }; children: ReactNode }) {
  return (
    <Paper variant="outlined" sx={{ p: 1, minWidth: 0 }}>
      <Stack direction="row" sx={{ alignItems: "baseline", px: 1, pt: 0.5, pb: 0.25 }}>
        <Typography sx={{ fontWeight: 700, fontSize: 14, flex: 1 }}>{p.title}</Typography>
        {p.summary && (
          <Typography variant="caption" sx={{ color: p.summary.tone === "success" || p.summary.tone === "default" ? "text.secondary" : `${p.summary.tone}.main`, fontWeight: 600 }}>
            {p.summary.text}
          </Typography>
        )}
      </Stack>
      {p.children}
    </Paper>
  );
}

/** A fairness group: its short name, and the full list of duty categories on a tap. */
function GroupCell(p: { full: string; soldiers: number }) {
  const [open, setOpen] = useState(false);
  const short = shortGroupName(p.full);
  const more = short !== p.full;
  const cats = p.full.split(" · ").slice(1).join(" · ").split(" + ");
  return (
    <>
      <Box
        component={more ? "button" : "div"}
        type={more ? "button" : undefined}
        onClick={more ? () => setOpen(!open) : undefined}
        sx={{ all: "unset", cursor: more ? "pointer" : "default", display: "flex", alignItems: "center", gap: 0.25 }}
      >
        <Typography variant="body2" sx={{ fontWeight: 500 }}>
          {short}
        </Typography>
        {more && <ExpandMoreIcon sx={{ fontSize: 18, color: "text.secondary", transform: open ? "rotate(180deg)" : "none", transition: "transform .15s" }} />}
      </Box>
      <Typography variant="caption" color="text.secondary" sx={{ display: "block" }}>
        {p.soldiers} עובדים
      </Typography>
      {open && (
        <Box sx={{ display: "flex", flexWrap: "wrap", gap: 0.5, mt: 0.75 }}>
          {cats.map((c) => (
            <Chip key={c} size="small" variant="outlined" label={c} />
          ))}
        </Box>
      )}
    </>
  );
}

/** "משימות לעובד" on one scale (3.8.1): 0 on the right (the RTL theme flips "left"), the target range as a green band, a line from
 * the min to the max, the mean as a mark. */
function RangeBar(p: { min: number; mean: number; max: number; targets: [number, number] | null; scale: number }) {
  const at = (v: number) => `${Math.max(0, Math.min(100, (v / p.scale) * 100))}%`;
  const len = (a: number, b: number) => `${Math.max(0, ((b - a) / p.scale) * 100)}%`;
  return (
    <Box sx={{ position: "relative", height: 22, mt: 1 }} aria-hidden>
      <Box sx={{ position: "absolute", top: 9, left: 0, right: 0, height: 4, borderRadius: 2, bgcolor: "action.disabledBackground" }} />
      {p.targets && (
        <Box
          sx={{
            position: "absolute",
            top: 5,
            height: 12,
            borderRadius: 1,
            left: at(p.targets[0]),
            width: p.targets[1] > p.targets[0] ? len(p.targets[0], p.targets[1]) : "4px",
            bgcolor: (t) => alpha(t.palette.success.main, 0.25),
            border: 1,
            borderColor: (t) => alpha(t.palette.success.main, 0.6),
          }}
        />
      )}
      <Box sx={{ position: "absolute", top: 10, height: 2, left: at(p.min), width: len(p.min, p.max), bgcolor: "text.secondary" }} />
      <Box sx={{ position: "absolute", top: 3, width: 4, height: 16, borderRadius: 1, left: `calc(${at(p.mean)} - 2px)`, bgcolor: "text.primary" }} />
    </Box>
  );
}

function RangeLegend() {
  const item = (mark: ReactNode, text: string) => (
    <Stack direction="row" sx={{ alignItems: "center", gap: 0.75 }}>
      {mark}
      <Typography variant="caption" color="text.secondary">
        {text}
      </Typography>
    </Stack>
  );
  return (
    <Stack direction="row" sx={{ gap: 2, flexWrap: "wrap", mb: 1.5 }}>
      {item(<Box sx={{ width: 18, height: 10, borderRadius: 0.5, bgcolor: (t) => alpha(t.palette.success.main, 0.25), border: 1, borderColor: (t) => alpha(t.palette.success.main, 0.6) }} />, "טווח היעד")}
      {item(<Box sx={{ width: 18, height: 2, bgcolor: "text.secondary" }} />, "מהמינימום למקסימום")}
      {item(<Box sx={{ width: 4, height: 14, borderRadius: 0.5, bgcolor: "text.primary" }} />, "הממוצע")}
    </Stack>
  );
}

/** "משימות לעובד": a card a group, one scale for all (3.8.1) – legend, bar, the numbers in one line. */
export function CountsByGroup(p: {
  counts: { pool: string; soldiers: number; min: number; mean: number; max: number; targets: [number, number] | null }[];
  groupNames: Map<string, string>;
}) {
  return (
    <>
              <RangeLegend />
  {(() => {
                const scale = Math.max(1, Math.ceil(Math.max(...p.counts.map((s) => Math.max(s.max, s.targets?.[1] ?? 0)))));
                return (
                  <Stack spacing={1}>
                    {p.counts.map((s) => {
                      const empty = s.max === 0 && !s.targets;
                      const range = (a: number, b: number) => (a === b ? `${a}` : `\u2066${a}–${b}\u2069`);
                      return (
                        <Paper key={s.pool} variant="outlined" sx={{ px: 1.5, py: 1.25, borderRadius: 2.5 }}>
                          <Stack direction="row" sx={{ alignItems: "flex-start", gap: 1 }}>
                            <Box sx={{ flex: 1, minWidth: 0, opacity: empty ? 0.6 : 1 }}>
                              <GroupCell full={poolName(p.groupNames, s.pool)} soldiers={s.soldiers} />
                            </Box>
                            {empty && (
                              <Typography variant="caption" color="text.secondary">
                                אין משימות
                              </Typography>
                            )}
                          </Stack>
                          {!empty && (
                            <>
                              <RangeBar min={s.min} mean={s.mean} max={s.max} targets={s.targets} scale={scale} />
                              <Stack direction="row" sx={{ justifyContent: "space-between" }}>
                                <Typography variant="caption" color="text.disabled">0</Typography>
                                <Typography variant="caption" color="text.disabled">{scale}</Typography>
                              </Stack>
                              <Typography variant="body2" color="text.secondary">
                                ממוצע <b style={{ color: "inherit", fontWeight: 600 }}>{s.mean}</b> · {range(s.min, s.max)} משימות
                                {s.targets ? ` · יעד ${range(s.targets[0], s.targets[1])}` : ""}
                              </Typography>
                            </>
                          )}
                        </Paper>
                      );
                    })}
                  </Stack>
                );
              })()}
    </>
  );
}

export function DraftChecksBoard(p: {
  checks: DraftChecks;
  slots: SlotRow[];
  tasks: Map<string, TaskType>;
  name: (soldierId: string) => string;
  groupNames: Map<string, string>;
  onOpenSoldier: (soldierId: string) => void;
  /** 3.7.6: the cycle (for the rank the check sees), and whether it is on the board – then no "עדכון" */
  cycleId?: string;
  published?: boolean;
}) {
  const c = p.checks;
  const { api } = useAuth();
  const [open, setOpen] = useState<Open>(null);
  // a rank reason: the rank in the cycle's snapshot and the one on the card, side by side (3.7.6)
  const [ranks, setRanks] = useState<Map<string, { cycle: string | null; card: string | null }>>(new Map());
  useEffect(() => {
    if (open !== "invalid" || !p.cycleId || !c.invalid) return;
    const ids = [...new Set(c.invalid.filter((x) => x.reasons.includes("rank")).map((x) => x.soldier_id))];
    if (!ids.length) return;
    api!.snapshotRanks(p.cycleId, ids).then(
      (rows) => setRanks(new Map(rows.map((r) => [r.soldier_id, { cycle: r.cycle_rank, card: r.card_rank }]))),
      () => undefined,
    );
  }, [open, p.cycleId, c.invalid, api]);
  const fullScreen = useMediaQuery(useTheme().breakpoints.down("sm"));
  const task = (k: { task_type_id: string; special_name?: string | null }) => slotName(k, (id) => p.tasks.get(id)?.name);
  const slotById = useMemo(() => new Map(p.slots.map((k) => [k.id, k])), [p.slots]);

  const who = (id: string) => (
    <Box
      component="button"
      onClick={() => {
        setOpen(null);
        p.onOpenSoldier(id);
      }}
      sx={{ all: "unset", cursor: "pointer", fontWeight: 600, color: "primary.main", "&:hover": { textDecoration: "underline" } }}
    >
      {p.name(id)}
    </Box>
  );
  const dutyText = (d: Duty) => `${task(d.k)} ${day(d.k.starts_at)}–${day(d.k.ends_at)}${d.a.role === "reserve" ? " (עתודה)" : ""}`;
  const pairRow = (x: DutyPair, i: number, note: string) => (
    <Box key={i} sx={{ py: 1, borderBottom: 1, borderColor: "divider" }}>
      {who(x.soldier_id)}
      <Typography variant="body2">
        {dutyText(x.first)} ← {dutyText(x.second)}
      </Typography>
      <Typography variant="caption" color="text.secondary">
        {note}
      </Typography>
    </Box>
  );
  const hours = (h: number) => (h >= 48 ? `${Math.round((h / 24) * 10) / 10} ימים` : `${Math.round(h)} שעות`);

  const gapTitle = c.minGapDays ? `מרווח בין משימות (${c.minGapDays} ימים)` : "משימות צמודות";
  const wkCount = c.heavy + c.weekends.consecutive.length;
  const red = c.ready ? c.close.length + (c.invalid?.length ?? 0) + (c.eves?.length ?? 0) + (c.annual?.length ?? 0) + c.loadAbove + c.failed.size : 0;
  const NOT_CHECKED = "לא נבדק · שוב";
  const amber = [c.countOff && !c.countJustified, wkCount && !c.wkJustified].filter(Boolean).length;
  const summary: { tone: Tone; text: string } = !c.ready
    ? { tone: "default", text: "בודק…" }
    : red
      ? { tone: "error", text: `${red} לתיקון` }
      : amber
        ? { tone: "warning", text: `${amber} לבדיקה` }
        : { tone: "success", text: "✓ הכול תקין" };

  return (
    <>
      <ChecksCard title="בדיקות הטיוטה" summary={summary}>
        <Box sx={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr)" }}>
          <CheckRow
            tone={!c.ready ? "default" : c.close.length ? "error" : "success"}
            title={gapTitle}
            value={!c.ready ? "בודק…" : c.close.length ? `${c.close.length} ${c.close.length === 1 ? "זוג" : "זוגות"}` : "✓ נשמר"}
            onClick={c.ready && c.close.length ? () => setOpen("gap") : undefined}
            info={c.minGapDays ? `בין סוף משימה לתחילת הבאה של אותו עובד – לפחות ${c.minGapDays} ימים. עתודה נספרת כמשימה.` : "משימה שמסתיימת לא נצמדת למשימה הבאה של אותו עובד."}
          />
          <CheckRow
            tone={c.failed.has("invalid") ? "error" : c.invalid === null || !c.ready ? "default" : c.invalid.length ? "error" : "success"}
            title="שיבוצים שכבר לא חוקיים"
            value={c.failed.has("invalid") ? NOT_CHECKED : c.invalid === null || !c.ready ? (c.progress && c.progress.total > 0 ? `בודק… ${c.progress.done}/${c.progress.total} משבצות` : "בודק…") : c.invalid.length ? `${c.invalid.length} שיבוצים` : "✓ אין"}
            onClick={c.failed.has("invalid") ? c.retry : c.invalid?.length ? () => setOpen("invalid") : undefined}
            info="שיבוץ שהיה תקין כשנעשה, ומאז השתנה משהו – היעדרות, דרגה, מטווח, הגדרות המשימה – כך שהכללים כבר לא מתירים אותו."
          />
          <CheckRow
            tone={!c.cap.over ? "default" : c.loadAbove ? "error" : "success"}
            title="עומס משימות"
            value={!c.cap.over ? "בלי תקרה" : c.loadAbove ? `${c.loadAbove} מעל התקרה` : "✓ בתקרה"}
            onClick={c.load.length ? () => setOpen("load") : undefined}
            info={`אף עובד לא מקבל במחזור יותר מממוצע הקבוצה שלו + ${c.cap.over} משימות (ולפחות ${c.cap.min}). מי שהניקוד שלו נמוך משלים את הפער לאורך כמה מחזורים, לא בבת אחת. המנוע חורג רק כשאין מי שיאייש אחרת.`}
          />
          <CheckRow
            tone={!c.countOff ? "success" : c.countJustified ? "default" : "warning"}
            title="משימות לעובד"
            value={!c.countOff ? "✓ בטווח" : c.countJustified ? `${c.countOff} · מוצדק` : `${c.countOff} חורגים מהיעד`}
            onClick={c.counts.length ? () => setOpen("count") : undefined}
            info="כמה משימות כל עובד קיבל מול היעד שהמנוע קבע לו – חלקו ההוגן בכל משימה שהוא כשיר לה. כתום – יותר ממשימה אחת מהיעד."
          />
          <CheckRow
            tone={!wkCount ? "success" : c.wkJustified ? "default" : "warning"}
            title="סופי שבוע"
            value={!wkCount ? "✓ מאוזן" : c.wkJustified ? `${wkCount} · מוצדק` : [c.heavy ? `${c.heavy} מעל הממוצע` : "", c.weekends.consecutive.length ? `${c.weekends.consecutive.length} רצופים` : ""].filter(Boolean).join(" · ")}
            onClick={() => setOpen("weekend")}
            info="סופי השבוע של כל עובד מול ממוצע הקבוצה. כתום – חצי סוף שבוע וחצי ויותר מעל הממוצע (ולפחות 2), או סופי שבוע בשני שבועות רצופים."
          />
          <CheckRow
            tone={c.failed.has("eve") ? "error" : c.eves === null || !c.ready ? "default" : c.eveSoldiers ? "error" : "success"}
            title="ערב חג שוב"
            value={c.failed.has("eve") ? NOT_CHECKED : c.eves === null || !c.ready ? "בודק…" : c.eveSoldiers ? `${c.eveSoldiers} עובדים` : "✓ אין"}
            onClick={c.failed.has("eve") ? c.retry : c.ready && c.eves?.length ? () => setOpen("eve") : undefined}
            info="ערב חג – פעם בשנה לכל עובד. אדום – משובץ לערב חג ועשה כבר ערב חג בשנה שלפניו (עתודה נספרת כאילו הופעלה)."
          />
          <CheckRow
            tone={c.failed.has("annual") ? "error" : c.annual === null || !c.ready ? "default" : c.annual.length ? "error" : "success"}
            title="משימה שנתית"
            value={c.failed.has("annual") ? NOT_CHECKED : c.annual === null || !c.ready ? "בודק…" : c.annual.length ? `${c.annual.length} פעמיים בשנה` : "✓ אין"}
            onClick={c.failed.has("annual") ? c.retry : c.ready && c.annual?.length ? () => setOpen("annual") : undefined}
            info="משימות שנתיות (אמ״ת/הגנ״ש) – פעם בשנה לכל עובד, קודם מי שעשה לפני הכי הרבה זמן. אדום – משובץ ועשה כבר משימה שנתית בשנה שלפניה."
          />
        </Box>
      </ChecksCard>

      <Dialog open={open !== null} onClose={() => setOpen(null)} fullWidth maxWidth="sm" fullScreen={fullScreen}>
        {open === "gap" && (
          <>
            <DialogTitle>{gapTitle}</DialogTitle>
            <DialogContent dividers>
              <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>
                {c.minGapDays
                  ? `בין סוף משימה לתחילת הבאה של אותו עובד – לפחות ${c.minGapDays} ימים. `
                  : "משימה לא מתחילה כשהקודמת של אותו עובד נגמרת. "}
                עתודה נספרת כמשימה: אם תופעל, המרווח חייב להישמר.
              </Typography>
              {c.close.map((x, i) => pairRow(x, i, x.gapHours <= 0 ? (x.gapHours < 0 ? "חופפות" : "צמודות – בלי הפסקה") : `${hours(x.gapHours)} בין המשימות; נדרש ${hours(x.needHours)}`))}
            </DialogContent>
          </>
        )}
        {open === "invalid" && c.invalid && (
          <>
            <DialogTitle>שיבוצים שכבר לא חוקיים</DialogTitle>
            <DialogContent dividers>
              <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>
                {p.published
                  ? "שינוי אחרי הפרסום (פטור, היעדרות, הגדרות המשימה…) פגע בשיבוצים האלה, או שהם שובצו ידנית מחוץ לתנאי המשימה. מחליפים כל אחד בלוח או בתפעול – הסרה ושיבוץ אחר, או הפעלת העתודה."
                  : "שינוי אחרי הריצה (פטור, היעדרות, חסימה, ת\"ש…) פגע בשיבוצים האלה. \"עדכון\" של השיבוץ מחליף אותם בלי לגעת בשאר."}
              </Typography>
              {c.invalid.map((x) => {
                const k = slotById.get(x.slot_id);
                return (
                  <Box key={x.assignment_id} sx={{ py: 1, borderBottom: 1, borderColor: "divider" }}>
                    <Stack direction="row" spacing={1} sx={{ alignItems: "center" }}>
                      {who(x.soldier_id)}
                      {x.source === "manual" && <Chip size="small" variant="outlined" label="ידני" />}
                    </Stack>
                    <Typography variant="body2">
                      {k ? `${task(k)} ${day(k.starts_at)}` : ""} · {ROLE_LABEL[x.role as Role] ?? x.role}
                    </Typography>
                    <Typography variant="caption" color="error.main">
                      {reasonText(x.reasons)}
                    </Typography>
                    {x.reasons.includes("rank") && ranks.get(x.soldier_id) && (
                      <Typography variant="caption" color="text.secondary" sx={{ display: "block" }}>
                        דרגה במחזור: {ranks.get(x.soldier_id)!.cycle ?? "—"} · בכרטיס: {ranks.get(x.soldier_id)!.card ?? "—"}
                      </Typography>
                    )}
                  </Box>
                );
              })}
            </DialogContent>
          </>
        )}
        {open === "eve" && c.eves && (
          <>
            <DialogTitle>ערב חג שוב</DialogTitle>
            <DialogContent dividers>
              <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>
                ערב חג – פעם בשנה, כלל שהמנוע לא עובר עליו. מי שמופיע כאן עשה כבר ערב חג בשנה שלפניו (לפי ההיסטוריה, תאריך שהוזן ידנית, או מוקדם יותר בטיוטה) – בדרך כלל אחרי שינוי ידני. עתודה נספרת כאילו הופעלה.
              </Typography>
              {c.eves.map((e, i) => (
                <Box key={i} sx={{ py: 1, borderBottom: 1, borderColor: "divider" }}>
                  {who(e.soldier_id)}
                  <Typography variant="body2">
                    {e.day_name || "ערב חג"} {day(e.day)} · {e.task_name}
                    {e.role === "reserve" ? " (עתודה)" : ""}
                  </Typography>
                  <Typography variant="caption" color="text.secondary">
                    כבר עשה: {e.prev_name || "ערב חג"} {day(e.prev_day)} · {e.prev_task}
                  </Typography>
                </Box>
              ))}
            </DialogContent>
          </>
        )}
        {open === "load" && (
          <>
            <DialogTitle>עומס משימות</DialogTitle>
            <DialogContent dividers>
              <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>
                תקרה: ממוצע הקבוצה + {c.cap.over} משימות, ולפחות {c.cap.min}. עובד עם ניקוד נמוך משלים את הפער לאורך כמה מחזורים.
              </Typography>
              {/* the groups with someone above the cap first; a group with no duties at all says nothing */}
              {c.load.filter((l) => l.max > 0).map((l) => (
                <Box key={l.pool} sx={{ py: 1, borderBottom: 1, borderColor: "divider" }}>
                  <Typography variant="subtitle2">{poolName(p.groupNames, l.pool)}</Typography>
                  <Typography variant="caption" color="text.secondary" component="div">
                    מקס׳ {l.max} · ממוצע {l.mean} · תקרה {l.cap}
                  </Typography>
                  {l.above.map((a) => (
                    <Stack key={a.soldier_id} direction="row" sx={{ justifyContent: "space-between", alignItems: "center", gap: 1, pt: 0.75 }}>
                      <Box sx={{ minWidth: 0 }}>
                        {who(a.soldier_id)}
                        <Typography variant="caption" color="text.secondary" component="div">
                          ניקוד לפני המחזור {Math.round(a.score * 10) / 10}
                        </Typography>
                      </Box>
                      <Typography variant="body2" sx={{ color: "error.main", fontWeight: 600 }}>
                        {a.duties} / {l.cap}
                      </Typography>
                    </Stack>
                  ))}
                </Box>
              ))}
            </DialogContent>
          </>
        )}
        {open === "annual" && c.annual && (
          <>
            <DialogTitle>משימה שנתית</DialogTitle>
            <DialogContent dividers>
              <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>
                משימה שנתית – פעם בשנה לכל עובד. מי שמופיע כאן עשה כבר משימה שנתית בשנה שלפניה (לפי ההיסטוריה, תאריך שהוזן
                בכרטיס, או מוקדם יותר בטיוטה). המנוע עושה את זה רק כשאין מתאים אחר; אחרי שינוי ידני – כדאי להחליף.
              </Typography>
              {c.annual.map((e, i) => (
                <Box key={i} sx={{ py: 1, borderBottom: 1, borderColor: "divider" }}>
                  {who(e.soldier_id)}
                  <Typography variant="body2">
                    {e.task_name} {day(e.day)}
                  </Typography>
                  <Typography variant="caption" color="text.secondary" component="div">
                    כבר עשה: {e.prev_task} {day(e.prev_day)}
                  </Typography>
                  {e.no_other && (
                    <Typography variant="caption" color="text.secondary" component="div">
                      אין מתאים אחר – זו הדרך היחידה לאייש
                    </Typography>
                  )}
                </Box>
              ))}
            </DialogContent>
          </>
        )}
        {open === "count" && (
          <>
            <DialogTitle>משימות לעובד</DialogTitle>
            <DialogContent dividers>
              <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>
                לכל קבוצת איזון: המינימום, הממוצע והמקסימום, וטווח היעדים. היעד של כל עובד = חלקו ההוגן בכל משימה שהוא כשיר לה – מי שמעטים
                כשירים איתו למשימה נושא בחלקו בה, ולכן היעדים בקבוצה לא שווים. חורג = יותר ממשימה אחת מהיעד (היעד כבר מביא בחשבון היעדרויות).
              </Typography>
              <CountsByGroup counts={c.counts} groupNames={p.groupNames} />
              {c.countOff > 0 && (
                <>
                  <Typography variant="subtitle2" sx={{ mt: 2 }}>
                    חורגים מהיעד
                  </Typography>
                  {c.countJustified && <ProvenNote what="פחות חורגים" />}
                  {c.counts.flatMap((s) =>
                    s.off.map((o) => (
                      <Box key={o.soldier_id} sx={{ py: 0.75, borderBottom: 1, borderColor: "divider" }}>
                        <Stack direction="row" sx={{ justifyContent: "space-between", gap: 1 }}>
                          {who(o.soldier_id)}
                          <Typography variant="body2" sx={{ color: c.countJustified ? "text.secondary" : o.off > 0 ? "warning.main" : "info.main" }}>
                            {o.duties} משימות · יעד {Math.round(o.target * 10) / 10}
                          </Typography>
                        </Stack>
                        {c.countJustified && c.floor?.reasons[o.soldier_id] && (
                          <Typography variant="caption" color="text.secondary">
                            {c.floor.reasons[o.soldier_id]}
                          </Typography>
                        )}
                      </Box>
                    )),
                  )}
                </>
              )}
            </DialogContent>
          </>
        )}
        {open === "weekend" && (
          <>
            <DialogTitle>סופי שבוע</DialogTitle>
            <DialogContent dividers>
              <Table size="small">
                <TableHead>
                  <TableRow>
                    <TableCell>קבוצה</TableCell>
                    <TableCell align="center">ממוצע</TableCell>
                    <TableCell align="center">מקס׳</TableCell>
                  </TableRow>
                </TableHead>
                <TableBody>
                  {c.weekends.stats.map((s) => (
                    <TableRow key={s.pool}>
                      <TableCell>
                        <GroupCell full={poolName(p.groupNames, s.pool)} soldiers={s.soldiers} />
                      </TableCell>
                      <TableCell align="center">{s.mean}</TableCell>
                      <TableCell align="center">{s.max}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
              {c.wkJustified && <ProvenNote what="פחות חריגות בסופי שבוע" />}
              {c.heavy > 0 && (
                <>
                  <Typography variant="subtitle2" sx={{ mt: 2 }}>
                    מעל ממוצע הקבוצה בסופ"ש וחצי ויותר
                  </Typography>
                  {c.weekends.stats.flatMap((s) =>
                    s.heavy.map((h) => (
                      <Stack key={h.soldier_id} direction="row" sx={{ py: 0.75, borderBottom: 1, borderColor: "divider", justifyContent: "space-between" }}>
                        {who(h.soldier_id)}
                        <Typography variant="body2">
                          {h.weekends} · ממוצע {s.mean}
                        </Typography>
                      </Stack>
                    )),
                  )}
                </>
              )}
              {c.weekends.consecutive.length > 0 && (
                <>
                  <Typography variant="subtitle2" sx={{ mt: 2 }}>
                    סופי שבוע רצופים
                  </Typography>
                  {c.weekends.consecutive.map((x, i) => (
                    <Box key={i} sx={{ py: 1, borderBottom: 1, borderColor: "divider" }}>
                      {who(x.soldier_id)}
                      <Typography variant="body2">
                        {dutyText(x.first)} · {dutyText(x.second)}
                      </Typography>
                    </Box>
                  ))}
                </>
              )}
            </DialogContent>
          </>
        )}
        <DialogActions>
          <Button onClick={() => setOpen(null)}>סגירה</Button>
        </DialogActions>
      </Dialog>
    </>
  );
}

/** Asked before publishing when a red check is open. */
export function PublishChecksDialog(p: { checks: DraftChecks; onCancel: () => void; onPublish: () => void }) {
  const c = p.checks;
  return (
    <Dialog open onClose={p.onCancel} maxWidth="xs" fullWidth>
      <DialogTitle>יש בטיוטה שיבוצים בעייתיים</DialogTitle>
      <DialogContent dividers>
        <Stack spacing={1}>
          {c.close.length > 0 && <Typography>• {c.close.length} זוגות של משימות קרובות מדי</Typography>}
          {(c.invalid?.length ?? 0) > 0 && <Typography>• {c.invalid!.length} שיבוצים שכבר לא חוקיים</Typography>}
          {(c.eves?.length ?? 0) > 0 && <Typography>• {c.eves!.length} שיבוצים בערב חג שני בשנה</Typography>}
          {(c.annual?.length ?? 0) > 0 && <Typography>• {c.annual!.length} משימות שנתיות שניות בשנה</Typography>}
          {c.loadAbove > 0 && <Typography>• {c.loadAbove} עובדים מעל תקרת העומס</Typography>}
          {c.failed.size > 0 && <Typography>• {c.failed.size === 1 ? "בדיקה אחת לא הושלמה" : `${c.failed.size} בדיקות לא הושלמו`} – לא ידוע אם יש בעיה</Typography>}
          <Typography variant="body2" color="text.secondary">
            אחרי הפרסום כל תיקון הוא שינוי ידני שהעובדים מקבלים עליו הודעה. לפרסם בכל זאת?
          </Typography>
        </Stack>
      </DialogContent>
      <DialogActions>
        <Button onClick={p.onCancel}>חזרה לטיוטה</Button>
        <Button color="warning" onClick={p.onPublish}>
          לפרסם בכל זאת
        </Button>
      </DialogActions>
    </Dialog>
  );
}
