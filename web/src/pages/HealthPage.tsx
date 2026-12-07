import { useCallback, useEffect, useState } from "react";
import { Alert, Box, Button, Collapse, Link, Paper, Stack, Typography } from "@mui/material";
import ExpandMoreIcon from "@mui/icons-material/ExpandMore";
import RefreshIcon from "@mui/icons-material/Refresh";
import DoneAllIcon from "@mui/icons-material/DoneAll";
import { useAuth } from "../lib/auth";
import type { HealthRow } from "../lib/api";
import { APP_VERSION } from "../lib/version";
import { HEALTH_CHANGED } from "../lib/errors";

/** "מצב המערכת" (3.6.0): what runs unseen, and how near the free plan's limits are. */
const LABEL: Record<string, string> = {
  backup: "גיבוי",
  clock: "תזכורות",
  push: "התראות לטלפון",
  engine: "מנוע השיבוץ",
  errors: "שגיאות אצל עובדים",
  version: "גרסה",
  db_size: "בסיס הנתונים",
  storage: "קבצים",
  users: "משתמשים פעילים בחודש",
  pause: "השהיה אחרי שבוע בלי שימוש",
  egress: "תעבורה יוצאת",
};
/** the organization's usage page – egress is seen only there ("_" opens the user's organization) */
const USAGE_URL = "https://supabase.com/dashboard/org/_/usage#egress";
const RUNS = ["backup", "clock", "push", "engine", "errors", "version"];
const LIMITS = ["db_size", "storage", "users", "pause", "egress"];
const DOT: Record<HealthRow["state"], string> = { ok: "success.main", warn: "warning.main", bad: "error.main", unknown: "grey.500" };

function Row({ r, first, onSeen }: { r: HealthRow; first: boolean; onSeen?: () => Promise<void> }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  return (
    <Box sx={{ borderTop: first ? 0 : 1, borderColor: "divider" }}>
      <Box
        role="button"
        tabIndex={0}
        onClick={() => setOpen((v) => !v)}
        onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && (e.preventDefault(), setOpen((v) => !v))}
        sx={{ display: "flex", alignItems: "center", gap: 1.25, py: 1.1, cursor: "pointer" }}
      >
        <Box sx={{ width: 10, height: 10, borderRadius: "50%", bgcolor: DOT[r.state], flexShrink: 0 }} />
        <Typography sx={{ fontWeight: 600, fontSize: 14, flex: 1, minWidth: 0 }} noWrap>
          {LABEL[r.key] ?? r.key}
        </Typography>
        <Typography
          sx={{ fontSize: 13, textAlign: "left", color: r.state === "bad" ? "error.main" : r.state === "warn" ? "warning.main" : "text.secondary" }}
        >
          {r.value}
        </Typography>
        <ExpandMoreIcon fontSize="small" sx={{ color: "text.disabled", transform: open ? "rotate(180deg)" : undefined }} />
      </Box>
      <Collapse in={open}>
        {/* a line each, its own direction: an error message (mostly English) reads left to right */}
        <Box sx={{ pb: 1.25, ps: 2.5 }}>
          {r.detail.split("\n").map((line, i) => (
            <Typography key={i} variant="body2" color="text.secondary" dir="auto" sx={{ textAlign: "start", wordBreak: "break-word" }}>
              {line}
            </Typography>
          ))}
          {/* errors: "סימנתי כנקרא" – they leave the count and the alert until a new one (3.6.3) */}
          {r.key === "errors" && r.state !== "ok" && onSeen && (
            <Button
              size="small"
              variant="outlined"
              startIcon={<DoneAllIcon />}
              disabled={busy}
              onClick={() => {
                setBusy(true);
                onSeen().finally(() => setBusy(false));
              }}
              sx={{ mt: 1 }}
            >
              סימנתי כנקרא
            </Button>
          )}
          {/* egress has no API: the organization's usage page (3.6.1) */}
          {r.key === "egress" && (
            <Link href={USAGE_URL} target="_blank" rel="noopener" variant="body2" sx={{ display: "inline-block", mt: 0.5 }}>
              לדף השימוש בלוח הבקרה של Supabase ↗
            </Link>
          )}
        </Box>
      </Collapse>
    </Box>
  );
}

function Section({ title, rows, onSeen }: { title: string; rows: HealthRow[]; onSeen?: () => Promise<void> }) {
  if (!rows.length) return null;
  return (
    <Paper variant="outlined" sx={{ px: 1.75, py: 0.5 }}>
      <Typography sx={{ fontWeight: 700, fontSize: 15, pt: 1 }}>{title}</Typography>
      {rows.map((r, i) => (
        <Row key={r.key} r={r} first={i === 0} onSeen={onSeen} />
      ))}
    </Paper>
  );
}

export default function HealthPage() {
  const { api } = useAuth();
  const [rows, setRows] = useState<HealthRow[] | null>(null);
  const [at, setAt] = useState<Date | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(() => {
    setError(null);
    api!.systemHealth(APP_VERSION).then(
      (r) => {
        setRows(r);
        setAt(new Date());
      },
      (e) => setError((e as Error).message),
    );
  }, [api]);
  useEffect(load, [load]);
  const seen = () =>
    api!.markClientErrorsSeen().then(
      () => {
        load();
        window.dispatchEvent(new Event(HEALTH_CHANGED)); // the dot on the menu
      },
      (e) => setError((e as Error).message),
    );
  const pick = (keys: string[]) => keys.map((k) => rows?.find((r) => r.key === k)).filter((r): r is HealthRow => !!r);
  const bad = (rows ?? []).filter((r) => r.state === "bad").length;
  const warn = (rows ?? []).filter((r) => r.state === "warn").length;
  return (
    <Stack spacing={1.5} sx={{ maxWidth: 720 }}>
      <Stack direction="row" sx={{ alignItems: "center", justifyContent: "space-between" }}>
        <Box>
          <Typography variant="h5" sx={{ fontWeight: 800 }}>
            מצב המערכת
          </Typography>
          <Typography variant="body2" color="text.secondary">
            {at ? `נבדק ${at.toLocaleTimeString("he-IL", { hour: "2-digit", minute: "2-digit" })}` : "בודק…"} · לחיצה על שורה – הפרטים
          </Typography>
        </Box>
        <Button size="small" startIcon={<RefreshIcon />} onClick={load}>
          בדיקה
        </Button>
      </Stack>
      {error && <Alert severity="error">לא נבדק: {error}</Alert>}
      {rows && (
        <Alert severity={bad ? "error" : warn ? "warning" : "success"}>
          {bad
            ? `${bad === 1 ? "דבר אחד דורש" : `${bad} דברים דורשים`} בדיקה`
            : warn
              ? `${warn === 1 ? "דבר אחד מתקרב" : `${warn} דברים מתקרבים`} למגבלה`
              : "הכול תקין"}
        </Alert>
      )}
      <Section title="מה רץ ברקע" rows={pick(RUNS)} onSeen={seen} />
      <Section title="מגבלות השירות החינמי" rows={pick(LIMITS)} />
      <Typography variant="caption" color="text.secondary">
        כשמשהו הופך לאדום – התראה לאחראי השיבוצים, פעם ביום לכל סוג.
      </Typography>
    </Stack>
  );
}
