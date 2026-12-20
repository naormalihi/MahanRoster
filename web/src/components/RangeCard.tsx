import RangeIcon from "@mui/icons-material/TrackChangesOutlined";
import { Alert, Button, Chip, Dialog, DialogActions, DialogContent, DialogTitle, Paper, Stack, Typography } from "@mui/material";
import { useCallback, useEffect, useState } from "react";
import { useAuth } from "../lib/auth";
import { isoToDmy } from "../lib/dmy";
import { rangeWhen, validUntil, type MyRange } from "../lib/range";
import { DateTextField } from "./DateTextField";
import { useLiveTick } from "../lib/live";
import { IconBadge, TONE } from "./IconBadge";

const todayIso = () => new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Jerusalem" });
const daysTo = (iso: string) => Math.round((Date.parse(iso) - Date.parse(todayIso())) / 86_400_000);

/** מטווח: the employee's validity, the next planned range, and "עדכון" with the date of the last range. */
export function RangeCard() {
  const live = useLiveTick();
  const { api } = useAuth();
  const [r, setR] = useState<MyRange | null>(null);
  const [open, setOpen] = useState(false);
  const [last, setLast] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<string | null>(null);

  const load = useCallback(() => {
    api!
      .myRange()
      .then(setR)
      .catch(() => setR(null));
  }, [api]);
  useEffect(load, [load, live]);
  if (!r) return null;

  const left = r.valid_until ? daysTo(r.valid_until) : null;
  const chip =
    left === null ? (
      <Chip size="small" variant="outlined" label="לא הוזן" />
    ) : left < 0 ? (
      <Chip size="small" color="error" label={`פג ב-${isoToDmy(r.valid_until)}`} />
    ) : left <= r.warning_days ? (
      <Chip size="small" color="warning" label={`פג בעוד ${left} ימים`} />
    ) : (
      <Chip size="small" color="success" variant="outlined" label={`בתוקף עד ${isoToDmy(r.valid_until)}`} />
    );

  async function save() {
    if (!last) return setError("צריך את תאריך המטווח");
    setBusy(true);
    setError(null);
    try {
      const until = await api!.updateMyRange(last);
      setOpen(false);
      setDone(`עודכן – בתוקף עד ${isoToDmy(until)}`);
      load();
    } catch (e) {
      setError((e as Error).message);
    }
    setBusy(false);
  }

  return (
    <Paper variant="outlined" sx={{ p: 2, borderRadius: 3 }}>
      <Stack direction="row" sx={{ alignItems: "center", gap: 1.25 }}>
        <IconBadge icon={<RangeIcon />} tone={TONE.range} />
        <Typography variant="h3" sx={{ fontSize: 16, fontWeight: 700, flex: 1 }}>
          מטווח
        </Typography>
        {chip}
      </Stack>
      <Button size="small" variant="outlined" sx={{ mt: 1.25 }} onClick={() => (setLast(""), setError(null), setOpen(true))}>
        עדכון תאריך מטווח
      </Button>
      {left !== null && left < 0 && (
        <Typography variant="body2" color="warning.main" sx={{ mt: 1, fontWeight: 600 }}>
          נדרש להשלים מטווח בהקדם – בינתיים משובצים כרגיל, גם למשימות עם נשק.
        </Typography>
      )}
      {r.next && (
        <Typography variant="body2" sx={{ mt: 1 }}>
          המטווח הקרוב: {rangeWhen(r.next)}
          {r.next.note ? ` · ${r.next.note}` : ""}
        </Typography>
      )}
      {done && (
        <Alert severity="success" sx={{ mt: 1 }} onClose={() => setDone(null)}>
          {done}
        </Alert>
      )}
      {open && (
        <Dialog open onClose={() => setOpen(false)} fullWidth maxWidth="xs">
          <DialogTitle>עדכון תאריך מטווח</DialogTitle>
          <DialogContent dividers>
            <Stack spacing={2}>
              <DateTextField
                label="מתי ירית במטווח האחרון"
                value={last}
                onChange={(e) => setLast(e.target.value)}
                slotProps={{ htmlInput: { max: todayIso() } }}
                autoFocus
              />
              <Typography variant="body2" color="text.secondary">
                {last ? `התוקף יהיה עד ${isoToDmy(validUntil(last, r.validity_months))}` : `המטווח בתוקף ${r.validity_months} חודשים מהיום שבו ירית.`}
                {" "}העדכון חל מיד, ואחראי השיבוצים רואה שעדכנת בעצמך.
              </Typography>
              {error && <Alert severity="error">{error}</Alert>}
            </Stack>
          </DialogContent>
          <DialogActions>
            <Button onClick={() => setOpen(false)}>ביטול</Button>
            <Button variant="contained" onClick={save} disabled={busy}>
              שמירה
            </Button>
          </DialogActions>
        </Dialog>
      )}
    </Paper>
  );
}

/**
 * "משימות": an expired range doesn't keep him off armed duties (2.88) – so he is told to complete one
 * soon, with the next range on the board. Otherwise every employee sees the next planned range in one line (3.11.3).
 */
export function RangeDueAlert() {
  const live = useLiveTick();
  const { api } = useAuth();
  const [r, setR] = useState<MyRange | null>(null);
  useEffect(() => {
    api!
      .myRange()
      .then(setR)
      .catch(() => setR(null));
  }, [api, live]);
  if (!r) return null;
  if (!r.valid_until || daysTo(r.valid_until) >= 0) {
    // 3.11.3: the next planned range, for every employee – one line above the duties, with his own validity
    if (!r.next) return null;
    const left = r.valid_until ? daysTo(r.valid_until) : null;
    const mine =
      left === null ? null : left <= r.warning_days ? `התוקף שלך פג בעוד ${left} ימים` : `התוקף שלך עד ${isoToDmy(r.valid_until)}`;
    return (
      <Paper variant="outlined" sx={{ px: 1.5, py: 1, borderRadius: 3, display: "flex", alignItems: "center", gap: 1 }}>
        <RangeIcon fontSize="small" sx={{ color: left !== null && left <= r.warning_days ? "warning.main" : "text.secondary" }} />
        <Typography variant="body2" sx={{ flex: 1, minWidth: 0 }}>
          <b>מטווח קרוב:</b> {rangeWhen(r.next)}
          {r.next.note ? ` · ${r.next.note}` : ""}
          {mine && (
            <Typography component="span" variant="body2" color={left! <= r.warning_days ? "warning.main" : "text.secondary"}>
              {" · "}
              {mine}
            </Typography>
          )}
        </Typography>
      </Paper>
    );
  }
  return (
    <Alert severity="warning" icon={<RangeIcon />} sx={{ borderRadius: 3 }}>
      <b>המטווח שלך לא בתוקף מ-{isoToDmy(r.valid_until)}</b> – נדרש להשלים מטווח בהקדם.
      {r.next ? ` המטווח הקרוב: ${rangeWhen(r.next)}${r.next.note ? ` · ${r.next.note}` : ""}.` : " עוד לא נקבע מטווח – אחראי השיבוצים יעדכן."}
      {" "}אחרי המטווח – עדכנו את התאריך בכרטיס האישי.
    </Alert>
  );
}
