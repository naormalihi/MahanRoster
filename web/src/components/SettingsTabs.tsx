import InfoOutlinedIcon from "@mui/icons-material/InfoOutlined";
import ScaleIcon from "@mui/icons-material/BalanceOutlined";
import RestIcon from "@mui/icons-material/HotelOutlined";
import NewIcon from "@mui/icons-material/PersonAddAltOutlined";
import EngineIcon from "@mui/icons-material/MemoryOutlined";
import LockIcon from "@mui/icons-material/LockOutlined";
import BellIcon from "@mui/icons-material/NotificationsNoneOutlined";
import SwapIcon from "@mui/icons-material/SwapHoriz";
import { Alert, Box, Button, Chip, Collapse, IconButton, Paper, Stack, Switch, TextField, Typography } from "@mui/material";
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { useAuth } from "../lib/auth";
import { ISO_DAY_LABEL, ISO_WEEK, scoringProblems, type ScoringSettings } from "../lib/catalog";

/** One setting: a short name, ⓘ that opens a short explanation under it, the field at the end (3.2). */
export function SettingRow(p: { label: ReactNode; info: string; children?: ReactNode; last?: boolean; below?: boolean }) {
  const [open, setOpen] = useState(false);
  return (
    <Box sx={{ py: 0.75, borderBottom: p.last ? 0 : 1, borderColor: "divider" }}>
      <Stack direction="row" sx={{ alignItems: "center", gap: 0.5, flexWrap: p.below ? "wrap" : "nowrap" }}>
        <Typography variant="body2" sx={{ flex: 1, minWidth: 0 }}>
          {p.label}
        </Typography>
        <IconButton
          size="small"
          aria-label="הסבר"
          onClick={() => setOpen((o) => !o)}
          sx={{ color: open ? "primary.main" : "text.secondary" }}
        >
          <InfoOutlinedIcon fontSize="small" />
        </IconButton>
        {!p.below && p.children}
      </Stack>
      {p.below && p.children}
      <Collapse in={open}>
        <Typography variant="caption" color="text.secondary" component="div" sx={{ bgcolor: "action.hover", borderRadius: 1, px: 1.25, py: 0.75, mt: 0.5 }}>
          {p.info}
        </Typography>
      </Collapse>
    </Box>
  );
}

function Card(p: { title: string; icon: ReactNode; children: ReactNode }) {
  return (
    <Paper variant="outlined" sx={{ px: 2, py: 1, borderRadius: 3 }}>
      <Stack direction="row" sx={{ alignItems: "center", gap: 1, py: 0.75 }}>
        {p.icon}
        <Typography variant="subtitle1" sx={{ fontWeight: 600 }}>
          {p.title}
        </Typography>
      </Stack>
      {p.children}
    </Paper>
  );
}

const small = { width: 96 } as const;

function Num(p: { value: number; set: (v: number) => void; min: number; max: number; step?: number; suffix?: string; width?: number }) {
  return (
    <TextField
      size="small"
      type="number"
      value={p.value}
      onChange={(e) => p.set(Number(e.target.value))}
      slotProps={{ htmlInput: { min: p.min, max: p.max, step: p.step ?? 1, style: { textAlign: "center" } }, input: p.suffix ? { endAdornment: p.suffix } : undefined }}
      sx={p.width ? { width: p.width } : small}
    />
  );
}

/** The settings rows load and save as one object: each tab edits its part, keeps the rest. */
function useSettings() {
  const { api } = useAuth();
  const [s, setS] = useState<ScoringSettings | null>(null);
  const [saved, setSaved] = useState<ScoringSettings | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => {
    try {
      const v = await api!.scoringSettings();
      setS(v);
      setSaved(v);
    } catch (e) {
      setMsg({ ok: false, text: (e as Error).message });
    }
  }, [api]);
  useEffect(() => void load(), [load]);
  async function save() {
    const problems = scoringProblems(s!);
    if (problems.length) return setMsg({ ok: false, text: problems[0] });
    setBusy(true);
    try {
      await api!.saveScoringSettings(s!);
      setSaved(s);
      setMsg({ ok: true, text: "נשמר. חל מהשיבוץ הבא." });
    } catch (e) {
      setMsg({ ok: false, text: (e as Error).message });
    }
    setBusy(false);
  }
  const dirty = JSON.stringify(s) !== JSON.stringify(saved);
  const footer = (
    <>
      {msg && <Alert severity={msg.ok ? "success" : "error"}>{msg.text}</Alert>}
      <Box>
        <Button variant="contained" onClick={() => void save()} disabled={busy || !dirty}>
          שמירה
        </Button>
      </Box>
    </>
  );
  return { s, setS, msg, footer };
}

/**
 * "כללי שיבוץ" (3.2): every setting that decides how the schedule is made, in one place – fairness,
 * rest, a new employee, the engine – and the engine's fixed rules, to read.
 */
export function RulesTab() {
  const { s, setS, msg, footer } = useSettings();
  if (!s) return msg ? <Alert severity="error">{msg.text}</Alert> : null;
  const [nightFrom, nightTo] = s.night_window.split("-");
  const set = <K extends keyof ScoringSettings>(k: K) => (v: ScoringSettings[K]) => setS({ ...s, [k]: v });
  return (
    <Stack spacing={2} sx={{ maxWidth: 720 }}>
      <Card title="הוגנות ואיזון" icon={<ScaleIcon color="primary" fontSize="small" />}>
        <SettingRow
          label="טווח מותר מהממוצע (%)"
          info="עובד שרחוק יותר מזה מממוצע מי שזכאים לאותן משימות מסומן כחורג באיזון (לפחות חצי נקודה, או המשימה הכבדה של הקטגוריות שלו)."
        >
          <Num value={s.fairness_tolerance_pct} set={set("fairness_tolerance_pct")} min={1} max={100} />
        </SettingRow>
        <SettingRow
          label="תקרת עומס – מעל ממוצע הקבוצה"
          info="אף עובד לא מקבל במחזור יותר משימות מממוצע הקבוצה שלו ועוד המספר הזה. מי שהניקוד שלו נמוך משלים את הפער לאורך כמה מחזורים, לא בבת אחת. המנוע חורג רק כשאין מי שיאייש אחרת. 0 – בלי תקרה."
        >
          <Num value={s.load_cap_over} set={(v) => set("load_cap_over")(Math.round(v))} min={0} max={30} />
        </SettingRow>
        <SettingRow label="תקרת עומס – לפחות" info="התקרה לא יורדת מתחת למספר המשימות הזה, גם כשהקבוצה כמעט לא עובדת במחזור.">
          <Num value={s.load_cap_min} set={(v) => set("load_cap_min")(Math.round(v))} min={0} max={30} />
        </SettingRow>
        <SettingRow label="ימי סוף שבוע" info="לאיזון סופי השבוע בין העובדים: משימה ביום כזה נספרת כסוף שבוע." below last>
          <Stack direction="row" sx={{ gap: 0.5, flexWrap: "wrap", pb: 0.5 }}>
            {ISO_WEEK.map((d) => {
              const on = s.weekend_weekdays.includes(d);
              return (
                <Chip
                  key={d}
                  size="small"
                  label={ISO_DAY_LABEL[d]}
                  color={on ? "primary" : "default"}
                  variant={on ? "filled" : "outlined"}
                  onClick={() =>
                    setS({ ...s, weekend_weekdays: on ? s.weekend_weekdays.filter((x) => x !== d) : [...s.weekend_weekdays, d].sort() })
                  }
                />
              );
            })}
          </Stack>
        </SettingRow>
      </Card>

      <Card title="מנוחה ועומס על העובד" icon={<RestIcon color="warning" fontSize="small" />}>
        <SettingRow
          label="ימים לפחות בין משימות"
          info='מסוף משימה עד תחילת המשימה הבאה של אותו עובד. עתודה נספרת כמשימה. המנוע שומר על זה תמיד; בעריכה ידנית משימה קרובה יותר מסומנת "מנוחה". 0 – רק המנוחה שבקטלוג.'
        >
          <Num value={s.min_gap_days} set={(v) => set("min_gap_days")(Math.round(v))} min={0} max={60} />
        </SettingRow>
        <SettingRow label="שעות לילה (מי שלן בבית)" info="מי שלן בבית (לינה בבית) לא משובץ למשימה שעוברת על השעות האלה." below last>
          <Stack direction="row" spacing={1} sx={{ pb: 0.5 }}>
            <TextField size="small" type="time" label="מ" value={nightFrom} onChange={(e) => setS({ ...s, night_window: `${e.target.value}-${nightTo}` })} slotProps={{ inputLabel: { shrink: true } }} />
            <TextField size="small" type="time" label="עד" value={nightTo} onChange={(e) => setS({ ...s, night_window: `${nightFrom}-${e.target.value}` })} slotProps={{ inputLabel: { shrink: true } }} />
          </Stack>
        </SettingRow>
      </Card>

      <Card title="עובד חדש" icon={<NewIcon color="success" fontSize="small" />}>
        <SettingRow
          label="תקופת הכשרה (ימים)"
          info="עובד חדש לא משובץ למשימות בימים הראשונים שלו ביחידה, מתחילת המחזור הראשון שלו, ומקבל עליהם זיכוי. 0 – בלי תקופת הכשרה. חל מהחישוב הבא של הפוטנציאל."
          last
        >
          <Num value={s.grace_days} set={(v) => set("grace_days")(Math.round(v))} min={0} max={365} />
        </SettingRow>
      </Card>

      <Card title="המנוע" icon={<EngineIcon color="action" fontSize="small" />}>
        <SettingRow
          label="ניסיונות בשיבוץ מלא"
          info="המנוע מנסה כמה נקודות התחלה ושומר את הטוב ביותר לפי בדיקות הטיוטה, ובסוף מחפש את מינימום החריגות על כל המחזור. כל הרצה מחזירה את הטיוטה הקיימת אם היא טובה יותר."
        >
          <Num value={s.solver_attempts} set={(v) => set("solver_attempts")(Math.round(v))} min={1} max={5} />
        </SettingRow>
        <SettingRow label="זמן מרבי (דקות)" info="הזמן הכולל של שיבוץ מלא. ניסיון נוסף מתחיל רק אם נשאר לו זמן; תוצאה מושלמת עוצרת מוקדם." last>
          <Num value={Math.round(s.solver_total_seconds / 60)} set={(v) => set("solver_total_seconds")(Math.round(v) * 60)} min={3} max={25} />
        </SettingRow>
      </Card>

      <Card title="כללים קבועים במנוע" icon={<LockIcon color="action" fontSize="small" />}>
        <SettingRow label="✓ בלי משימות צמודות" info="משימה שמסתיימת לא נצמדת למשימה הבאה של אותו עובד – גם בלי מרווח מוגדר." />
        <SettingRow label="✓ ערב חג – פעם בשנה" info="מי שעשה ערב חג בשנה האחרונה (כולל בטיוטה של מחזור אחר, או תאריך שהוזן בכרטיס) לא משובץ לערב חג נוסף." />
        <SettingRow
          label="✓ משימה שנתית – פעם בשנה"
          info="משימות שמסומנות שנתיות (אמ״ת/הגנ״ש) חולקות תור: קודם מי שעשה לפני הכי הרבה זמן, ולא פעמיים בתוך 12 חודשים – אלא אם אין מתאים אחר."
        />
        <SettingRow label="✓ עתודה נספרת כאילו הופעלה" info="למרווח בין משימות ולערב חג – כדי שהפעלה של עתודה לא תיצור שיבוץ אסור." last />
      </Card>
      {footer}
    </Stack>
  );
}

/** "תזכורות ומועדים" (3.2): the process around the schedule – not how it is made. */
export function RemindersTab() {
  const { s, setS, msg, footer } = useSettings();
  if (!s) return msg ? <Alert severity="error">{msg.text}</Alert> : null;
  const set = <K extends keyof ScoringSettings>(k: K) => (v: ScoringSettings[K]) => setS({ ...s, [k]: v });
  return (
    <Stack spacing={2} sx={{ maxWidth: 720 }}>
      <Card title="תזכורות ומועדים" icon={<BellIcon color="primary" fontSize="small" />}>
        <SettingRow
          label="תזכורת לתדריך – שעות לפני"
          info="תדריך או התייצבות שקודמים למשימה ביותר מ-12 שעות מקבלים תזכורת נפרדת, כמה שעות לפניהם. קרובים יותר – כתובים בתזכורת של יום לפני המשימה."
        >
          <Num value={s.briefing_reminder_hours} set={(v) => set("briefing_reminder_hours")(Math.round(v))} min={2} max={72} />
        </SettingRow>
        <SettingRow label={'"עוד לא אישרת" – שעות לפני'} info={'תזכורת לעובד שלא לחץ "ראיתי". 0 – בלי תזכורת.'}>
          <Num value={s.ack_reminder_hours} set={(v) => set("ack_reminder_hours")(Math.round(v))} min={0} max={168} />
        </SettingRow>
        <SettingRow label="עדכון למנהל המסגרת – שעות לפני" info="מנהל המסגרת מקבל התראה על עובד שלו שעוד לא אישר. 0 – בלי עדכון.">
          <Num value={s.ack_escalation_hours} set={(v) => set("ack_escalation_hours")(Math.round(v))} min={0} max={168} />
        </SettingRow>
        <SettingRow
          label="סגירת אילוצים – ימים לפני המחזור"
          info="ברירת המחדל כשיוצרים מחזור. את המועד של כל מחזור אפשר לשנות במסך האילוצים שלו."
          last
        >
          <Num value={s.exemption_deadline_days} set={(v) => set("exemption_deadline_days")(Math.round(v))} min={1} max={180} />
        </SettingRow>
      </Card>
      <Card title="החלפות בין עובדים" icon={<SwapIcon color="primary" fontSize="small" />}>
        <SettingRow
          label="החלפה דורשת אישור אחראי השיבוצים"
          info="כששני העובדים הסכימו, ההחלפה מחכה לאישור של אחראי השיבוצים או מ״מ (בהתראה או בנתוני היחידה). מה שלא אושר עד 24 שעות לפני המשימה – לא מתבצע. כבוי – ההחלפה מתבצעת ברגע שהעובד השני מסכים."
          last
        >
          <Switch checked={s.swap_requires_approval} onChange={(_, v) => set("swap_requires_approval")(v)} />
        </SettingRow>
      </Card>
      {footer}
    </Stack>
  );
}
