import BuildIcon from "@mui/icons-material/BuildOutlined";
import { Alert, Box, Button, LinearProgress, Paper, Stack, Typography } from "@mui/material";
import { useCallback, useEffect, useState } from "react";
import { useAuth } from "../lib/auth";
import { dayLabel } from "../lib/dates";
import { useLiveTick } from "../lib/live";
import type { RepairRow } from "../lib/schedule";

const ROLE: Record<string, string> = { performer: "מבצע", reserve: "עתודה" };

/**
 * "תיקון בלי ביטול פרסום" (3.6.4): a run that moves only the published assignments that no longer
 * hold. While it runs – a line; when it is done – who goes out and who comes in, and nobody moves
 * before "אישור ופרסום התיקון".
 */
export function RepairPanel({ cycleId }: { cycleId: string }) {
  const { api } = useAuth();
  const live = useLiveTick();
  const [rows, setRows] = useState<RepairRow[] | null>(null);
  const [running, setRunning] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const load = useCallback(() => {
    void api!.scheduleJobs(cycleId).then(
      (jobs) => setRunning(jobs.some((j) => j.kind === "repair" && (j.status === "queued" || j.status === "running"))),
      () => setRunning(false),
    );
    void api!.repairPreview(cycleId).then(setRows, () => setRows([]));
  }, [api, cycleId]);
  useEffect(load, [load, live]);
  // a run does not change the data until it ends: look again every 15 s while it runs
  useEffect(() => {
    if (!running) return;
    const t = window.setInterval(load, 15_000);
    return () => window.clearInterval(t);
  }, [running, load]);

  if (running)
    return (
      <Paper variant="outlined" sx={{ p: 2, borderColor: "warning.main" }}>
        <Stack spacing={1}>
          <Stack direction="row" spacing={1} sx={{ alignItems: "center" }}>
            <BuildIcon color="warning" />
            <Typography sx={{ fontWeight: 700 }}>מתקן את השיבוצים שכבר לא חוקיים…</Typography>
          </Stack>
          <LinearProgress />
          <Typography variant="body2" color="text.secondary">
            הלוח המפורסם לא משתנה. כשהתיקון מוכן הוא יופיע כאן לאישור.
          </Typography>
        </Stack>
      </Paper>
    );
  if (!rows?.length) return msg ? <Alert severity={msg.ok ? "success" : "error"}>{msg.text}</Alert> : null;

  const found = rows.filter((r) => r.new_soldier);
  const people = new Set(found.flatMap((r) => [r.old_soldier, r.new_soldier!])).size;
  async function act(f: () => Promise<unknown>, done: string) {
    setBusy(true);
    setMsg(null);
    try {
      await f();
      setMsg({ ok: true, text: done });
      load();
    } catch (e) {
      setMsg({ ok: false, text: (e as Error).message });
    } finally {
      setBusy(false);
    }
  }
  return (
    <Paper variant="outlined" sx={{ p: { xs: 2, sm: 2.5 }, borderColor: "warning.main" }}>
      <Stack spacing={1.25}>
        <Stack direction="row" spacing={1} sx={{ alignItems: "center" }}>
          <BuildIcon color="warning" />
          <Typography variant="h3">תיקון מוכן · {rows.length} שיבוצים</Typography>
        </Stack>
        <Typography variant="body2" color="text.secondary">
          הלוח נשאר מפורסם. רק מי שמופיע כאן יקבל הודעה ·{" "}
          <Box component="b" sx={{ color: "text.primary" }}>
            {people} עובדים
          </Box>
          {found.length < rows.length ? ` · ל-${rows.length - found.length} לא נמצא מחליף – נשארים, לטיפול ידני` : ""}
        </Typography>
        <Stack divider={<Box sx={{ borderTop: 1, borderColor: "divider" }} />}>
          {rows.map((r) => (
            <Box key={r.old_assignment} sx={{ py: 0.75 }}>
              <Typography variant="body2" color="text.secondary">
                {r.task_name} · {dayLabel(r.starts_at)} · {ROLE[r.role] ?? r.role}
              </Typography>
              {r.new_soldier ? (
                <Typography>
                  <Box component="span" sx={{ textDecoration: "line-through", color: "text.secondary" }}>
                    {r.old_name}
                  </Box>
                  {" ← "}
                  <b>{r.new_name}</b>
                </Typography>
              ) : (
                <Typography>
                  {r.old_name} ·{" "}
                  <Box component="span" sx={{ color: "error.main" }}>
                    לא נמצא מחליף – נשאר, לטיפול ידני
                  </Box>
                </Typography>
              )}
            </Box>
          ))}
        </Stack>
        {msg && <Alert severity={msg.ok ? "success" : "error"}>{msg.text}</Alert>}
        <Stack direction="row" spacing={1}>
          <Button
            variant="contained"
            color="success"
            disabled={busy || !found.length}
            sx={{ flex: 1 }}
            onClick={() => void act(() => api!.publishRepair(cycleId), "התיקון פורסם. מי שהמשימה שלו השתנתה קיבל הודעה.")}
          >
            אישור ופרסום התיקון
          </Button>
          <Button disabled={busy} onClick={() => void act(() => api!.discardRepair(cycleId), "התיקון בוטל. הלוח נשאר כמו שהיה.")}>
            ביטול
          </Button>
        </Stack>
      </Stack>
    </Paper>
  );
}
