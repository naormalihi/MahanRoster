import { MyNextDuty } from "../components/MyNextDuty";
import { FrameRotaStatusLine } from "../components/FrameRotaCard";
import BoltIcon from "@mui/icons-material/BoltOutlined";
import CareerIcon from "@mui/icons-material/EastOutlined";
import ApprovedIcon from "@mui/icons-material/TaskAltOutlined";
import NewIcon from "@mui/icons-material/PersonAddAltOutlined";
import RangeIcon from "@mui/icons-material/GpsFixedOutlined";
import SwapIcon from "@mui/icons-material/SwapHoriz";
import AddedIcon from "@mui/icons-material/PlaylistAddOutlined";
import UnackedIcon from "@mui/icons-material/VisibilityOffOutlined";
import { UnackedByPerson } from "../components/UnackedByPerson";
import { SwapLogCard } from "../components/SwapDialog";
import { alpha, useTheme } from "@mui/material/styles";
import {
  Alert,
  Box,
  Button,
  Chip,
  CircularProgress,
  Dialog,
  DialogContent,
  DialogTitle,
  Paper,
  Stack,
  Typography,
} from "@mui/material";
import { useEffect, useState, type ReactNode } from "react";
import { Link as RouterLink, useNavigate } from "react-router-dom";
import { myGafNames, saveDashboardSet } from "../lib/dashboardSet";
import type { BoardRow } from "../lib/api";
import { useAuth } from "../lib/auth";
import { cycleSpan, stageLabel, type CycleStatus } from "../lib/cycles";
import {
  ACTION_LABEL,
  collapseRepeats,
  ENTITY_LABEL,
  perSoldier,
  type UnitDashboard,
  type UnitKpis,
} from "../lib/dashboard";
import { FeedbackInbox } from "../components/FeedbackInbox";
import { IconBadge } from "../components/IconBadge";
import { dayLabel, spanLabel, upcomingWeekend } from "../lib/dates";
import { useLiveTick } from "../lib/live";

const fmt = (d: string) => d.slice(0, 10).split("-").reverse().join("/");
const POP: Record<string, string> = { mandatory: "חובה", career: "קבע" };

type Tone = "info" | "secondary" | "success" | "error" | "warning";

/**
 * A managers' tile: icon, a big number, a line. `open` shows exactly what the number counts, and
 * `noteOpen` what the line under it counts (2.70).
 */
function Kpi(props: {
  title: string;
  value: ReactNode;
  note?: ReactNode;
  noteTone?: Tone;
  icon: ReactNode;
  tone: Tone;
  open?: () => void;
  noteOpen?: () => void;
  alert?: boolean;
}) {
  const t = useTheme();
  const c = t.palette[props.tone].main;
  return (
    <Paper
      variant="outlined"
      {...(props.open ? clickable(props.open) : {})}
      sx={{
        p: 1.75,
        borderRadius: 3,
        display: "flex",
        flexDirection: "column",
        gap: 0.5,
        minHeight: 128,
        textDecoration: "none",
        color: "inherit",
        borderColor: props.alert ? alpha(t.palette.error.main, 0.5) : undefined,
        cursor: props.open ? "pointer" : undefined,
        "&:hover": props.open ? { borderColor: c } : undefined,
      }}
    >
      <IconBadge icon={props.icon} tone={props.tone} />
      <Typography variant="body2" color="text.secondary">
        {props.title}
      </Typography>
      <Typography
        sx={{
          fontSize: 32,
          fontWeight: 800,
          lineHeight: 1.1,
          color: props.alert ? "error.main" : undefined,
        }}
      >
        {props.value}
      </Typography>
      {props.note && (
        <Typography
          variant="caption"
          {...(props.noteOpen ? clickable(props.noteOpen, true) : {})}
          sx={{
            color: props.noteTone ? `${props.noteTone}.main` : "text.secondary",
            ...(props.noteOpen
              ? {
                  textDecoration: "underline",
                  textUnderlineOffset: 3,
                  cursor: "pointer",
                  alignSelf: "flex-start",
                }
              : {}),
          }}
        >
          {props.note}
        </Typography>
      )}
    </Paper>
  );
}

/** A click (and Enter) that opens something; `inner` – inside a clickable tile, without opening it too. */
function clickable(open: () => void, inner = false) {
  return {
    role: "link",
    tabIndex: 0,
    onClick: (e: React.MouseEvent) => {
      if (inner) e.stopPropagation();
      open();
    },
    onKeyDown: (e: React.KeyboardEvent) => {
      if (e.key !== "Enter") return;
      if (inner) e.stopPropagation();
      open();
    },
  };
}

/** The workforce: active, the חובה / קבע split, and how many have their own account. */
function Workforce({
  k,
  d,
  show,
}: {
  k: UnitKpis;
  d: UnitDashboard;
  show: (key: string, label: string) => void;
}) {
  const t = useTheme();
  const pct = d.accounts.soldiers
    ? Math.round((d.accounts.with_account / d.accounts.soldiers) * 100)
    : 0;
  return (
    <Paper
      variant="outlined"
      {...clickable(() => show("active", "עובדים פעילים"))}
      sx={{
        p: 2,
        borderRadius: 3,
        color: "inherit",
        display: "block",
        cursor: "pointer",
      }}
    >
      <Stack
        direction="row"
        sx={{ justifyContent: "space-between", alignItems: "flex-end" }}
      >
        <Box>
          <Typography variant="body2" color="text.secondary">
            עובדים פעילים
          </Typography>
          <Typography sx={{ fontSize: 44, fontWeight: 800, lineHeight: 1 }}>
            {k.active}
          </Typography>
        </Box>
        <Box
          sx={{ textAlign: "left", cursor: "pointer" }}
          {...clickable(() => show("with_account", "עם חשבון אישי"), true)}
        >
          <Typography
            variant="body2"
            color="text.secondary"
            sx={{ textDecoration: "underline", textUnderlineOffset: 3 }}
          >
            עם חשבון אישי
          </Typography>
          <Typography sx={{ fontSize: 20, fontWeight: 700 }}>
            {d.accounts.with_account}{" "}
            <Typography component="span" variant="body2" color="text.secondary">
              · {pct}%
            </Typography>
          </Typography>
        </Box>
      </Stack>
      <Stack direction="row" sx={{ mt: 1.5, gap: 1, flexWrap: "wrap" }}>
        <Box
          sx={{
            flex: 1,
            minWidth: 120,
            bgcolor: "action.hover",
            borderRadius: 2,
            px: 1.5,
            py: 1,
          }}
        >
          <Typography variant="body2" color="text.secondary">
            פעילים · 7 ימים
          </Typography>
          <Typography sx={{ fontSize: 22, fontWeight: 800 }}>
            {k.users_7d}
            <Typography component="span" variant="body2" color="text.secondary">
              {" "}
              / {k.users}
            </Typography>
          </Typography>
        </Box>
        <Box
          {...clickable(() => show("online", "מחוברים עכשיו"), true)}
          sx={{
            flex: 1,
            minWidth: 120,
            bgcolor: "action.hover",
            borderRadius: 2,
            px: 1.5,
            py: 1,
            cursor: "pointer",
          }}
        >
          <Stack direction="row" sx={{ alignItems: "center", gap: 0.75 }}>
            <Box
              sx={{
                width: 8,
                height: 8,
                borderRadius: "50%",
                bgcolor: (k.users_online ?? 0) > 0 ? "success.main" : "text.disabled",
                boxShadow: (k.users_online ?? 0) > 0 ? (th) => `0 0 0 3px ${alpha(th.palette.success.main, 0.25)}` : "none",
              }}
            />
            <Typography variant="body2" color="text.secondary">
              מחוברים עכשיו
            </Typography>
          </Stack>
          <Typography sx={{ fontSize: 22, fontWeight: 800 }}>
            {k.users_online ?? 0}
            <Typography component="span" variant="body2" color="text.secondary">
              {" "}
              / {k.users}
            </Typography>
          </Typography>
        </Box>
      </Stack>
      <Box
        role="img"
        aria-label={`חובה ${k.mandatory}, קבע ${k.career}`}
        sx={{
          display: "flex",
          gap: "2px",
          height: 12,
          borderRadius: 99,
          overflow: "hidden",
          mt: 1.5,
        }}
      >
        <Box
          sx={{ flex: k.mandatory || 0.0001, bgcolor: t.palette.info.main }}
        />
        <Box
          sx={{ flex: k.career || 0.0001, bgcolor: t.palette.secondary.main }}
        />
      </Box>
      <Stack direction="row" spacing={2.5} sx={{ mt: 1 }}>
        {[
          ["חובה", k.mandatory, t.palette.info.main, "mandatory"],
          ["קבע", k.career, t.palette.secondary.main, "career"],
        ].map(([l, n, col, key]) => (
          <Stack
            key={l as string}
            direction="row"
            spacing={0.75}
            sx={{ alignItems: "center", cursor: "pointer" }}
            {...clickable(() => show(key as string, l as string), true)}
          >
            <Box
              sx={{
                width: 10,
                height: 10,
                borderRadius: 0.75,
                bgcolor: col as string,
              }}
            />
            <Typography variant="body2">
              {l} <b>{n}</b>
            </Typography>
          </Stack>
        ))}
      </Stack>
    </Paper>
  );
}

function Card({ title, children }: { title: string; children: ReactNode }) {
  return (
    <Paper
      variant="outlined"
      sx={{ p: 2, minWidth: 0, height: "100%", boxSizing: "border-box" }}
    >
      <Typography variant="h3" sx={{ mb: 1 }}>
        {title}
      </Typography>
      {children}
    </Paper>
  );
}

/**
 * The unit commander's dashboard (version 2.0, stage 2.6), read only: the cycle at a glance,
 * the coming weekend, the load by population and by gaf, open requests, and every change
 * אחראי השיבוצים made to the rules in the last month.
 */
/** Points with one decimal, without a "-0.0". */
const pts = (x: number | string) =>
  (Math.abs(Number(x)) < 0.05 ? 0 : Number(x)).toFixed(1);

/**
 * "העומס לפי אוכלוסייה" (3.5.11): a card per population instead of a table – the mean big, the range
 * as a bar (the mean marked on it, one scale for both), and "בלי משימה" as a tag that opens them.
 */
function PopulationLoad({ rows, show }: { rows: UnitDashboard["by_population"]; show: (key: string, title: string) => void }) {
  const t = useTheme();
  const top = Math.max(1, ...rows.map((p) => p.max));
  const pct = (v: number) => `${Math.max(0, Math.min(100, (v / top) * 100))}%`;
  return (
    <Stack spacing={1.25}>
      {[...rows].sort((a, b) => (a.population === "mandatory" ? -1 : 0) - (b.population === "mandatory" ? -1 : 0)).map((p) => {
        const name = POP[p.population] ?? p.population;
        const color = p.population === "mandatory" ? t.palette.info.main : t.palette.warning.main;
        return (
          <Box
            key={p.population}
            {...clickable(() => show(`pop:${p.population}`, `${name} במחזור`))}
            sx={{
              p: 1.5,
              borderRadius: 2.5,
              bgcolor: alpha(color, 0.08),
              border: 1,
              borderColor: alpha(color, 0.25),
              cursor: "pointer",
              "&:hover": { borderColor: color },
            }}
          >
            <Stack direction="row" sx={{ alignItems: "center", gap: 1 }}>
              <Box sx={{ width: 10, height: 10, borderRadius: "50%", bgcolor: color, flexShrink: 0 }} />
              <Typography sx={{ fontWeight: 700 }}>{name}</Typography>
              <Typography variant="body2" color="text.secondary">
                {p.soldiers} עובדים
              </Typography>
              <Box sx={{ flex: 1 }} />
              {p.without > 0 && (
                <Chip
                  size="small"
                  variant="outlined"
                  label={`${p.without} בלי משימה`}
                  onClick={(e) => {
                    e.stopPropagation();
                    show(`pop0:${p.population}`, `${name} בלי משימה`);
                  }}
                />
              )}
            </Stack>
            <Stack direction="row" sx={{ alignItems: "baseline", gap: 0.75, mt: 0.75 }}>
              <Typography sx={{ fontSize: 28, fontWeight: 800, lineHeight: 1 }}>{pts(p.mean)}</Typography>
              <Typography variant="body2" color="text.secondary">
                נק׳ בממוצע לעובד
              </Typography>
            </Stack>
            <Box sx={{ position: "relative", height: 8, borderRadius: 4, bgcolor: "action.hover", mt: 1.25 }}>
              <Box
                sx={{
                  position: "absolute",
                  top: 0,
                  bottom: 0,
                  insetInlineStart: pct(p.min),
                  width: `calc(${pct(p.max)} - ${pct(p.min)})`,
                  minWidth: 4,
                  borderRadius: 4,
                  bgcolor: alpha(color, 0.45),
                }}
              />
              <Box
                sx={{
                  position: "absolute",
                  top: -3,
                  bottom: -3,
                  width: 3,
                  borderRadius: 2,
                  insetInlineStart: `calc(${pct(p.mean)} - 1.5px)`,
                  bgcolor: color,
                }}
              />
            </Box>
            <Stack direction="row" sx={{ justifyContent: "space-between", mt: 0.5 }}>
              <Typography variant="caption" color="text.secondary">
                הנמוך {pts(p.min)}
              </Typography>
              <Typography variant="caption" color="text.secondary">
                הגבוה {pts(p.max)}
              </Typography>
            </Stack>
          </Box>
        );
      })}
    </Stack>
  );
}

export function DashboardPage({ mine = false }: { mine?: boolean } = {}) {
  const live = useLiveTick();
  const { api } = useAuth();
  const navigate = useNavigate();
  // "/dashboard?swaps=1" (the notice of a swap to approve) opens the swaps window
  const [swapsOpen, setSwapsOpen] = useState(() => new URLSearchParams(window.location.search).has("swaps"));
  const [unackedOpen, setUnackedOpen] = useState(false);
  // a number opens exactly the people it counts (the server's list) in כוח אדם
  const show = (key: string, label: string) =>
    void api!
      .dashboardIds(key, mine)
      .then((ids) => {
        saveDashboardSet({ label, ids });
        navigate("/soldiers?set=1");
      })
      .catch((e) => setError((e as Error).message));
  // the exemptions of the tiles' cycle, as אילוצים › פטורים shows them (a gaf commander: of his people)
  const exemptionsOf = (q: string) => {
    if (!k?.cycle) return;
    const go = () =>
      navigate(
        `/cycle/constraints?tab=exemptions&cycle=${k.cycle!.id}&${q}${mine ? "&set=1" : ""}`,
      );
    if (!mine) return go();
    void api!
      .dashboardIds("all", true)
      .then((ids) => {
        saveDashboardSet({ label: "אנשי המסגרת שלי", ids });
        go();
      })
      .catch((e) => setError((e as Error).message));
  };
  // "נתוני המסגרת": the frameworks he commands, by name
  const [myGafs, setMyGafs] = useState<string[]>([]);
  useEffect(() => {
    if (mine) myGafNames(api!).then(setMyGafs, () => setMyGafs([]));
  }, [api, mine]);
  const [d, setD] = useState<UnitDashboard | null>(null);
  const [k, setK] = useState<UnitKpis | null>(null);
  const [weekend, setWeekend] = useState<BoardRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [allChanges, setAllChanges] = useState(false);

  useEffect(() => {
    api!
      .unitDashboard(mine)
      .then(setD)
      .catch((e) => setError((e as Error).message));
    api!
      .unitKpis(mine)
      .then(setK)
      .catch(() => setK(null));
    const [from, to] = upcomingWeekend();
    api!
      .board(from.toISOString(), to.toISOString())
      .then(setWeekend)
      .catch(() => setWeekend([]));
  }, [api, live, mine]);
  // "מחוברים עכשיו" moves without a data change: the numbers again every minute, while the screen is shown
  useEffect(() => {
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible")
        api!
          .unitKpis(mine)
          .then(setK)
          .catch(() => undefined);
    }, 60_000);
    return () => window.clearInterval(timer);
  }, [api, mine]);

  if (error) return <Alert severity="error">{error}</Alert>;
  if (!d)
    return (
      <Box sx={{ display: "grid", placeItems: "center", py: 6 }}>
        <CircularProgress />
      </Box>
    );
  const maxLoad = Math.max(0.01, ...d.by_gaf.map(perSoldier));
  // a gaf commander's weekend: duties his people are in (performing or in reserve)
  const weekendShown = !weekend
    ? null
    : mine
      ? weekend.filter((r) =>
          [
            ...(r.performer_gafim ?? r.gafim ?? []),
            ...(r.reserve_gafim ?? []),
          ].some((g) => myGafs.includes(g)),
        )
      : weekend;
  const changes = collapseRepeats(d.settings_changes);

  return (
    <Stack spacing={2}>
      <Box sx={{ position: "relative" }}>
        <Button
          component={RouterLink}
          to="/scoring"
          size="small"
          sx={{ float: "inline-end" }}
        >
          איך מחושב הניקוד?
        </Button>
        <Typography variant="h1">
          {mine ? "נתוני המסגרת" : "נתוני היחידה"}
        </Typography>
        {mine && myGafs.length > 0 && (
          <Typography variant="body2" sx={{ fontWeight: 600 }}>
            {myGafs.join(" · ")}
          </Typography>
        )}
        {/* one short line (3.5.8): the name carries the year, the dates without it, the stage as a tag */}
        <Stack direction="row" sx={{ alignItems: "center", gap: 1, flexWrap: "wrap", mt: 0.25 }}>
          <Typography variant="body2" color="text.secondary">
            {d.cycle ? cycleSpan(d.cycle) : "עוד אין מחזור שפורסם"}
          </Typography>
          {d.cycle && <Chip size="small" color="success" variant="outlined" label="פורסם" sx={{ height: 22 }} />}
        </Stack>
        {d.planning && (
          <Typography variant="body2" color="text.secondary">
            הבא: {d.planning.name} · {stageLabel(d.planning.status as CycleStatus)}
          </Typography>
        )}
      </Box>
      <MyNextDuty />
      {!mine && <FrameRotaStatusLine />}

      {k && <Workforce k={k} d={d} show={show} />}
      {k?.cycle && (
        <Typography variant="body2" color="text.secondary" sx={{ mb: -1 }}>
          במחזור {k.cycle.name}
          {k.cycle.published ? "" : " (בתכנון)"}
        </Typography>
      )}
      <Box
        sx={{
          display: "grid",
          gap: 1.5,
          gridTemplateColumns: { xs: "1fr 1fr", md: "repeat(3, 1fr)" },
        }}
      >
        {k && (
          <>
            <Kpi
              title="חדשים במחזור"
              value={k.new_in_cycle ?? "—"}
              note={
                k.in_training
                  ? `${k.in_training} עדיין בהכשרה`
                  : "אף אחד לא בהכשרה"
              }
              icon={<NewIcon />}
              tone="info"
              open={
                k.new_in_cycle
                  ? () => show("new_in_cycle", "חדשים במחזור")
                  : undefined
              }
              noteOpen={
                k.in_training ? () => show("in_training", "בהכשרה") : undefined
              }
            />
            <Kpi
              title="נכנסים לקבע במחזור"
              value={k.to_career ?? "—"}
              note="ניקוד מעבר אוטומטי"
              icon={<CareerIcon />}
              tone="secondary"
              open={
                k.to_career
                  ? () => show("to_career", "נכנסים לקבע במחזור")
                  : undefined
              }
            />
            <Kpi
              title="פטורים מאושרים"
              value={k.exemptions_approved ?? "—"}
              // the pending requests live here since 3.5.10 (their own tile gave way to "לא אישרו קריאה")
              note={
                [
                  k.exemptions_pending ? `${k.exemptions_pending} ממתינים` : "אין ממתינים",
                  k.exemptions_urgent ? `${k.exemptions_urgent} דחופים` : null,
                  k.absences_pending ? `${k.absences_pending} היעדרויות ממתינות` : null,
                ]
                  .filter(Boolean)
                  .join(" · ")
              }
              noteTone={k.exemptions_urgent ? "warning" : k.exemptions_pending || k.absences_pending ? "warning" : undefined}
              icon={<ApprovedIcon />}
              tone="success"
              open={k.cycle ? () => exemptionsOf("status=approved") : undefined}
              noteOpen={
                k.exemptions_urgent
                  ? () => exemptionsOf("status=pending&urgent=1")
                  : k.exemptions_pending
                    ? () => exemptionsOf("status=pending")
                    : k.absences_pending && k.cycle
                      ? () => navigate(`/cycle/constraints?tab=absences&cycle=${k.cycle!.id}`)
                      : undefined
              }
            />
            <Kpi
              title="מטווח פג תוקף"
              value={k.range_expired}
              note={
                k.range_soon
                  ? `ועוד ${k.range_soon} יפוגו ב-30 יום`
                  : "אף אחד לא יפוג ב-30 יום"
              }
              icon={<RangeIcon />}
              tone="error"
              alert={k.range_expired > 0}
              open={
                k.range_expired
                  ? () => show("range_expired", "מטווח פג תוקף")
                  : undefined
              }
              noteOpen={
                k.range_soon
                  ? () => show("range_soon", "מטווח יפוג ב-30 יום")
                  : undefined
              }
            />
            <Kpi
              title="הקפצות במחזור"
              value={(k.callups_reserve ?? 0) + (k.callups_special ?? 0)}
              note={
                k.cycle?.published
                  ? `${k.callups_reserve ?? 0} מהעתודה · ${k.callups_special ?? 0} מיוחדות`
                  : "נספרות אחרי הפרסום"
              }
              icon={<BoltIcon />}
              tone="warning"
              open={
                k.cycle &&
                (k.callups_reserve ?? 0) + (k.callups_special ?? 0) > 0
                  ? () =>
                      navigate(
                        `/board?from=${k.cycle!.start_date}&to=${k.cycle!.end_date}&callups=1${mine ? "&mine=1" : ""}`,
                      )
                  : undefined
              }
            />
            <Kpi
              title="החלפות במחזור"
              value={k.swaps ?? 0}
              note={
                // 3.11.0: waiting for approval first; 3.9.0: then tries that did not end in a request
                k.swaps_waiting
                  ? `${k.swaps_waiting} ממתינות לאישור${k.swap_tries ? ` · ${k.swap_tries} לא הצליחו` : ""}`
                  : k.swap_tries
                    ? `${k.swap_tries} לא הצליחו · ${k.swaps_open ?? 0} פתוחות`
                    : `${k.swaps_open ?? 0} פתוחות · ${k.swaps_closed ?? 0} נדחו או בוטלו`
              }
              noteTone={k.swaps_waiting || k.swap_tries ? "warning" : undefined}
              icon={<SwapIcon />}
              tone="info"
              open={() => setSwapsOpen(true)}
            />
            <Kpi
              title="נוספו אחרי הפרסום"
              value={k.added ?? 0}
              note={
                k.cycle?.published
                  ? `${k.added_surprise ?? 0} הקפצה · ${k.added_special ?? 0} מיוחדות`
                  : "נספרות אחרי הפרסום"
              }
              icon={<AddedIcon />}
              tone="secondary"
              open={
                k.cycle && (k.added ?? 0) > 0
                  ? () =>
                      navigate(
                        `/board?from=${k.cycle!.start_date}&to=${k.cycle!.end_date}&added=1${mine ? "&mine=1" : ""}`,
                      )
                  : undefined
              }
            />
            <Kpi
              title="לא אישרו קריאה"
              value={k.cycle?.published ? (k.unacked ?? 0) : "—"}
              note={
                k.cycle?.published
                  ? [
                      `${k.unacked_soldiers ?? 0} עובדים`,
                      k.unacked_72h ? `${k.unacked_72h} ב-72 שעות` : null,
                      k.unacked_reserves ? `ועוד ${k.unacked_reserves} עתודות` : null,
                    ]
                      .filter(Boolean)
                      .join(" · ")
                  : "נספר אחרי הפרסום"
              }
              noteTone={k.unacked_72h ? "error" : undefined}
              icon={<UnackedIcon />}
              tone="warning"
              open={k.cycle?.published && (k.unacked ?? 0) + (k.unacked_reserves ?? 0) > 0 ? () => setUnackedOpen(true) : undefined}
            />
          </>
        )}
      </Box>
      <Dialog open={unackedOpen} onClose={() => setUnackedOpen(false)} fullWidth maxWidth="sm">
        <DialogTitle>
          לא אישרו קריאה · {k?.unacked_soldiers ?? 0} עובדים
          <Typography variant="body2" color="text.secondary">
            משימות עתידיות במחזור בלי "ראיתי" · הקרובה ביותר למעלה
          </Typography>
        </DialogTitle>
        <DialogContent sx={{ px: 2 }}>{unackedOpen && k?.cycle && <UnackedByPerson cycleId={k.cycle.id} />}</DialogContent>
      </Dialog>
      <Dialog
        open={swapsOpen}
        onClose={() => {
          setSwapsOpen(false);
          if (window.location.search.includes("swaps")) navigate(window.location.pathname, { replace: true });
          api!.unitKpis(mine).then(setK).catch(() => undefined); // a decision changes "ממתינות לאישור"
        }}
        fullWidth
        maxWidth="md"
      >
        <DialogTitle>
          החלפות{" "}
          <Typography component="span" variant="caption" color="text.secondary">
            60 הימים האחרונים
          </Typography>
        </DialogTitle>
        <DialogContent sx={{ px: 1 }}>
          {swapsOpen && <SwapLogCard cycleId={k?.cycle?.id} />}
        </DialogContent>
      </Dialog>

      {/* two by two, each pair the same height */}
      <Box
        sx={{
          display: "grid",
          gap: 2,
          gridTemplateColumns: { xs: "1fr", md: "1fr 1fr" },
          alignItems: "stretch",
        }}
      >
        <Card title="העומס לפי מסגרת">
          <Stack spacing={1}>
            {d.by_gaf.map((g) => (
              <Box
                key={g.gaf}
                {...(g.gaf_id
                  ? clickable(() => show(`gaf:${g.gaf_id}`, g.gaf))
                  : {})}
                sx={{
                  cursor: g.gaf_id ? "pointer" : undefined,
                  borderRadius: 1,
                  "&:hover": { bgcolor: "action.hover" },
                }}
              >
                <Stack direction="row" sx={{ justifyContent: "space-between" }}>
                  <Typography variant="body2" sx={{ fontWeight: 600 }}>
                    {g.gaf}
                  </Typography>
                  <Typography variant="caption" color="text.secondary">
                    {g.soldiers} עובדים · {g.duties} משימות ·{" "}
                    {perSoldier(g).toFixed(1)} נק׳ לעובד
                  </Typography>
                </Stack>
                <Box
                  sx={{
                    height: 8,
                    bgcolor: "action.hover",
                    borderRadius: 1,
                    mt: 0.5,
                  }}
                >
                  <Box
                    sx={{
                      height: 8,
                      width: `${(perSoldier(g) / maxLoad) * 100}%`,
                      bgcolor: "primary.main",
                      borderRadius: 1,
                    }}
                  />
                </Box>
              </Box>
            ))}
          </Stack>
        </Card>

        <Card title="העומס לפי אוכלוסייה">
          {d.by_population.length === 0 ? (
            <Typography variant="body2" color="text.secondary">
              אין נתונים.
            </Typography>
          ) : (
            <PopulationLoad rows={d.by_population} show={show} />
          )}
          <Typography variant="caption" color="text.secondary" sx={{ display: "block", mt: 1 }}>
            ניקוד במשימות המחזור. פירוט ההוגנות בין מי שזכאים לאותן משימות – במסך השיבוץ.
          </Typography>
        </Card>

        <Card title='הסופ"ש הקרוב'>
          {!weekendShown ? (
            <CircularProgress size={20} />
          ) : weekendShown.length === 0 ? (
            <Typography variant="body2" color="text.secondary">
              {mine
                ? 'לאנשים שלך אין משימות מפורסמות בסופ"ש הקרוב.'
                : 'אין משימות מפורסמות בסופ"ש הקרוב.'}
            </Typography>
          ) : (
            <Stack
              divider={<Box sx={{ borderTop: 1, borderColor: "divider" }} />}
            >
              {weekendShown.map((r) => (
                <Box
                  key={r.slot_id}
                  {...clickable(() =>
                    navigate(
                      `/board?view=week&day=${new Date(r.starts_at).toLocaleDateString("en-CA", { timeZone: "Asia/Jerusalem" })}`,
                    ),
                  )}
                  sx={{
                    py: 0.75,
                    cursor: "pointer",
                    borderRadius: 1,
                    "&:hover": { bgcolor: "action.hover" },
                  }}
                >
                  <Typography variant="body2" sx={{ fontWeight: 600 }}>
                    {r.task_name} ·{" "}
                    {r.performers.length ? (
                      r.performers.join(", ")
                    ) : (
                      <Chip size="small" color="error" label="לא מאויש" />
                    )}
                  </Typography>
                  <Typography variant="caption" color="text.secondary">
                    {dayLabel(r.starts_at)} ·{" "}
                    {spanLabel(r.starts_at, r.ends_at)}
                    {r.reserves.length
                      ? ` · עתודה: ${r.reserves.join(", ")}`
                      : ""}
                  </Typography>
                </Box>
              ))}
            </Stack>
          )}
        </Card>

        <Card title={mine ? "שינויים בשיבוץ של אנשיך" : "פעילות הסגל"}>
          {k?.cycle && (
            <Stack direction="row" sx={{ gap: 2, flexWrap: "wrap", mb: 1 }}>
              <Typography variant="body2">
                שינויים ידניים בשיבוץ: <b>{k.manual_changes ?? 0}</b>
              </Typography>
              <Typography variant="body2">
                החלפות בין עובדים: <b>{k.swaps ?? 0}</b>
              </Typography>
              {!mine && (
                <Typography variant="body2">
                  שינויי הגדרות בחודש: <b>{d.settings_changes.length}</b>
                </Typography>
              )}
            </Stack>
          )}
          {mine ? null : d.settings_changes.length === 0 ? (
            <Typography variant="body2" color="text.secondary">
              לא שונו הגדרות.
            </Typography>
          ) : (
            <Stack
              divider={<Box sx={{ borderTop: 1, borderColor: "divider" }} />}
            >
              {(allChanges ? changes : changes.slice(0, 10)).map((c, i) => (
                <Stack
                  key={i}
                  direction="row"
                  spacing={1}
                  sx={{ py: 0.75, alignItems: "baseline" }}
                >
                  <Typography
                    variant="caption"
                    color="text.secondary"
                    sx={{ minWidth: 44 }}
                  >
                    {fmt(c.at).slice(0, 5)}
                  </Typography>
                  <Typography variant="body2" sx={{ flex: 1 }}>
                    {ENTITY_LABEL[c.entity] ?? c.entity}
                    {c.name ? `: ${c.name}` : ""} –{" "}
                    {ACTION_LABEL[c.action] ?? c.action}
                    {c.times > 1 ? ` (×${c.times})` : ""}
                  </Typography>
                  <Typography variant="caption" color="text.secondary">
                    {c.by}
                  </Typography>
                </Stack>
              ))}
            </Stack>
          )}
          {changes.length > 10 && (
            <Button
              size="small"
              onClick={() => setAllChanges(!allChanges)}
              sx={{ mt: 0.5 }}
            >
              {allChanges ? "רק 10 האחרונים" : `הצג את כל ${changes.length}`}
            </Button>
          )}
          <Typography
            variant="caption"
            color="text.secondary"
            sx={{ display: "block" }}
          >
            {mine
              ? "שינויים ידניים של אחראי השיבוצים בשיבוץ של אנשיך, והחלפות שאושרו להם."
              : "מיומן הביקורת, שאי אפשר למחוק ממנו. שינויים זהים ברצף מוצגים פעם אחת."}
          </Typography>
        </Card>
      </Box>

      {!mine && <FeedbackInbox home />}
    </Stack>
  );
}
