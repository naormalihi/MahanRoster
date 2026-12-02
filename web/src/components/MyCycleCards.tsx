import ExpandMoreIcon from "@mui/icons-material/ExpandMore";
import CycleIcon from "@mui/icons-material/EventAvailableOutlined";
import FairIcon from "@mui/icons-material/BalanceOutlined";
import DutiesIcon from "@mui/icons-material/ChecklistOutlined";
import RulesIcon from "@mui/icons-material/GppGoodOutlined";
import { Box, Chip, Collapse, Paper, Stack, Typography } from "@mui/material";
import { useState, type ReactNode } from "react";
import { IconSection } from "./IconBadge";
import { dayLabel } from "../lib/dates";
import { dmy, inFairRange, type MyCycle, type MyProfile } from "../lib/profile";

const shortDay = (iso: string) => iso.slice(0, 10).split("-").slice(1).reverse().map(Number).join(".");
const n1 = (x: number) => (Math.round(Number(x) * 10) / 10).toFixed(1);
const pts = (x: number) => `${Math.round(Number(x) * 10) / 10} נק׳`;

function Tile(p: { label: string; value: string; strong?: boolean }) {
  return (
    <Paper variant="outlined" sx={{ p: 1, textAlign: "center", borderRadius: 2, borderColor: p.strong ? "text.secondary" : undefined }}>
      <Typography variant="caption" color="text.secondary">
        {p.label}
      </Typography>
      <Typography sx={{ fontSize: 20, fontWeight: p.strong ? 700 : 500 }} dir="ltr">
        {p.value}
      </Typography>
    </Paper>
  );
}

/** one line: what, a muted line under it, and the value at the end – green when fine, grey when not */
function Line(p: { title: string; sub?: ReactNode; value: ReactNode; ok?: boolean }) {
  return (
    <Stack direction="row" sx={{ py: 1, gap: 1.5, alignItems: "center", borderTop: 1, borderColor: "divider" }}>
      <Box sx={{ flex: 1, minWidth: 0 }}>
        <Typography variant="body2">{p.title}</Typography>
        {p.sub && (
          <Typography variant="caption" color="text.secondary">
            {p.sub}
          </Typography>
        )}
      </Box>
      <Typography variant="body2" sx={{ color: p.ok ? "success.main" : "text.secondary", whiteSpace: "nowrap" }}>
        {p.value}
      </Typography>
    </Stack>
  );
}

/** a duty and, on tap, how its points are made */
function Duty({ d }: { d: MyCycle["duties"][number] }) {
  const [open, setOpen] = useState(false);
  const plain = !d.reserve && !d.penalty;
  const added = d.added != null ? Number(d.added) : 0;
  const days = Math.max(1, Math.round((new Date(d.ends_at).getTime() - new Date(d.starts_at).getTime()) / 86400000));
  return (
    <Box sx={{ borderTop: 1, borderColor: "divider" }}>
      <Stack
        direction="row"
        onClick={plain ? () => setOpen((o) => !o) : undefined}
        sx={{ py: 1, gap: 1.5, alignItems: "center", cursor: plain ? "pointer" : "default" }}
      >
        <Box sx={{ flex: 1, minWidth: 0 }}>
          <Typography variant="body2">{dayLabel(d.starts_at)}</Typography>
          <Typography variant="caption" color="text.secondary">
            {d.task}
            {days >= 2 ? ` · ${days === 7 ? "שבוע" : `${days} ימים`}` : ""}
          </Typography>
        </Box>
        {d.reserve ? (
          <Chip size="small" variant="outlined" label={d.activated ? `עתודה שהופעלה · ${pts(d.points)}` : "עתודה · 0 נק׳"} />
        ) : d.penalty ? (
          <Chip size="small" variant="outlined" label="קנס · ללא ניקוד" />
        ) : (
          <Stack direction="row" sx={{ alignItems: "center" }}>
            <Typography variant="body2">{pts(d.points)}</Typography>
            <ExpandMoreIcon fontSize="small" sx={{ color: "text.secondary", transform: open ? "rotate(180deg)" : undefined }} />
          </Stack>
        )}
      </Stack>
      {plain && (
        <Collapse in={open}>
          <Box sx={{ bgcolor: "action.hover", borderRadius: 1, px: 1.5, py: 1, mb: 1 }}>
            <Typography variant="body2">
              {d.fixed
                ? `ניקוד קבוע למשימה הזו: ${pts(d.points)}`
                : `משקל ${Number(d.weight)}${added ? ` + ${d.added_name ?? "תוספת"}${d.added_day ? ` (${shortDay(d.added_day)})` : ""} ${added}` : ""}${
                    d.surprise ? " · משימת פתע" : ""
                  } = ${pts(d.points)}`}
            </Typography>
            {!d.fixed && Math.abs(Number(d.weight) + added - Number(d.points)) > 0.05 && (
              <Typography variant="caption" color="text.secondary" component="div">
                {d.surprise ? "משימת פתע מקבלת מכפיל, " : ""}מקדם ההקלה שלך משנה את הניקוד שנספר לך
              </Typography>
            )}
            {added > 0 && (
              <Typography variant="caption" color="text.secondary" component="div">
                כשמשימה עוברת על כמה ימים מיוחדים, נספרת התוספת הגבוהה ביותר – פעם אחת
              </Typography>
            )}
          </Box>
        </Collapse>
      )}
    </Box>
  );
}

/** Why no duty in the cycle, in one sentence. */
function noDutyWhy(p: MyProfile): string {
  const away = p.away.filter((a) => !a.partial && a.status !== "pending");
  if (away.length) return `לא משובץ בימים: ${away.map((a) => `${a.name ?? "היעדרות"} ${dmy(a.from)}–${dmy(a.to)}`).join(" · ")}`;
  const can = (p.tasks ?? []).filter((t) => t.ok).length;
  if (can <= 2) return `אפשר לשבץ אותך רק ל-${can} סוגי משימות`;
  return "לא הגיע תורך במחזור הזה";
}

/**
 * The employee's own published cycle (3.0): the score in four tiles, against his group, his duties
 * with the points of each, and the rules that touch him. Nothing of another employee by name.
 */
export function MyCycleCards({ m, profile }: { m: MyCycle; profile: MyProfile }) {
  const total = Number(m.before) + Number(m.credit) + Number(m.points);
  const g = m.group;
  const fair = g ? inFairRange(total, Number(g.avg), Number(m.tolerance_pct)) : true;
  const target = m.target != null ? Number(m.target) : null;
  const countOk = target == null || Math.abs(m.counted - target) <= 1;
  const wkOk = !g || Number(m.weekends) - Number(g.weekends_avg) < 1.5;
  return (
    <>
      <IconSection
        title={`המחזור שלך – ${m.cycle.name}`}
        icon={<CycleIcon />}
        tone="success"
        action={<Chip size="small" variant="outlined" label="פורסם" />}
      >
        <Box sx={{ display: "grid", gridTemplateColumns: "repeat(2, minmax(0, 1fr))", gap: 1, mt: 1 }}>
          <Tile label="קודם" value={n1(m.before)} />
          <Tile label="זיכוי" value={n1(m.credit)} />
          <Tile label="במחזור" value={`+${n1(m.points)}`} />
          <Tile label="צפוי בסוף" value={n1(total)} strong />
        </Box>
      </IconSection>

      <IconSection title="איך זה ביחס לאחרים" icon={<FairIcon />} tone="info">
        {g && (
          <Line
            title="ניקוד"
            sub={`ממוצע ${g.label} שנמדדים איתך (${g.size}): ${n1(g.avg)}`}
            value={`${total - Number(g.avg) >= 0 ? "+" : "‎-"}${n1(Math.abs(total - Number(g.avg)))} · ${fair ? "בטווח ✓" : "מחוץ לטווח"}`}
            ok={fair}
          />
        )}
        <Line
          title="משימות"
          sub={target != null ? `היעד שלך במחזור: ${n1(target)}` : undefined}
          value={`${m.counted}${countOk ? " · ✓" : ""}`}
          ok={countOk}
        />
        {g && <Line title="סופי שבוע" sub={`ממוצע הקבוצה: ${n1(g.weekends_avg)}`} value={`${m.weekends}${wkOk ? " · ✓" : ""}`} ok={wkOk} />}
        {g && !fair && (
          <Typography variant="caption" color="text.secondary">
            {total < Number(g.avg) ? noDutyWhy(profile) : "המחזורים הבאים יאזנו – כשהניקוד גבוה, משבצים פחות"}
          </Typography>
        )}
      </IconSection>

      <IconSection title={`המשימות שלך (${m.duties.length})`} icon={<DutiesIcon />} tone="warning">
        {m.duties.length ? (
          m.duties.map((d) => <Duty key={`${d.slot_id}${d.reserve}`} d={d} />)
        ) : (
          <Typography variant="body2" color="text.secondary" sx={{ mt: 1 }}>
            אין לך משימות במחזור. {noDutyWhy(profile)}
          </Typography>
        )}
      </IconSection>

      <IconSection title="כללים שחלים עליך" icon={<RulesIcon />} tone="primary">
        {m.min_gap_days > 0 && <Line title="בין משימה למשימה" value={`לפחות ${m.min_gap_days} ימים`} />}
        <Line
          title="ערב חג"
          sub={m.holiday_last ? `האחרון שלך: ${m.holiday_last.name ?? "חג"}, ${shortDay(m.holiday_last.day)}.${m.holiday_last.day.slice(0, 4)}` : "לא עשית בשנה האחרונה"}
          value="פעם אחת בשנה"
        />
      </IconSection>
    </>
  );
}
