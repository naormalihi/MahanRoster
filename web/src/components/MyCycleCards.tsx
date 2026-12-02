import CycleIcon from "@mui/icons-material/EventAvailableOutlined";
import FairIcon from "@mui/icons-material/BalanceOutlined";
import RulesIcon from "@mui/icons-material/GppGoodOutlined";
import { Box, Chip, Paper, Stack, Typography } from "@mui/material";
import type { ReactNode } from "react";
import { IconSection } from "./IconBadge";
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

/** How a duty's points are made, in one line: "משקל 7 + ט״ו בשבט (23.1) 5 = 12 נק׳" (3.0). */
export function breakdownText(d: MyCycle["duties"][number]): { line: string; note: string | null; special: boolean } {
  if (d.fixed) return { line: `ניקוד קבוע למשימה הזו: ${pts(d.points)}`, note: null, special: false };
  const added = d.added != null ? Number(d.added) : 0;
  const line = `משקל ${Number(d.weight)}${added ? ` + ${d.added_name ?? "תוספת"}${d.added_day ? ` (${shortDay(d.added_day)})` : ""} ${added}` : ""} = ${pts(d.points)}`;
  const notes = [];
  if (Math.abs(Number(d.weight) + added - Number(d.points)) > 0.05)
    notes.push(d.surprise ? "משימת פתע מקבלת מכפיל, ומקדם ההקלה שלך משנה את הניקוד שנספר לך" : "מקדם ההקלה שלך משנה את הניקוד שנספר לך");
  if (added > 0) notes.push("כשמשימה עוברת על כמה ימים מיוחדים, נספרת התוספת הגבוהה ביותר – פעם אחת");
  // a value added for a special day – worth showing even before he asks
  return { line, note: notes.join(" · ") || null, special: added > 0 };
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
 * The employee's own published cycle (3.0), for "הניקוד שלי": the score in four tiles and against
 * his group. Nothing of another employee by name.
 */
export function CycleScore({ m, profile }: { m: MyCycle; profile: MyProfile }) {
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
    </>
  );
}

/** The rules that touch him (3.0), for "כרטיס אישי": the gap between duties, a holiday eve a year. */
export function MyRules({ m }: { m: MyCycle }) {
  return (
    <IconSection title="כללים שחלים עליך" icon={<RulesIcon />} tone="primary">
      {m.min_gap_days > 0 && <Line title="בין משימה למשימה" value={`לפחות ${m.min_gap_days} ימים`} />}
      <Line
        title="ערב חג"
        sub={m.holiday_last ? `האחרון שלך: ${m.holiday_last.name ?? "חג"}, ${shortDay(m.holiday_last.day)}.${m.holiday_last.day.slice(0, 4)}` : "לא עשית בשנה האחרונה"}
        value="פעם אחת בשנה"
      />
    </IconSection>
  );
}
