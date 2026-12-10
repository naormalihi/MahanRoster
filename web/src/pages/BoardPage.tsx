import ChevronLeftIcon from "@mui/icons-material/ChevronLeft";
import ChevronRightIcon from "@mui/icons-material/ChevronRight";
import ExpandLessIcon from "@mui/icons-material/ExpandLess";
import InfoIcon from "@mui/icons-material/InfoOutlined";
import PrintIcon from "@mui/icons-material/PrintOutlined";
import CloseIcon from "@mui/icons-material/Close";
import EditIcon from "@mui/icons-material/EditOutlined";
import SearchIcon from "@mui/icons-material/Search";
import TuneIcon from "@mui/icons-material/Tune";
import GroupsIcon from "@mui/icons-material/GroupsOutlined";
import CalendarIcon from "@mui/icons-material/CalendarMonthOutlined";
import EventIcon from "@mui/icons-material/EventOutlined";
import ViewListIcon from "@mui/icons-material/ViewListOutlined";
import ViewWeekIcon from "@mui/icons-material/ViewWeekOutlined";
import {
  Alert,
  Autocomplete,
  Checkbox,
  Badge,
  Box,
  Button,
  Chip,
  CircularProgress,
  Collapse,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  IconButton,
  InputAdornment,
  Menu,
  MenuItem,
  Paper,
  Stack,
  Switch,
  TextField,
  ToggleButton,
  ToggleButtonGroup,
  Typography,
  useMediaQuery,
  type Theme,
  alpha,
} from "@mui/material";
import { createContext, Fragment, useContext, useEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { isFrameCommander, isStaff, isUnitCommander, type BoardRow } from "../lib/api";
import { DutyNote } from "../components/DutyNote";
import { SlotActionsDialog } from "../components/SlotActions";
import { PrintDialog } from "../components/BoardPrint";
import { HOLIDAY_TYPES, israeliHolidays } from "../lib/catalog";
import { timeWords } from "../lib/printSheet";
import { useAuth } from "../lib/auth";
import { boardNames, daySummaries, type DaySummary, dutiesIcs, forPeople, groupByDay, isWeekend, matchingNames, monthGrid, people, span, teamSummary, weekDays, weekMatrix } from "../lib/board";
import { addDays, dayKey, dayLabel, timeLabel, upcomingWeekend, weekOf } from "../lib/dates";
import { useLiveTick } from "../lib/live";
import { myGafNames } from "../lib/dashboardSet";

type Range = "all" | "week" | "next" | "weekend" | "month";

const monthFmt = new Intl.DateTimeFormat("he-IL", { month: "long", year: "numeric" });
const dateFmt = new Intl.DateTimeFormat("he-IL", { timeZone: "Asia/Jerusalem", day: "numeric", month: "numeric" });

/** First day of a month, local midnight. */
const monthStartOf = (d: Date) => new Date(d.getFullYear(), d.getMonth(), 1);

function rangeOf(r: Range, month: Date, past = false): [Date, Date] {
  const [sun] = weekOf();
  // "הכול" (3.5.0): from today on, with no end – or from three months back
  if (r === "all") {
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    return [past ? addDays(today, -91) : today, addDays(today, 3 * 366)];
  }
  if (r === "week") return [sun, addDays(sun, 7)];
  if (r === "next") return [addDays(sun, 7), addDays(sun, 14)];
  if (r === "weekend") return upcomingWeekend();
  return [month, new Date(month.getFullYear(), month.getMonth() + 1, 1)];
}

/** The picked people and the typed text: their names are marked on the board (3.5.0). */
const Marked = createContext<{ names: string[]; q: string }>({ names: [], q: "" });
const markSx = { bgcolor: "#ffe58a", color: "#000", borderRadius: 0.5, px: 0.4 };

/** Staff open the actions of a duty by clicking it (null for everyone else). */
const OpenSlot = createContext<((slotId: string) => void) | null>(null);

/** One duty: performers (with gaf) and reserve on one line; staff open its actions by tapping it. */
function SlotLine({ r, query, showTime }: { r: BoardRow; query: string; showTime: boolean }) {
  const [open, setOpen] = useState(false);
  const openSlot = useContext(OpenSlot);
  const performers = people(r.performers, r.performer_gafim ?? (r.gafim.length === 1 ? r.performers.map(() => r.gafim[0]) : undefined));
  const reserves = people(r.reserves, r.reserve_gafim);
  const details = !!(r.report_at || r.briefing_at || r.briefing_by_call);
  const marked = useContext(Marked);
  const q0 = query || marked.q;
  const hit = (n: string) => (marked.names.includes(n) || (q0 && n.includes(q0)) ? markSx : null);

  return (
    <Box
      onClick={openSlot ? () => openSlot(r.slot_id) : undefined}
      onKeyDown={openSlot ? (e) => (e.key === "Enter" || e.key === " ") && (e.preventDefault(), openSlot(r.slot_id)) : undefined}
      role={openSlot ? "button" : undefined}
      tabIndex={openSlot ? 0 : undefined}
      aria-label={openSlot ? `פעולות על ${r.task_name}` : undefined}
      sx={{
        py: 0.25,
        borderRadius: 1,
        ...(performers.length === 0 && { bgcolor: "rgba(211,47,47,0.06)", px: 0.5, mx: -0.5 }),
        ...(openSlot && { cursor: "pointer", "&:hover": { bgcolor: "action.hover" }, "&:focus-visible": { outline: 2, outlineColor: "primary.main" } }),
      }}
    >
      <Stack direction="row" sx={{ alignItems: "flex-start", gap: 0.5 }}>
      <Stack direction="row" sx={{ alignItems: "baseline", columnGap: 1.25, rowGap: 0, flexWrap: "wrap", flex: 1, minWidth: 0 }}>
        {r.special_points != null && (
          <Box component="span" sx={{ fontSize: 11, color: "warning.dark", border: 1, borderColor: "warning.light", borderRadius: 1, px: 0.5 }}>
            הקפצה מיוחדת · {Number(r.special_points)} נק׳
          </Box>
        )}
        {performers.length ? (
          performers.map((p, i) => (
            <Box key={i} component="span" sx={{ display: "inline-flex", alignItems: "baseline", gap: 0.5 }}>
              <Box component="span" sx={{ fontWeight: 700, fontSize: 15, ...hit(p.name) }}>
                {p.name}
              </Box>
              {p.gaf && (
                <Box component="span" sx={{ fontSize: 12, color: "text.secondary" }}>
                  {p.gaf}
                </Box>
              )}
            </Box>
          ))
        ) : (
          <Box component="span" sx={{ color: "error.main", fontWeight: 700, fontSize: 15 }}>
            לא מאויש
          </Box>
        )}
        <Box component="span" sx={{ fontSize: 13, color: "text.secondary" }}>
          עתודה:{" "}
          {reserves.length
            ? reserves.map((p, i) => (
                <Fragment key={i}>
                  {i > 0 && ", "}
                  <Box component="span" sx={hit(p.name)}>
                    {p.name}
                  </Box>
                </Fragment>
              ))
            : "—"}
        </Box>
        {showTime && (
          <Box component="span" sx={{ fontSize: 12, color: "text.secondary", fontVariantNumeric: "tabular-nums" }}>
            {timeWords(r.starts_at, r.ends_at)}
          </Box>
        )}
      </Stack>
        {details && (
          <IconButton
            size="small"
            aria-label={open ? "הסתרת הנחיות" : "הנחיות"}
            aria-expanded={open}
            onClick={(e) => {
              e.stopPropagation();
              setOpen(!open);
            }}
            sx={{ p: 0.25, "@media print": { display: "none" } }}
          >
            {open ? <ExpandLessIcon sx={{ fontSize: 18 }} /> : <InfoIcon sx={{ fontSize: 18 }} />}
          </IconButton>
        )}
      </Stack>
      {!!r.activated?.length && (
        <Box sx={{ fontSize: 12, color: "warning.dark" }}>
          עתודה הופעלה: {r.activated.join(", ")}
          {!!r.replaced?.length && (
            <>
              {" "}
              · במקום{" "}
              <Box component="span" sx={{ textDecoration: "line-through", color: "text.secondary" }}>
                {r.replaced.join(", ")}
              </Box>
            </>
          )}
        </Box>
      )}
      {details && (
        <Collapse in={open} onClick={(e) => e.stopPropagation()}>
          <Box sx={{ mt: 0.75, p: 1.25, borderRadius: 1, bgcolor: "action.hover", fontSize: 13 }}>
            {(r.report_at || r.briefing_at || r.briefing_by_call) && (
              <Stack direction="row" spacing={1} sx={{ flexWrap: "wrap", gap: 0.5 }}>
                {r.report_at && <Chip size="small" variant="outlined" label={`התייצבות ${timeLabel(r.report_at)}${r.report_place ? ` · ${r.report_place}` : ""}`} />}
                {r.briefing_at && (
                  <Chip
                    size="small"
                    variant="outlined"
                    label={`תדריך ${dayKey(r.briefing_at) === dayKey(r.starts_at) ? "" : `${dateFmt.format(new Date(r.briefing_at))} `}${timeLabel(r.briefing_at)}${r.briefing_place ? ` · ${r.briefing_place}` : ""}`}
                  />
                )}
                {!r.briefing_at && r.briefing_by_call && (
                  <Chip size="small" variant="outlined" label={`תדריך לפי הזימון${r.briefing_place ? ` · ${r.briefing_place}` : ""}`} />
                )}
              </Stack>
            )}
          </Box>
        </Collapse>
      )}
      {/* the duty's note: always in sight, under the briefing */}
      {r.instructions && (
        <Box sx={{ mt: 0.25 }}>
          <DutyNote note={r.instructions} />
        </Box>
      )}
    </Box>
  );
}

/** One duty type on one day: its name and hours once, then each of its slots. */
function TaskGroup({ rows, query }: { rows: BoardRow[]; query: string }) {
  const first = rows[0];
  const time = timeWords(first.starts_at, first.ends_at);
  const sameTime = rows.every((r) => timeWords(r.starts_at, r.ends_at) === time);
  const changed = rows.filter((r) => r.changed_after_publish).map((r) => r.updated_at).sort().pop();
  return (
    <Box sx={{ px: 1.25, py: 0.9, "& + &": { borderTop: 1, borderColor: "divider" } }}>
      <Stack direction="row" sx={{ alignItems: "center", gap: 0.75 }}>
        <Box sx={{ width: 9, height: 9, borderRadius: "50%", bgcolor: first.color ?? "grey.400", flexShrink: 0 }} />
        <Typography sx={{ fontWeight: 600, fontSize: 14 }}>{first.task_name}</Typography>
        {changed && (
          <Chip size="small" color="warning" label={`עודכן ${dateFmt.format(new Date(changed))}`} title={`עודכן אחרי הפרסום, ${dateFmt.format(new Date(changed))} ${timeLabel(changed)}`} sx={{ height: 18, fontSize: 11 }} />
        )}
        <Box sx={{ flex: 1 }} />
        {sameTime && (
          <Typography sx={{ fontSize: 12, color: "text.secondary", fontVariantNumeric: "tabular-nums", whiteSpace: "nowrap" }}>{time}</Typography>
        )}
      </Stack>
      <Box sx={{ pr: 2.1 }}>
        {rows.map((r) => (
          <SlotLine key={r.slot_id} r={r} query={query} showTime={!sameTime} />
        ))}
      </Box>
    </Box>
  );
}

/** A day: the date in a column of its own, the duties beside it, grouped by duty type. */
function DayBlock({ day, items, query, holiday }: { day: string; items: BoardRow[]; query: string; holiday?: { name: string | null; rest: boolean } }) {
  const today = day === dayKey(new Date());
  const d = new Date(day + "T12:00:00");
  const weekend = isWeekend(day);
  const groups: BoardRow[][] = [];
  for (const r of items) {
    const g = groups.find((x) => x[0].task_name === r.task_name);
    if (g) g.push(r);
    else groups.push([r]);
  }
  return (
    <Paper
      component="section"
      variant="outlined"
      sx={{
        display: "grid",
        gridTemplateColumns: "60px minmax(0, 1fr)",
        overflow: "hidden",
        borderRadius: 2,
        breakInside: "avoid-page",
        ...(today && { borderColor: "secondary.main", borderInlineStartWidth: 4 }),
      }}
    >
      <Box
        sx={{
          textAlign: "center",
          py: 1,
          px: 0.5,
          borderInlineEnd: 1,
          borderColor: "divider",
          // a rest-day holiday is tinted; an observance (חנוכה, a fast…) only shows its name
          bgcolor: holiday?.rest ? "rgba(232,112,15,0.14)" : weekend ? "rgba(232,112,15,0.07)" : "action.hover",
        }}
      >
        <Typography sx={{ fontSize: 12, fontWeight: 600, color: today ? "secondary.main" : "text.secondary" }}>{today ? "היום" : weekdayShortFmt.format(d)}</Typography>
        <Typography sx={{ fontSize: 22, fontWeight: 800, lineHeight: 1.1, color: today ? "secondary.main" : "primary.main" }}>{d.getDate()}</Typography>
        <Typography sx={{ fontSize: 11, color: "text.secondary" }}>{dateFmt.format(d)}</Typography>
        {holiday?.name && (
          <Typography sx={{ fontSize: 10.5, color: holiday.rest ? "warning.dark" : "text.secondary", fontWeight: 600, lineHeight: 1.2, mt: 0.25 }}>
            {holiday.name}
          </Typography>
        )}
      </Box>
      <Box sx={{ bgcolor: weekend ? "rgba(232,112,15,0.025)" : "background.paper" }}>
        {groups.map((g) => (
          <TaskGroup key={g[0].task_name} rows={g} query={query} />
        ))}
      </Box>
    </Paper>
  );
}

type View = "list" | "month" | "week";

const weekdayShortFmt = new Intl.DateTimeFormat("he-IL", { timeZone: "Asia/Jerusalem", weekday: "short" });
const WEEKDAYS = ["ראשון", "שני", "שלישי", "רביעי", "חמישי", "שישי", "שבת"];
const WEEKDAY_LETTERS = ["א׳", "ב׳", "ג׳", "ד׳", "ה׳", "ו׳", "ש׳"];
const localDay = (key: string) => new Date(key + "T00:00:00");

/** One day in a calendar grid: the date, a red dot when something is unstaffed, and the duty types. */
function DayCell({ d, s, inMonth, isSel, today, onPick, tall }: { d: string; s?: DaySummary; inMonth: boolean; isSel: boolean; today: string; onPick: (d: string) => void; tall: boolean }) {
  return (
    <Box
            role="button"
      tabIndex={0}
      aria-label={`${dayLabel(localDay(d))}${s ? `, ${s.total} משימות` : ""}`}
      onClick={() => onPick(d)}
      onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && onPick(d)}
      sx={{
        minHeight: tall ? { xs: 58, sm: 96 } : 58,
        p: { xs: 0.5, sm: 0.75 },
        borderTop: 1,
        borderInlineStart: 1,
        borderColor: "divider",
        cursor: "pointer",
        opacity: inMonth ? 1 : 0.4,
        bgcolor: isSel ? (t: Theme) => alpha(t.palette.primary.main, 0.1) : isWeekend(d) ? "rgba(232,112,15,0.035)" : "background.paper",
        outline: isSel ? "2px solid" : "none",
        outlineColor: "primary.main",
        outlineOffset: -2,
        "&:hover": { bgcolor: (t: Theme) => alpha(t.palette.primary.main, 0.07) },
      }}
    >
      <Stack direction="row" sx={{ alignItems: "center", gap: 0.5 }}>
        <Box
          sx={{
            fontSize: 13,
            fontWeight: 700,
            ...(d === today ? { bgcolor: "secondary.main", color: "#fff", borderRadius: "50%", width: 22, height: 22, display: "grid", placeItems: "center" } : null),
          }}
        >
          {Number(d.slice(8))}
        </Box>
        {s && s.unstaffed > 0 && (
          <Box title={`${s.unstaffed} לא מאוישות`} sx={{ width: 8, height: 8, borderRadius: "50%", bgcolor: "error.main" }} />
        )}
      </Stack>
      {s && (
        <>
          <Box sx={{ display: tall ? { xs: "none", sm: "block" } : "none", mt: 0.25 }}>
            {s.types.slice(0, 3).map((t) => (
              <Box key={t.name} sx={{ display: "flex", alignItems: "center", gap: 0.5, fontSize: 11.5, lineHeight: 1.45, whiteSpace: "nowrap", overflow: "hidden" }}>
                <Box sx={{ width: 6, height: 6, borderRadius: "50%", flexShrink: 0, bgcolor: t.color ?? "grey.500" }} />
                <Box component="span" sx={{ overflow: "hidden", textOverflow: "ellipsis" }}>
                  {t.name}
                </Box>
                {t.count > 1 && <Box component="span" sx={{ color: "text.secondary" }}>×{t.count}</Box>}
              </Box>
            ))}
            {s.types.length > 3 && (
              <Box sx={{ fontSize: 11, color: "text.secondary" }}>+{s.types.slice(3).reduce((a, t) => a + t.count, 0)} נוספות</Box>
            )}
          </Box>
          <Box sx={{ display: tall ? { xs: "flex", sm: "none" } : "flex", flexWrap: "wrap", gap: 0.4, mt: 0.5 }}>
            {s.types.slice(0, 6).map((t) => (
              <Box key={t.name} sx={{ width: 7, height: 7, borderRadius: "50%", bgcolor: t.color ?? "grey.500" }} />
            ))}
          </Box>
        </>
      )}
    </Box>
  );
}

function WeekdayHeader() {
  return (
    <>
      {WEEKDAYS.map((w, i) => (
        <Box key={w} sx={{ p: 0.75, textAlign: "center", fontSize: 12, fontWeight: 700, color: "text.secondary", bgcolor: i >= 5 ? "rgba(232,112,15,0.06)" : "action.hover" }}>
          <Box component="span" sx={{ display: { xs: "none", sm: "inline" } }}>
            {w}
          </Box>
          <Box component="span" sx={{ display: { xs: "inline", sm: "none" } }}>
            {WEEKDAY_LETTERS[i]}
          </Box>
        </Box>
      ))}
    </>
  );
}

/** Month grid: a few type lines per day; a day opens its duties below. */
function MonthView({ month, rows, query }: { month: Date; rows: BoardRow[]; query: string }) {
  const weeks = monthGrid(month.getFullYear(), month.getMonth() + 1);
  const sums = daySummaries(rows);
  const thisMonth = (d: string) => Number(d.slice(5, 7)) === month.getMonth() + 1;
  const today = dayKey(new Date());
  const firstBusy = weeks.flat().find((d) => thisMonth(d) && sums.has(d));
  const [picked, setPicked] = useState<string | null>(null);
  const selected = picked ?? (thisMonth(today) && sums.has(today) ? today : firstBusy ?? null);
  const dayRows = selected ? groupByDay(rows).find(([d]) => d === selected)?.[1] ?? [] : [];
  return (
    <Stack spacing={1.5}>
      <Paper variant="outlined" sx={{ overflow: "hidden", borderRadius: 2 }}>
        <Box sx={{ display: "grid", gridTemplateColumns: "repeat(7, minmax(0, 1fr))" }}>
          <WeekdayHeader />
          {weeks.flat().map((d) => (
            <DayCell key={d} d={d} s={sums.get(d)} inMonth={thisMonth(d)} isSel={d === selected} today={today} onPick={setPicked} tall />
          ))}
        </Box>
      </Paper>
      {selected && (
        <Box component="section">
          {dayRows.length ? (
            <DayBlock day={selected} items={dayRows} query={query} />
          ) : (
            <Typography color="text.secondary">אין משימות ביום הזה.</Typography>
          )}
        </Box>
      )}
    </Stack>
  );
}

/** The week: on a phone a strip of days with dots that opens a day below (like the month); on a wide screen the duty × day table. */
function WeekView(props: { sunday: Date; rows: BoardRow[]; query: string }) {
  const narrow = useMediaQuery((t: Theme) => t.breakpoints.down("md"));
  return narrow ? <WeekStrip {...props} /> : <WeekTable {...props} />;
}

function WeekStrip({ sunday, rows, query }: { sunday: Date; rows: BoardRow[]; query: string }) {
  const days = weekDays(dayKey(sunday));
  const sums = daySummaries(rows);
  const today = dayKey(new Date());
  const [picked, setPicked] = useState<string | null>(null);
  const selected = picked && days.includes(picked) ? picked : days.includes(today) ? today : (days.find((d) => sums.has(d)) ?? days[0]);
  const dayRows = groupByDay(rows).find(([d]) => d === selected)?.[1] ?? [];
  return (
    <Stack spacing={1.5}>
      <Paper variant="outlined" sx={{ overflow: "hidden", borderRadius: 2 }}>
        <Box sx={{ display: "grid", gridTemplateColumns: "repeat(7, minmax(0, 1fr))" }}>
          <WeekdayHeader />
          {days.map((d) => (
            <DayCell key={d} d={d} s={sums.get(d)} inMonth isSel={d === selected} today={today} onPick={setPicked} tall={false} />
          ))}
        </Box>
      </Paper>
      {dayRows.length ? <DayBlock day={selected} items={dayRows} query={query} /> : <Typography color="text.secondary">אין משימות ביום הזה.</Typography>}
    </Stack>
  );
}

/** Duty type × day: who does what this week. Made for printing and the notice board. */
function WeekTable({ sunday, rows, query }: { sunday: Date; rows: BoardRow[]; query: string }) {
  const days = weekDays(dayKey(sunday));
  const matrix = weekMatrix(rows, days);
  const marked = useContext(Marked);
  const today = dayKey(new Date());
  if (!matrix.length) return null;
  return (
    <Paper variant="outlined" sx={{ overflowX: "auto", borderRadius: 2 }}>
      <Box component="table" sx={{ borderCollapse: "collapse", width: "100%", minWidth: 760, fontSize: 13, "& td, & th": { border: 1, borderColor: "divider", p: 0.75, verticalAlign: "top" } }}>
        <thead>
          <tr>
            <Box component="th" sx={{ width: 130, textAlign: "start", bgcolor: "action.hover" }}>
              משימה
            </Box>
            {days.map((d) => (
              <Box
                component="th"
                key={d}
                sx={{ textAlign: "center", bgcolor: d === today ? "rgba(232,112,15,0.15)" : isWeekend(d) ? "rgba(232,112,15,0.06)" : "action.hover" }}
              >
                <Box sx={{ fontWeight: 700 }}>{weekdayShortFmt.format(localDay(d))}</Box>
                <Box sx={{ fontWeight: 400, color: "text.secondary", fontSize: 12 }}>{dateFmt.format(localDay(d))}</Box>
              </Box>
            ))}
          </tr>
        </thead>
        <tbody>
          {matrix.map((m) => (
            <tr key={m.task}>
              <Box component="th" sx={{ textAlign: "start", fontWeight: 700, borderInlineStart: `4px solid ${m.color ?? "#999"} !important` }}>
                {m.task}
              </Box>
              {days.map((d) => (
                <Box component="td" key={d} sx={{ bgcolor: isWeekend(d) ? "rgba(232,112,15,0.03)" : undefined }}>
                  {(m.byDay.get(d) ?? []).map((r) => {
                    const t = span(r.starts_at, r.ends_at);
                    return (
                      <Box key={r.slot_id} sx={{ "& + &": { mt: 0.75, pt: 0.75, borderTop: 1, borderColor: "divider" } }}>
                        {r.performers.length ? (
                          r.performers.map((n) => (
                            <Box key={n} sx={{ fontWeight: 700, ...(marked.names.includes(n) || (query && n.includes(query)) ? { ...markSx, px: 0.3 } : null) }}>
                              {n}
                            </Box>
                          ))
                        ) : (
                          <Box sx={{ color: "error.main", fontWeight: 700 }}>לא מאויש</Box>
                        )}
                        {r.reserves.length > 0 && <Box sx={{ color: "text.secondary", fontSize: 12 }}>עתודה: {r.reserves.join(", ")}</Box>}
                        <Box sx={{ color: "text.secondary", fontSize: 11.5, fontVariantNumeric: "tabular-nums" }}>
                          {t.from}–{t.to}
                          {t.until && ` · ${t.until}`}
                        </Box>
                      </Box>
                    );
                  })}
                </Box>
              ))}
            </tr>
          ))}
        </tbody>
      </Box>
    </Paper>
  );
}

/** "My duties" to the phone's calendar: one person's coming duties as an .ics file. */
function CalendarExport({ query }: { query: string }) {
  const { api } = useAuth();
  const [open, setOpen] = useState(false);
  const [rows, setRows] = useState<BoardRow[] | null>(null);
  const [picked, setPicked] = useState("");
  /** whose duties – the search line, or typed here */
  const [who, setWho] = useState("");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setRows(null);
    setError(null);
    const now = new Date();
    api!
      .board(now.toISOString(), addDays(now, 400).toISOString())
      .then(setRows)
      .catch((e) => setError((e as Error).message));
  }, [api, open]);

  const names = useMemo(() => (rows ? matchingNames(rows, who) : []), [rows, who]);
  const name = names.length === 1 ? names[0] : names.includes(picked) ? picked : "";
  const preview = rows && name ? dutiesIcs(rows, name) : null;

  function download() {
    if (!preview) return;
    const url = URL.createObjectURL(new Blob([preview.ics], { type: "text/calendar;charset=utf-8" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = `משימות-${name}.ics`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  }

  return (
    <>
      <Button size="small" variant="outlined" startIcon={<EventIcon />} onClick={() => {
          setWho(query);
          setOpen(true);
        }}
        sx={{ whiteSpace: "nowrap", flexShrink: 0, height: 40 }}
      >
        ליומן
      </Button>
      <Dialog open={open} onClose={() => setOpen(false)} maxWidth="xs" fullWidth>
        <DialogTitle>המשימות שלי ביומן</DialogTitle>
        <DialogContent dividers>
          <Stack spacing={1.5}>
            {error && <Alert severity="error">{error}</Alert>}
            {!rows && !error && <CircularProgress size={22} />}
            <TextField label="שם" value={who} onChange={(e) => setWho(e.target.value)} size="small" autoFocus={!query.trim()} placeholder="השם שלך, כמו בלוח" />
            {rows && who.trim() && names.length === 0 && <Alert severity="info">לא נמצאו משימות קרובות לשם "{who.trim()}".</Alert>}
            {names.length > 1 && (
              <TextField select label="בחירת עובד" value={name} onChange={(e) => setPicked(e.target.value)} fullWidth>
                {names.map((n) => (
                  <MenuItem key={n} value={n}>
                    {n}
                  </MenuItem>
                ))}
              </TextField>
            )}
            {preview && (
              <Typography variant="body2">
                <b>{preview.count}</b> משימות קרובות של {name}, כמבצע או כעתודה, עם השעות וההנחיות ותזכורת 12 שעות לפני. פותחים את הקובץ בטלפון,
                והמשימות נכנסות ליומן. אחרי שינוי בלוח – מורידים שוב.
              </Typography>
            )}
          </Stack>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setOpen(false)}>סגירה</Button>
          <Button variant="contained" startIcon={<EventIcon />} onClick={download} disabled={!preview?.count}>
            הורדת קובץ יומן
          </Button>
        </DialogActions>
      </Dialog>
    </>
  );
}

/** "עריכת הצוות" (3.8.5): the saved team one name a line – ✕ takes one out, the field adds; saved
 * as a whole. (On the board the team is one tag, so one name couldn't be taken out.) */
function TeamEditor(props: { team: string[]; options: string[]; onClose: () => void; onSave: (names: string[]) => Promise<void> }) {
  const [names, setNames] = useState(props.team);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const changed = names.length !== props.team.length || names.some((n) => !props.team.includes(n));
  return (
    <Dialog open onClose={props.onClose} fullWidth maxWidth="xs">
      <DialogTitle>עריכת הצוות שלי</DialogTitle>
      <DialogContent dividers>
        <Autocomplete
          options={props.options.filter((n) => !names.includes(n))}
          value={null}
          blurOnSelect
          onChange={(_, v) => v && setNames([...names, v].sort((a, b) => a.localeCompare(b, "he")))}
          renderInput={(p) => <TextField {...p} placeholder="הוספת שם" size="small" />}
          noOptionsText="אין שם כזה"
        />
        <Stack divider={<Box sx={{ borderTop: 1, borderColor: "divider" }} />} sx={{ mt: 1.5 }}>
          {names.map((n) => (
            <Stack key={n} direction="row" sx={{ alignItems: "center", py: 0.25 }}>
              <Typography sx={{ flex: 1 }}>{n}</Typography>
              <IconButton size="small" aria-label={`הסרת ${n}`} onClick={() => setNames(names.filter((x) => x !== n))}>
                <CloseIcon fontSize="small" />
              </IconButton>
            </Stack>
          ))}
          {!names.length && (
            <Typography variant="body2" color="text.secondary" sx={{ py: 1 }}>
              הצוות ריק – שמירה תמחק אותו.
            </Typography>
          )}
        </Stack>
        {error && (
          <Alert severity="error" sx={{ mt: 1 }}>
            {error}
          </Alert>
        )}
      </DialogContent>
      <DialogActions>
        <Typography variant="caption" color="text.secondary" sx={{ marginInlineEnd: "auto", px: 1 }}>
          {names.length} אנשים
        </Typography>
        <Button onClick={props.onClose}>ביטול</Button>
        <Button
          variant="contained"
          disabled={busy || !changed}
          onClick={() => {
            setBusy(true);
            props.onSave(names).then(props.onClose, (e) => {
              setError((e as Error).message);
              setBusy(false);
            });
          }}
        >
          שמירה
        </Button>
      </DialogActions>
    </Dialog>
  );
}

export function BoardPage() {
  const live = useLiveTick();
  const { api, me } = useAuth();
  const staff = isStaff(me);
  const [slotOpen, setSlotOpen] = useState<string | null>(null);
  const [version, setVersion] = useState(0);
  const [params, setParams] = useSearchParams();
  const view: View = params.get("view") === "month" ? "month" : params.get("view") === "week" ? "week" : "list";
  // the picked people, tasks and range live in the address too (?name=…&task=…&range=…): a team
  // leader keeps a link to his team's duties (3.5.0); a change keeps the other parameters
  const patch = (set: Record<string, string | string[] | null>) => {
    const p = new URLSearchParams(params);
    for (const [k, v] of Object.entries(set)) {
      p.delete(k);
      for (const x of v == null ? [] : Array.isArray(v) ? v : [v]) if (x) p.append(k, x);
    }
    setParams(p, { replace: true });
  };
  const setView = (v: View) => patch({ view: v === "list" ? null : v });
  const range: Range = (["week", "next", "weekend", "month"] as const).find((r) => r === params.get("range")) ?? "all";
  const setRange = (r: Range) => patch({ range: r === "all" ? null : r });
  const past = params.get("past") === "1";
  const names = params.getAll("name");
  const setNames = (n: string[]) => patch({ name: [...new Set(n)] });
  const tasks = params.getAll("task");
  const setTasks = (t: string[]) => patch({ task: t });
  const [team, setTeam] = useState<string[] | null>(null);
  useEffect(() => {
    api!.myTeam().then(setTeam, () => setTeam([]));
  }, [api]);
  const [teamMsg, setTeamMsg] = useState<string | null>(null);
  // the people picker offers personnel too (3.5.1), not only who is on the board: אחראי השיבוצים
  // and the unit commander – the whole unit; a frame commander – his frame(s); anyone else – the board
  const viewing = !!me?.viewAs;
  const frameCmd = isFrameCommander(me);
  const wide = staff || isUnitCommander(me) || frameCmd;
  const [roster, setRoster] = useState<{ name: string; gaf: string }[]>([]);
  useEffect(() => {
    if (!wide) return setRoster([]);
    Promise.all([api!.soldiers(), frameCmd ? myGafNames(api!) : Promise.resolve(null)]).then(
      ([all, mine]) =>
        setRoster(
          all
            .filter((x) => x.is_active && (!mine || mine.includes(x.gaf_name)))
            .map((x) => ({ name: x.full_name, gaf: x.gaf_name })),
        ),
      () => setRoster([]),
    );
  }, [api, wide, frameCmd]);
  const rosterGafs = useMemo(() => [...new Set(roster.map((x) => x.gaf).filter(Boolean))].sort((a, b) => a.localeCompare(b, "he")), [roster]);
  const [gafMenu, setGafMenu] = useState<HTMLElement | null>(null);
  const pickGaf = (g: string) => {
    setNames(roster.filter((x) => x.gaf === g).map((x) => x.name).sort((a, b) => a.localeCompare(b, "he")));
    setFocus(null);
    setGafMenu(null);
  };
  const [editingTeam, setEditingTeam] = useState(false);
  const saveTeam = async () => {
    try {
      await api!.saveMyTeam(names);
      setTeam(names);
      setTeamMsg(`נשמר: ${names.length} אנשים ב"הצוות שלי"`);
    } catch (e) {
      setTeamMsg(`לא נשמר: ${(e as Error).message}`);
    }
  };
  // a line of the team summary tapped: only that one, until tapped again
  const [focus, setFocus] = useState<string | null>(null);
  const [month, setMonth] = useState<Date>(() => monthStartOf(new Date()));
  // ?day=YYYY-MM-DD (a link from "נתוני היחידה"): the week of that day
  const [sunday, setSunday] = useState<Date>(() => weekOf(params.get("day") ? new Date(`${params.get("day")}T12:00:00`) : undefined)[0]);
  // ?from=…&to=… (dates) and ?callups=1: a cycle's call-ups – what the dashboard counted
  const span = params.get("from") && params.get("to") ? [params.get("from")!, params.get("to")!] : null;
  const callupsOnly = params.get("callups") === "1";
  // ?added=1: the duties added after the cycle was published (3.5.3)
  const addedOnly = params.get("added") === "1";
  // ?mine=1 ("נתוני המסגרת"): duties of a gaf commander's people only
  const mineOnly = params.get("mine") === "1";
  const [myGafs, setMyGafs] = useState<string[] | null>(null);
  useEffect(() => {
    if (mineOnly) myGafNames(api!).then(setMyGafs, () => setMyGafs([]));
  }, [api, mineOnly]);
  const [next, setNext] = useState<string | null>(null);
  const [rows, setRows] = useState<BoardRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [gaf, setGaf] = useState("");
  const [category, setCategory] = useState<string[]>([]);
  const [filters, setFilters] = useState(false);
  const [printing, setPrinting] = useState(false);

  const [from, to] = useMemo((): [Date, Date] => {
    if (span) return [new Date(`${span[0]}T00:00:00`), addDays(new Date(`${span[1]}T00:00:00`), 1)];
    if (view === "month") {
      const g = monthGrid(month.getFullYear(), month.getMonth() + 1);
      return [localDay(g[0][0]), addDays(localDay(g[g.length - 1][6]), 1)];
    }
    if (view === "week") return [sunday, addDays(sunday, 7)];
    return rangeOf(range, month, past);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view, range, month, sunday, past, span?.[0], span?.[1]]);

  // a new range shows a spinner; a change made on the board refreshes in place (no jump)
  const rangeKey = `${from.toISOString()}|${to.toISOString()}`;
  const [loadedKey, setLoadedKey] = useState("");
  useEffect(() => {
    if (loadedKey !== rangeKey) {
      setRows(null);
      setNext(null);
    }
    api!
      .board(from.toISOString(), to.toISOString())
      .then((r) => {
        setRows(r);
        setLoadedKey(rangeKey);
        // nothing here: offer the next published date (a cycle is published about two months ahead)
        if (!r.length) api!.nextPublished(to.toISOString()).then(setNext).catch(() => setNext(null));
      })
      .catch((e) => setError((e as Error).message));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api, from, to, version, live]);

  const jumpTo = (iso: string) => {
    const d = new Date(iso);
    setMonth(monthStartOf(d));
    setSunday(weekOf(d)[0]);
    if (view === "list" && range !== "all") setRange("month");
  };

  const gafOf = (r: BoardRow) => people(r.performers, r.performer_gafim ?? r.gafim).map((p) => p.gaf).filter(Boolean);
  const gafim = useMemo(() => [...new Set((rows ?? []).flatMap(gafOf))].sort((a, b) => a.localeCompare(b, "he")), [rows]);
  const categories = useMemo(() => [...new Set((rows ?? []).map((r) => r.category_name ?? ""))].filter(Boolean).sort(), [rows]);
  const taskNames = useMemo(() => [...new Set((rows ?? []).map((r) => r.task_name))].sort((a, b) => a.localeCompare(b, "he")), [rows]);
  const nameOptions = useMemo(() => [...new Set([...boardNames(rows ?? []), ...(team ?? []), ...roster.map((x) => x.name)])].sort((a, b) => a.localeCompare(b, "he")), [rows, team, roster]);

  // holiday names beside the date (the board's own calendar, in the browser)
  const holidays = useMemo(() => {
    const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    return new Map(israeliHolidays(iso(from), iso(to)).map((h) => [h.day, { name: h.note, rest: HOLIDAY_TYPES.has(h.day_type) }]));
  }, [from, to]);

  const q = query.trim();
  const isCallup = (r: BoardRow) => (r.activated?.length ?? 0) > 0 || r.special_points != null;
  // everything but the people: what the team summary counts
  const inScope = (rows ?? []).filter(
    (r) =>
      (!gaf || gafOf(r).includes(gaf)) &&
      (!category.length || category.includes(r.category_name ?? "")) &&
      (!tasks.length || tasks.includes(r.task_name)) &&
      (!callupsOnly || isCallup(r)) &&
      (!addedOnly || !!r.added_after_publish) &&
      (!mineOnly || [...(r.performer_gafim ?? r.gafim ?? []), ...(r.reserve_gafim ?? [])].some((g) => (myGafs ?? []).includes(g))),
  );
  const people_ = focus && names.includes(focus) ? [focus] : names;
  const shown = inScope.filter((r) => forPeople(r, people_, q));
  // the summary – for two or more, and for "הצוות שלי" of any size (its "עריכה" lives there, 3.8.5)
  const summary = names.length >= 2 || (names.length && team?.length === names.length && team.every((n) => names.includes(n))) ? teamSummary(inScope, names) : [];
  const days = groupByDay(shown);
  const unstaffed = shown.filter((r) => !r.performers.length).length;
  const active = (gaf ? 1 : 0) + category.length + tasks.length;
  const sameAsTeam = !!team && team.length === names.length && team.every((n) => names.includes(n));
  const teamButtons = (team?.length ? 1 : 0) + (rosterGafs.length ? 1 : 0) + (names.length && !sameAsTeam && !viewing ? 1 : 0) + (names.length ? 1 : 0);
  const title =
    view === "month" || (view === "list" && range === "month")
      ? monthFmt.format(month)
      : view === "list" && range === "all"
        ? past
          ? "3 החודשים האחרונים והלאה"
          : "מהיום והלאה"
        : `${dateFmt.format(from)} – ${dateFmt.format(addDays(to, -1))}`;

  const nav = (label: string, prev: () => void, nextFn: () => void) => (
    <Stack direction="row" sx={{ alignItems: "center", justifyContent: "space-between", width: { xs: "100%", sm: "auto" } }}>
      <IconButton size="small" aria-label="הקודם" onClick={prev}>
        <ChevronRightIcon />
      </IconButton>
      <Typography sx={{ minWidth: 104, textAlign: "center", fontWeight: 600, fontSize: 14 }}>{label}</Typography>
      <IconButton size="small" aria-label="הבא" onClick={nextFn}>
        <ChevronLeftIcon />
      </IconButton>
    </Stack>
  );
  const monthNav = nav(
    monthFmt.format(month),
    () => setMonth(new Date(month.getFullYear(), month.getMonth() - 1, 1)),
    () => setMonth(new Date(month.getFullYear(), month.getMonth() + 1, 1)),
  );

  const multiPick = (label: string, all: string, options: string[], value: string[], set: (v: string[]) => void) => (
    <TextField
      select
      size="small"
      label={label}
      value={value.length ? value : [""]}
      onChange={(e) => {
        const v = e.target.value as unknown as string[];
        set(v[v.length - 1] === "" ? [] : v.filter(Boolean));
      }}
      sx={{ flex: 1, minWidth: 0 }}
      slotProps={{ select: { multiple: true, renderValue: (v) => ((v as string[]).filter(Boolean).length ? (v as string[]).filter(Boolean).join(", ") : all) } }}
    >
      <MenuItem value="">
        <Checkbox size="small" checked={!value.length} sx={{ p: 0.5, ml: 1 }} />
        {all}
      </MenuItem>
      {options.map((o) => (
        <MenuItem key={o} value={o}>
          <Checkbox size="small" checked={value.includes(o)} sx={{ p: 0.5, ml: 1 }} />
          {o}
        </MenuItem>
      ))}
    </TextField>
  );

  return (
    <Marked.Provider value={{ names: people_, q }}>
    <OpenSlot.Provider value={staff ? setSlotOpen : null}>
    <Stack spacing={1.5} sx={{ maxWidth: view === "week" ? 1400 : 1100, mx: "auto", width: "100%" }}>
      <Stack direction="row" spacing={1.5} sx={{ alignItems: "center" }}>
        <Box sx={{ flex: 1 }}>
          <Typography variant="h1">לוח השיבוצים</Typography>
          <Typography variant="body2" color="text.secondary">
            {title}
            {rows && ` · ${shown.length} משימות`}
            {unstaffed > 0 && (
              <Box component="span" sx={{ color: "error.main", fontWeight: 600 }}>
                {` · ${unstaffed} לא מאוישות`}
              </Box>
            )}
          </Typography>
          {(span || callupsOnly || addedOnly) && (
            <Chip
              size="small"
              color="warning"
              sx={{ mt: 0.5 }}
              label={`${callupsOnly ? "הקפצות" : addedOnly ? "משימות שנוספו" : "משימות"}${mineOnly ? " של אנשיך" : ""}${span ? ` ${span[0].split("-").reverse().join("/")}–${span[1].split("-").reverse().join("/")}` : ""}`}
              onDelete={() => setParams({}, { replace: true })}
            />
          )}
        </Box>
        <IconButton aria-label="הדפסה" onClick={() => setPrinting(true)} sx={{ display: { sm: "none" }, "@media print": { display: "none" } }}>
          <PrintIcon />
        </IconButton>
        <Button
          variant="outlined"
          startIcon={<PrintIcon />}
          onClick={() => setPrinting(true)}
          sx={{ display: { xs: "none", sm: "inline-flex" }, "@media print": { display: "none" } }}
        >
          הדפסה
        </Button>
      </Stack>

      <Paper variant="outlined" sx={{ p: 1.25, "@media print": { display: "none" } }}>
        <Stack spacing={1.25}>
          {/* on a phone each control is a full line: the views, the range, the dates – even and centred */}
          <Stack direction="row" spacing={1} useFlexGap sx={{ alignItems: "center", flexWrap: "wrap", rowGap: 1 }}>
            <ToggleButtonGroup value={view} exclusive onChange={(_, v) => v && setView(v)} size="small" color="primary" sx={{ width: { xs: "100%", sm: "auto" }, "& .MuiToggleButton-root": { px: 1.25, py: 0.5, flex: { xs: 1, sm: "none" } } }}>
              <ToggleButton value="list" aria-label="רשימה">
                <ViewListIcon fontSize="small" sx={{ ml: 0.5 }} />
                רשימה
              </ToggleButton>
              <ToggleButton value="month" aria-label="חודש">
                <CalendarIcon fontSize="small" sx={{ ml: 0.5 }} />
                חודש
              </ToggleButton>
              <ToggleButton value="week" aria-label="שבוע">
                <ViewWeekIcon fontSize="small" sx={{ ml: 0.5 }} />
                שבוע
              </ToggleButton>
            </ToggleButtonGroup>
            {view === "list" && (
              <ToggleButtonGroup value={range} exclusive onChange={(_, v) => v && setRange(v)} size="small" sx={{ width: { xs: "100%", sm: "auto" }, "& .MuiToggleButton-root": { px: 1.25, py: 0.5, flex: { xs: 1, sm: "none" } } }}>
                <ToggleButton value="all">הכול</ToggleButton>
                <ToggleButton value="week">השבוע</ToggleButton>
                <ToggleButton value="next">הבא</ToggleButton>
                <ToggleButton value="weekend">סופ"ש</ToggleButton>
                <ToggleButton value="month">חודש</ToggleButton>
              </ToggleButtonGroup>
            )}
            {(view === "month" || (view === "list" && range === "month")) && monthNav}
            {view === "week" &&
              nav(
                `${dateFmt.format(sunday)} – ${dateFmt.format(addDays(sunday, 6))}`,
                () => setSunday(addDays(sunday, -7)),
                () => setSunday(addDays(sunday, 7)),
              )}
          </Stack>
          {view === "list" && range === "all" && (
            <Box
              component="label"
              sx={{ display: "flex", alignItems: "center", gap: 0.5, fontSize: 13, color: "text.secondary", cursor: "pointer", mt: -0.5 }}
            >
              <Switch size="small" checked={past} onChange={(e) => patch({ past: e.target.checked ? "1" : null })} />
              כולל 3 החודשים האחרונים
            </Box>
          )}
          <Stack direction="row" spacing={1} sx={{ alignItems: "center" }}>
            {/* several people (3.5.0): each picked name a tag; what is typed also searches, as before */}
            <Autocomplete
              multiple
              freeSolo
              size="small"
              fullWidth
              options={nameOptions}
              value={names}
              inputValue={query}
              onInputChange={(_, v, reason) => reason !== "reset" && setQuery(v)}
              onChange={(_, v) => {
                setNames(v as string[]);
                setQuery("");
                setFocus(null);
              }}
              filterSelectedOptions
              // one tag (or the team as one tag): the field stays one line, like the buttons beside it
              sx={{ minWidth: 0, "& .MuiAutocomplete-inputRoot": { flexWrap: "nowrap" } }}
                            renderValue={(value, getItemProps) =>
                sameAsTeam ? (
                  <Chip size="small" color="info" icon={<GroupsIcon />} label={`הצוות שלי · ${value.length}`} onDelete={() => setNames([])} />
                ) : value.length > 1 ? (
                  // many names: one tag, so the field stays one line (the names are in the summary below)
                  <Chip size="small" icon={<GroupsIcon />} label={`${value.length} נבחרו`} onDelete={() => setNames([])} />
                ) : (
                  value.map((n, i) => {
                    const { key, ...rest } = getItemProps({ index: i });
                    return <Chip key={key} size="small" label={n} {...rest} />;
                  })
                )
              }
              renderInput={(p) => (
                <TextField
                  {...p}
                  placeholder={names.length ? "" : "חיפוש שם – אפשר כמה"}
                  slotProps={{
                    ...p.slotProps,
                    input: {
                      ...p.slotProps.input,
                      startAdornment: (
                        <>
                          <InputAdornment position="start">
                            <SearchIcon fontSize="small" />
                          </InputAdornment>
                          {(p.slotProps.input as { startAdornment?: React.ReactNode }).startAdornment}
                        </>
                      ),
                    },
                  }}
                />
              )}
            />
            <CalendarExport query={names.length === 1 ? names[0] : query} />
            <IconButton aria-label="סינון" aria-expanded={filters} onClick={() => setFilters(!filters)} color={active ? "primary" : "default"} sx={{ flexShrink: 0 }}>
              <Badge badgeContent={active} color="primary">
                <TuneIcon />
              </Badge>
            </IconButton>
          </Stack>
          {/* "הצוות שלי" (3.5.0): the names this user keeps, one tap away, from any device */}
          <Box
            sx={{
              display: "grid",
              // equal buttons: one row of up to three, two rows of two when there are four
              ...(teamButtons > 3
                ? { gridTemplateColumns: "repeat(2, minmax(0, 1fr))" }
                : { gridAutoFlow: "column", gridAutoColumns: "minmax(0, 1fr)" }),
              gap: 1,
              "& > .MuiChip-root": { height: 36, borderRadius: 2, fontSize: 13, px: 0.5 },
            }}
          >
            {!!team?.length && (
              <Chip
                size="small"
                variant={sameAsTeam ? "filled" : "outlined"}
                color="info"
                label={`הצוות שלי (${team.length})`}
                onClick={() => {
                  setNames(team);
                  setFocus(null);
                }}
              />
            )}
            {/* "צפייה כעובד" is display only (3.5.9): his team is shown, never saved over */}
            {names.length > 0 && !sameAsTeam && !viewing && (
              <Chip size="small" variant="outlined" label={team?.length ? "עדכן צוות" : "שמור כצוות שלי"} onClick={saveTeam} />
            )}
            {rosterGafs.length > 0 && (
              <Chip
                size="small"
                variant="outlined"
                label="כל המסגרת"
                onClick={(e) => (rosterGafs.length === 1 ? pickGaf(rosterGafs[0]) : setGafMenu(e.currentTarget))}
              />
            )}
            {names.length > 0 && <Chip size="small" variant="outlined" label="נקה" onClick={() => (setNames([]), setFocus(null))} />}
            {!team?.length && !names.length && !viewing && (
              <Typography variant="caption" color="text.secondary" sx={{ alignSelf: "center", gridColumn: rosterGafs.length ? "span 2" : undefined }}>
                בחר כמה אנשים ושמור אותם כ"הצוות שלי"
              </Typography>
            )}
          </Box>
          <Menu anchorEl={gafMenu} open={!!gafMenu} onClose={() => setGafMenu(null)}>
              {rosterGafs.map((g) => (
                <MenuItem key={g} onClick={() => pickGaf(g)}>
                  {g} ({roster.filter((x) => x.gaf === g).length})
                </MenuItem>
              ))}
            </Menu>
          {teamMsg && (
            <Alert severity={teamMsg.startsWith("לא") ? "error" : "success"} onClose={() => setTeamMsg(null)} sx={{ py: 0 }}>
              {teamMsg}
            </Alert>
          )}
          <Collapse in={filters} unmountOnExit>
            <Stack direction={{ xs: "column", sm: "row" }} spacing={1.25}>
              {multiPick("משימה", "כל המשימות", taskNames, tasks, setTasks)}
              {multiPick("סוג", "כל הסוגים", categories, category, setCategory)}
              <TextField select size="small" label="מסגרת" value={gaf} onChange={(e) => setGaf(e.target.value)} sx={{ flex: 1 }}>
                <MenuItem value="">כל המסגרות</MenuItem>
                {gafim.map((g) => (
                  <MenuItem key={g} value={g}>
                    {g}
                  </MenuItem>
                ))}
              </TextField>
            </Stack>
          </Collapse>
        </Stack>
      </Paper>

      {editingTeam && team && (
        <TeamEditor
          team={team}
          options={nameOptions}
          onClose={() => setEditingTeam(false)}
          onSave={async (next) => {
            await api!.saveMyTeam(next);
            setTeam(next);
            setNames(next);
            setFocus(null);
            setTeamMsg(next.length ? `נשמר: ${next.length} אנשים ב"הצוות שלי"` : "הצוות נמחק");
          }}
        />
      )}
      {summary.length > 0 && rows && (
        <Paper variant="outlined" sx={{ p: 1.25, "@media print": { display: "none" } }}>
          <Stack direction="row" sx={{ justifyContent: "space-between", alignItems: "baseline", mb: 0.5 }}>
            <Stack direction="row" sx={{ alignItems: "center", gap: 0.5 }}>
              <Typography sx={{ fontWeight: 700, fontSize: 14 }}>
                {sameAsTeam ? "הצוות שלי" : "הנבחרים"} – {summary.length}
              </Typography>
              {sameAsTeam && !viewing && (
                <Button size="small" startIcon={<EditIcon sx={{ fontSize: 16 }} />} onClick={() => setEditingTeam(true)} sx={{ py: 0, whiteSpace: "nowrap", flexShrink: 0 }}>
                  עריכה
                </Button>
              )}
            </Stack>
            <Typography variant="caption" color="text.secondary">
              {focus ? "לחיצה נוספת – כולם" : "לחיצה על שם – רק הוא"}
            </Typography>
          </Stack>
          <Stack divider={<Box sx={{ borderTop: 1, borderColor: "divider" }} />}>
            {summary.map((l) => (
              <Box
                key={l.name}
                role="button"
                tabIndex={0}
                onClick={() => setFocus(focus === l.name ? null : l.name)}
                onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && (e.preventDefault(), setFocus(focus === l.name ? null : l.name))}
                sx={{
                  display: "grid",
                  gridTemplateColumns: "minmax(0, 1.2fr) auto minmax(0, 1.6fr)",
                  gap: 1,
                  py: 0.6,
                  px: 0.5,
                  cursor: "pointer",
                  borderRadius: 1,
                  fontSize: 13,
                  bgcolor: focus === l.name ? "action.selected" : undefined,
                  color: l.duties + l.reserves === 0 ? "warning.main" : undefined,
                }}
              >
                <Typography noWrap sx={{ fontSize: 13, fontWeight: 600 }}>
                  {l.name}
                </Typography>
                <Typography sx={{ fontSize: 13, whiteSpace: "nowrap" }}>
                  {l.duties + l.reserves === 0 ? "—" : `${l.duties} ${l.duties === 1 ? "משימה" : "משימות"}`}
                  {l.reserves ? ` · ${l.reserves} ע׳` : ""}
                </Typography>
                <Typography noWrap sx={{ fontSize: 13, color: l.next ? "text.secondary" : undefined }}>
                  {l.duties + l.reserves === 0 ? "אין משימות בטווח" : l.next ? `${dayLabel(l.next.starts_at)} · ${l.next.task_name}` : "—"}
                </Typography>
              </Box>
            ))}
          </Stack>
        </Paper>
      )}
      {error && <Alert severity="error">{error}</Alert>}
      {!rows && !error && (
        <Box sx={{ display: "grid", placeItems: "center", py: 6 }}>
          <CircularProgress />
        </Box>
      )}
      {rows && shown.length === 0 && (
        <Alert
          severity="info"
          action={
            !rows.length && next ? (
              <Button color="inherit" size="small" onClick={() => jumpTo(next)}>
                מעבר ל{monthFmt.format(new Date(next))}
              </Button>
            ) : undefined
          }
        >
          {rows.length
            ? "אין משימות שמתאימות לחיפוש או לסינון."
            : next
              ? `אין משימות מפורסמות בטווח הזה. הלוח המפורסם הבא מתחיל ב-${dayLabel(next)}.`
              : "אין משימות מפורסמות בטווח הזה."}
        </Alert>
      )}

      {rows && view === "month" && (rows.length > 0 || !next) && <MonthView key={month.toISOString()} month={month} rows={shown} query={q} />}
      {rows && view === "week" && <WeekView sunday={sunday} rows={shown} query={q} />}
      {view === "list" && days.map(([day, items]) => <DayBlock key={day} day={day} items={items} query={q} holiday={holidays.get(day)} />)}
    </Stack>
      {printing && (
        <PrintDialog
          api={api!}
          month={view === "month" || (view === "list" && range === "month") ? month : monthStartOf(view === "week" ? sunday : from)}
          onClose={() => setPrinting(false)}
          onPrintScreen={() => setTimeout(() => window.print(), 300)}
        />
      )}
      {slotOpen && (
        <SlotActionsDialog
          slotId={slotOpen}
          onClose={() => setSlotOpen(null)}
          onChanged={() => setVersion((v) => v + 1)}
        />
      )}
    </OpenSlot.Provider>
    </Marked.Provider>
  );
}
