/**
 * Draft checks board (2.90): tiles that show at a glance whether the draft is good – back-to-back
 * duties, duty counts against the target, bunched duties, weekends, and assignments the rules no
 * longer allow. Each tile opens the list behind it; a name opens the employee's window.
 */
import {
  Box,
  Button,
  Chip,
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
import { useEffect, useMemo, useState } from "react";
import { useAuth } from "../lib/auth";
import { slotName, type SlotRow } from "../lib/baseSchedule";
import type { TaskType } from "../lib/catalog";
import { TZ } from "../lib/dates";
import { ROLE_LABEL, type DraftAssignment, type Role, type SoldierLoad } from "../lib/draft";
import {
  closePairs,
  countStats,
  dutiesBySoldier,
  restPairs,
  weekendChecks,
  type Duty,
  type DutyPair,
  type InvalidAssignment,
} from "../lib/draftChecks";
import { useLiveTick } from "../lib/live";
import { shortGroupName } from "../lib/fairness";
import { reasonText } from "../lib/potential";
import { poolName } from "../lib/schedule";

export const CLOSE_DAYS = 3;

type Tone = "error" | "warning" | "success" | "default";
type Open = "rest" | "count" | "close" | "weekend" | "invalid" | null;

const dm = new Intl.DateTimeFormat("he-IL", { timeZone: TZ, day: "numeric", month: "numeric" });
const day = (iso: string) => dm.format(new Date(iso)).replace("/", ".");

export function useDraftChecks(p: {
  cycleId: string;
  assignments: DraftAssignment[];
  slots: SlotRow[];
  tasks: Map<string, TaskType>;
  ls: SoldierLoad[];
}) {
  const live = useLiveTick();
  const { api } = useAuth();
  const by = useMemo(() => dutiesBySoldier(p.assignments, p.slots), [p.assignments, p.slots]);
  const restOf = useMemo(() => (t: string) => p.tasks.get(t)?.min_rest_hours ?? 0, [p.tasks]);
  const rest = useMemo(() => restPairs(by, restOf), [by, restOf]);
  const close = useMemo(() => closePairs(by, restOf, CLOSE_DAYS), [by, restOf]);
  const counts = useMemo(() => countStats(p.ls), [p.ls]);
  const weekends = useMemo(() => weekendChecks(p.ls, by), [p.ls, by]);
  const [invalid, setInvalid] = useState<InvalidAssignment[] | null>(null);
  useEffect(() => {
    if (!p.assignments.length) return setInvalid([]);
    let on = true;
    const t = setTimeout(() => {
      api!.draftInvalid(p.cycleId).then(
        (r) => on && setInvalid(r),
        () => on && setInvalid([]),
      );
    }, 500);
    return () => {
      on = false;
      clearTimeout(t);
    };
  }, [api, p.cycleId, p.assignments, live]);
  const countOff = counts.reduce((n, c) => n + c.off.length, 0);
  const closeSoldiers = new Set(close.map((c) => c.soldier_id)).size;
  const heavy = weekends.stats.reduce((n, s) => n + s.heavy.length, 0);
  /** what must be fixed before publishing (red) */
  const blocking = rest.adjacent.length + (invalid?.length ?? 0);
  return { rest, close, closeSoldiers, counts, countOff, weekends, heavy, invalid, blocking };
}
export type DraftChecks = ReturnType<typeof useDraftChecks>;

/** One check: a status dot, the name, the result; opens its list when there is one. */
function Row(p: { tone: Tone; title: string; value: string; onClick?: () => void }) {
  const color = p.tone === "default" ? "text.disabled" : `${p.tone}.main`;
  return (
    <Box
      component={p.onClick ? "button" : "div"}
      type={p.onClick ? "button" : undefined}
      onClick={p.onClick}
      sx={{
        all: "unset",
        boxSizing: "border-box",
        display: "flex",
        alignItems: "center",
        gap: 1,
        px: 1,
        py: 1,
        borderRadius: 1.5,
        cursor: p.onClick ? "pointer" : "default",
        "&:hover": p.onClick ? { bgcolor: "action.hover" } : undefined,
        "&:focus-visible": { outline: 2, outlineColor: "primary.main" },
      }}
    >
      <Box sx={{ width: 8, height: 8, borderRadius: "50%", flexShrink: 0, bgcolor: color }} />
      <Typography noWrap sx={{ flex: 1, minWidth: 0, fontSize: 14, fontWeight: 500 }}>
        {p.title}
      </Typography>
      <Typography noWrap variant="body2" sx={{ flexShrink: 0, fontWeight: p.tone === "success" ? 400 : 600, color: p.tone === "success" ? "text.secondary" : color }}>
        {p.value}
      </Typography>
      <ChevronIcon sx={{ fontSize: 18, flexShrink: 0, color: "text.disabled", visibility: p.onClick ? "visible" : "hidden" }} />
    </Box>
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

export function DraftChecksBoard(p: {
  checks: DraftChecks;
  slots: SlotRow[];
  tasks: Map<string, TaskType>;
  name: (soldierId: string) => string;
  groupNames: Map<string, string>;
  onOpenSoldier: (soldierId: string) => void;
}) {
  const c = p.checks;
  const [open, setOpen] = useState<Open>(null);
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

  const restTone: Tone = c.rest.adjacent.length ? "error" : c.rest.short.length ? "warning" : "success";
  const restValue = c.rest.adjacent.length
    ? `${c.rest.adjacent.length} ${c.rest.adjacent.length === 1 ? "זוג" : "זוגות"}`
    : c.rest.short.length
      ? `${c.rest.short.length} במנוחה קצרה`
      : "✓ אין";
  const wkCount = c.heavy + c.weekends.consecutive.length;
  const red = c.rest.adjacent.length + (c.invalid?.length ?? 0);
  const amber = [c.rest.short.length, c.countOff, c.closeSoldiers, wkCount].filter(Boolean).length;
  const summary: { tone: Tone; text: string } = red
    ? { tone: "error", text: `${red} לתיקון` }
    : amber
      ? { tone: "warning", text: `${amber} ${amber === 1 ? "לבדיקה" : "לבדיקה"}` }
      : { tone: "success", text: "✓ הכול תקין" };

  return (
    <>
      <Paper variant="outlined" sx={{ p: 1 }}>
        <Stack direction="row" sx={{ alignItems: "baseline", px: 1, pt: 0.5, pb: 0.25 }}>
          <Typography sx={{ fontWeight: 700, fontSize: 14, flex: 1 }}>בדיקות הטיוטה</Typography>
          <Typography variant="caption" sx={{ color: summary.tone === "success" ? "text.secondary" : `${summary.tone}.main`, fontWeight: 600 }}>
            {summary.text}
          </Typography>
        </Stack>
        <Box sx={{ display: "grid", gridTemplateColumns: { xs: "1fr", md: "1fr 1fr" }, columnGap: 2 }}>
          <Row tone={restTone} title="משימות צמודות" value={restValue} onClick={c.rest.adjacent.length || c.rest.short.length ? () => setOpen("rest") : undefined} />
          <Row
            tone={c.invalid === null ? "default" : c.invalid.length ? "error" : "success"}
            title="שיבוצים שכבר לא חוקיים"
            value={c.invalid === null ? "בודק…" : c.invalid.length ? `${c.invalid.length} שיבוצים` : "✓ אין"}
            onClick={c.invalid?.length ? () => setOpen("invalid") : undefined}
          />
          <Row
            tone={c.countOff ? "warning" : "success"}
            title="משימות לעובד"
            value={c.countOff ? `${c.countOff} חורגים מהיעד` : "✓ בטווח"}
            onClick={c.counts.length ? () => setOpen("count") : undefined}
          />
          <Row
            tone={c.closeSoldiers ? "warning" : "success"}
            title={`צפופות (פחות מ-${CLOSE_DAYS} ימים)`}
            value={c.closeSoldiers ? `${c.closeSoldiers} עובדים` : "✓ אין"}
            onClick={c.close.length ? () => setOpen("close") : undefined}
          />
          <Row
            tone={wkCount ? "warning" : "success"}
            title="סופי שבוע"
            value={wkCount ? [c.heavy ? `${c.heavy} מעל הממוצע` : "", c.weekends.consecutive.length ? `${c.weekends.consecutive.length} רצופים` : ""].filter(Boolean).join(" · ") : "✓ מאוזן"}
            onClick={() => setOpen("weekend")}
          />
        </Box>
      </Paper>

      <Dialog open={open !== null} onClose={() => setOpen(null)} fullWidth maxWidth="sm" fullScreen={fullScreen}>
        {open === "rest" && (
          <>
            <DialogTitle>משימות צמודות</DialogTitle>
            <DialogContent dividers>
              <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>
                משימה שמתחילה כשהקודמת נגמרת – אסור, גם כשאחת מהן עתודה (אם תופעל, העובד יעשה שתיים ברצף).
              </Typography>
              {c.rest.adjacent.map((x, i) => pairRow(x, i, x.gapHours < 0 ? "חופפות" : "צמודות – בלי הפסקה"))}
              {c.rest.short.length > 0 && (
                <Typography variant="subtitle2" sx={{ mt: 2 }}>
                  מנוחה קצרה מהקטלוג
                </Typography>
              )}
              {c.rest.short.map((x, i) => pairRow(x, 1000 + i, `${hours(x.gapHours)} בין המשימות; בקטלוג ${x.restHours} שעות`))}
            </DialogContent>
          </>
        )}
        {open === "invalid" && c.invalid && (
          <>
            <DialogTitle>שיבוצים שכבר לא חוקיים</DialogTitle>
            <DialogContent dividers>
              <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>
                שינוי אחרי הריצה (פטור, היעדרות, חסימה, ת"ש…) פגע בשיבוצים האלה. "עדכון" של השיבוץ מחליף אותם בלי לגעת בשאר.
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
                  </Box>
                );
              })}
            </DialogContent>
          </>
        )}
        {open === "count" && (
          <>
            <DialogTitle>משימות לעובד</DialogTitle>
            <DialogContent dividers>
              <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>
                לכל קבוצת איזון: המינימום, הממוצע והמקסימום. חורג = יותר ממשימה אחת מהיעד שהמנוע קבע לו (היעד כבר מביא בחשבון היעדרויות והכשרה).
              </Typography>
              <Table size="small">
                <TableHead>
                  <TableRow>
                    <TableCell>קבוצה</TableCell>
                    <TableCell align="center">מינ׳</TableCell>
                    <TableCell align="center">ממוצע</TableCell>
                    <TableCell align="center">מקס׳</TableCell>
                  </TableRow>
                </TableHead>
                <TableBody>
                  {c.counts.map((s) => (
                    <TableRow key={s.pool}>
                      <TableCell>
                        <GroupCell full={poolName(p.groupNames, s.pool)} soldiers={s.soldiers} />
                      </TableCell>
                      <TableCell align="center">{s.min}</TableCell>
                      <TableCell align="center">{s.mean}</TableCell>
                      <TableCell align="center">{s.max}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
              {c.countOff > 0 && (
                <>
                  <Typography variant="subtitle2" sx={{ mt: 2 }}>
                    חורגים מהיעד
                  </Typography>
                  {c.counts.flatMap((s) =>
                    s.off.map((o) => (
                      <Stack key={o.soldier_id} direction="row" sx={{ py: 0.75, borderBottom: 1, borderColor: "divider", justifyContent: "space-between", gap: 1 }}>
                        {who(o.soldier_id)}
                        <Typography variant="body2" sx={{ color: o.off > 0 ? "warning.main" : "info.main" }}>
                          {o.duties} משימות · יעד {Math.round(o.target * 10) / 10}
                        </Typography>
                      </Stack>
                    )),
                  )}
                </>
              )}
            </DialogContent>
          </>
        )}
        {open === "close" && (
          <>
            <DialogTitle>משימות צפופות</DialogTitle>
            <DialogContent dividers>
              <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>
                שתי משימות של אותו עובד בהפרש של פחות מ-{CLOSE_DAYS} ימים (מסוף אחת לתחילת הבאה). חוקי, אבל כדאי לבדוק.
              </Typography>
              {c.close.map((x, i) => pairRow(x, i, `${hours(x.gapHours)} בין המשימות`))}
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
          {c.rest.adjacent.length > 0 && <Typography>• {c.rest.adjacent.length} זוגות של משימות צמודות</Typography>}
          {(c.invalid?.length ?? 0) > 0 && <Typography>• {c.invalid!.length} שיבוצים שכבר לא חוקיים</Typography>}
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
