import ExpandMoreIcon from "@mui/icons-material/ExpandMore";
import ScoreIcon from "@mui/icons-material/InsightsOutlined";
import { Accordion, AccordionDetails, AccordionSummary, Alert, Box, CircularProgress, Link, Stack, Typography } from "@mui/material";
import { useEffect, useState } from "react";
import { Link as RouterLink } from "react-router-dom";
import { CycleScore } from "../components/MyCycleCards";
import { IconSection } from "../components/IconBadge";
import type { MyScore } from "../lib/me";
import { useAuth } from "../lib/auth";
import { dmy, scoreCredit, scoreTotal, scoreWords, type MyCycle, type MyProfile } from "../lib/profile";
import { Row } from "./MyProfilePage";

/** The score, a bar with the average marked on it, and a sentence. */
function ScoreBar({ total, avg, label, group }: { total: number; avg: number | null; label: string; group: string }) {
  const top = Math.max(total, avg ?? 0, 1) * 1.15;
  const pct = (n: number) => `${Math.max(0, Math.min(100, (n / top) * 100))}%`;
  const words = scoreWords(total, avg);
  return (
    <Box sx={{ my: 1 }}>
      <Stack direction="row" sx={{ justifyContent: "space-between", alignItems: "flex-end", gap: 2 }}>
        <Box>
          <Typography variant="body2" color="text.secondary">
            {label}
          </Typography>
          <Typography sx={{ fontSize: 30, fontWeight: 800, lineHeight: 1.1, color: "primary.main" }}>{total.toFixed(1)}</Typography>
        </Box>
        <Box sx={{ textAlign: "end" }}>
          <Typography variant="body2" color="text.secondary">
            ממוצע: <b>{avg != null ? avg.toFixed(1) : "—"}</b>
          </Typography>
          <Typography variant="caption" color="text.secondary">
            {group}
          </Typography>
        </Box>
      </Stack>
      {avg != null && (
        <>
          <Box sx={{ position: "relative", height: 10, mt: 1.5, mb: 0.75, bgcolor: "action.selected", borderRadius: 5 }} role="img" aria-label={words ?? undefined}>
            <Box sx={{ position: "absolute", insetInlineStart: 0, top: 0, bottom: 0, width: pct(total), bgcolor: "primary.main", borderRadius: 5 }} />
            <Box sx={{ position: "absolute", insetInlineStart: pct(avg), top: -5, bottom: -5, width: 2, bgcolor: "text.primary" }} />
          </Box>
          <Stack direction="row" sx={{ justifyContent: "space-between" }}>
            <Typography variant="caption" color="text.secondary">
              פחות משימות
            </Typography>
            <Typography variant="caption" color="text.secondary">
              יותר משימות
            </Typography>
          </Stack>
          <Typography variant="body2" color="text.secondary" sx={{ mt: 1 }}>
            {words}
          </Typography>
        </>
      )}
    </Box>
  );
}

/** The points of each cycle against its group's mean – compact rows, folded. */
function ByCycle({ rows }: { rows: MyScore[] }) {
  return (
    <Accordion disableGutters elevation={0} sx={{ bgcolor: "transparent", border: 0, "&:before": { display: "none" } }}>
      <AccordionSummary expandIcon={<ExpandMoreIcon />} sx={{ px: 0 }}>
        <Typography variant="body2">הניקוד לפי מחזור ({rows.length})</Typography>
      </AccordionSummary>
      <AccordionDetails sx={{ px: 0, pt: 0 }}>
        {rows.map((r) => (
          <Row
            key={r.cycle_id}
            label={r.cycle_name}
            value={`${r.points.toFixed(1)} נק׳ ב-${r.duties} משימות${r.credit ? ` · זיכוי ${Number(r.credit).toFixed(1)}` : ""}`}
            sub={r.group_mean != null ? `ממוצע ${r.group_mean.toFixed(1)}${r.group_label ? ` · ${r.group_label}` : ""} · ${r.group_size} עובדים` : undefined}
          />
        ))}
      </AccordionDetails>
    </Accordion>
  );
}

/**
 * "הניקוד שלי" (3.0) – is it fair? After the board is published: the cycle in four tiles and against
 * the group; always: the score against the group's mean, where it comes from, and by cycle.
 */
export function MyScorePage() {
  const { api } = useAuth();
  const [p, setP] = useState<MyProfile | null | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  const [cycles, setCycles] = useState<MyScore[]>([]);
  const [mine, setMine] = useState<MyCycle | null>(null);
  useEffect(() => {
    api!
      .myProfile()
      .then(setP)
      .catch((e) => setError((e as Error).message));
    api!.myScores().then(setCycles, () => setCycles([]));
    api!.myCycle().then(setMine, () => setMine(null));
  }, [api]);

  if (error) return <Alert severity="error">{error}</Alert>;
  if (p === undefined) return <CircularProgress />;
  if (p === null) return <Alert severity="info">החשבון לא משויך לעובד.</Alert>;
  const s = p.score;

  return (
    <Stack spacing={2} sx={{ maxWidth: 720, mx: "auto", width: "100%" }}>
      <Box>
        <Typography variant="h1">הניקוד שלי</Typography>
        <Typography variant="body2" color="text.secondary">
          כמה עשית, מול מי שנמדדים איתך – ואיך זה ישפיע על השיבוץ הבא.
        </Typography>
      </Box>
      {mine && <CycleScore m={mine} profile={p} />}
      {s && p.cycle && (
        <IconSection title={mine ? "מאיפה מגיע הניקוד" : "הניקוד שלך"} icon={<ScoreIcon />} tone="warning">
          {/* after publish the tiles and the group line above say it – the bar would say it twice */}
          {!mine && (
            <ScoreBar
              total={scoreTotal(s)}
              avg={s.group_avg != null ? Number(s.group_avg) : null}
              label={p.cycle.published ? "הניקוד שלך" : "הניקוד שלך לפני המחזור"}
              group={`${(s.population ?? p.service) === "career" ? "עובדי קבע" : "עובדי חובה"} שנמדדים איתך (${s.group_size})`}
            />
          )}
          {s.switch && (
            <Row
              label={`ניקוד מעבר ל${s.switch.to === "career" ? "קבע" : "חובה"}`}
              value={Number(s.switch.score).toFixed(1)}
              sub={`עברת ל${s.switch.to === "career" ? "קבע" : "חובה"} – הניקוד מהשירות הקודם לא נספר, ומתחילים מהממוצע`}
            />
          )}
          {s.opening != null && <Row label="ניקוד פתיחה" value={Number(s.opening).toFixed(1)} sub="ממוצע הקבוצה, כשנקלטת ביחידה" />}
          {s.corrections.map((c, i) => (
            <Row
              key={i}
              label="תיקון ידני"
              value={<bdi dir="ltr">{`${c.points > 0 ? "+" : ""}${Number(c.points).toFixed(1)}`}</bdi>}
              sub={`סיבה: ${c.note ?? "—"}${c.by ? ` · ${c.by}` : ""}, ${dmy(c.at)}`}
            />
          ))}
          {scoreCredit(s) > 0 && (
            <Row
              label="זיכוי על היעדרויות"
              value={<bdi dir="ltr">{`+${scoreCredit(s).toFixed(1)}`}</bdi>}
              sub="על ימים מחוץ ליחידה שלא מבחירה (קורס, פטור מלא) – כדי שלא תשלים אחר כך. כלול בניקוד, אבל אינו משימות שביצעת"
            />
          )}
          {p.cycle.published && !mine && (
            <Row label="משימות במחזור" value={<bdi dir="ltr">{`+${Number(s.cycle_points ?? 0).toFixed(1)}`}</bdi>} sub={`${s.cycle_duties ?? 0} משימות על הלוח`} />
          )}
          {cycles.length > 0 && <ByCycle rows={cycles} />}
          <Link component={RouterLink} to="/scoring" variant="body2" sx={{ display: "inline-block", pt: 1 }}>
            איך מחושב הניקוד?
          </Link>
        </IconSection>
      )}

      {!s && !mine && (
        <Link component={RouterLink} to="/scoring" variant="body2">
          איך מחושב הניקוד?
        </Link>
      )}
    </Stack>
  );
}
