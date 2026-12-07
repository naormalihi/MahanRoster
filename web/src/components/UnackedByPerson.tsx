import PhoneIcon from "@mui/icons-material/PhoneOutlined";
import { Alert, Box, Chip, CircularProgress, IconButton, Stack, Tooltip, Typography } from "@mui/material";
import { useEffect, useMemo, useState } from "react";
import { isStaff } from "../lib/api";
import { useAuth } from "../lib/auth";
import { dayLabel, spanLabel } from "../lib/dates";
import type { UnackedDuty } from "../lib/me";
import { formatPhone } from "../lib/phone";
import { DutyWhatsAppButton } from "./DutyWhatsApp";

const SOON_MS = 72 * 3_600_000;

/**
 * "לא אישרו קריאה" (3.5.10), the dashboard tile's list: the cycle's coming duties without "ראיתי",
 * one row per employee – soonest duty first – with WhatsApp (all his coming duties) and a call.
 */
export function UnackedByPerson({ cycleId }: { cycleId: string }) {
  const { api, me } = useAuth();
  const staff = isStaff(me);
  const [rows, setRows] = useState<UnackedDuty[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    api!.unackedDuties(24 * 400, cycleId).then(setRows, (e) => setError((e as Error).message));
  }, [api, cycleId]);

  const people = useMemo(() => {
    const by = new Map<string, { first: UnackedDuty; duties: number; reserves: number }>();
    for (const r of rows ?? []) {
      const p = by.get(r.soldier_id) ?? { first: r, duties: 0, reserves: 0 };
      if (r.role === "reserve") p.reserves++;
      else p.duties++;
      if (r.starts_at < p.first.starts_at || (p.first.role === "reserve" && r.role !== "reserve")) p.first = r;
      by.set(r.soldier_id, p);
    }
    return [...by.values()].sort((a, b) => a.first.starts_at.localeCompare(b.first.starts_at));
  }, [rows]);

  if (error) return <Alert severity="error">{error}</Alert>;
  if (!rows) return <CircularProgress size={24} />;
  if (!people.length)
    return (
      <Typography variant="body2" color="text.secondary" sx={{ p: 1 }}>
        כולם אישרו את המשימות הבאות שלהם.
      </Typography>
    );
  return (
    <Stack divider={<Box sx={{ borderTop: 1, borderColor: "divider" }} />}>
      {people.map(({ first: r, duties, reserves }) => {
        const soon = Date.parse(r.starts_at) - Date.now() < SOON_MS;
        const count = [duties ? `${duties} ${duties === 1 ? "משימה" : "משימות"}` : null, reserves ? `${reserves} ${reserves === 1 ? "עתודה" : "עתודות"}` : null]
          .filter(Boolean)
          .join(" · ");
        return (
          <Stack key={r.soldier_id} direction="row" spacing={1} sx={{ py: 1, alignItems: "center" }}>
            <Box sx={{ flex: 1, minWidth: 0 }}>
              <Stack direction="row" spacing={0.75} sx={{ alignItems: "baseline", flexWrap: "wrap" }}>
                <Typography sx={{ fontWeight: 700 }}>{r.full_name}</Typography>
                <Typography variant="caption" sx={{ color: soon ? "error.main" : "text.secondary", fontWeight: soon ? 700 : 400 }}>
                  {dayLabel(r.starts_at)}
                </Typography>
                {!r.has_account && <Chip size="small" color="warning" variant="outlined" label="בלי חשבון" />}
              </Stack>
              <Typography variant="body2" color="text.secondary">
                {r.task_name}
                {r.role === "reserve" ? " (עתודה)" : ""} · {spanLabel(r.starts_at, r.ends_at)} · {count}
              </Typography>
            </Box>
            {staff && <DutyWhatsAppButton compact query={{ soldierId: r.soldier_id, cycleId }} name={r.full_name} onError={setError} />}
            {r.phone && (
              <Tooltip title={`התקשרות – ${formatPhone(r.phone)}`}>
                <IconButton size="small" color="primary" component="a" href={`tel:+${r.phone}`} aria-label={`התקשרות ל${r.full_name}`}>
                  <PhoneIcon fontSize="small" />
                </IconButton>
              </Tooltip>
            )}
          </Stack>
        );
      })}
    </Stack>
  );
}
