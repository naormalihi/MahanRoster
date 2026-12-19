import SearchIcon from "@mui/icons-material/Search";
import {
  Alert,
  Box,
  Button,
  Chip,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  FormControlLabel,
  InputAdornment,
  Stack,
  Switch,
  TextField,
  Typography,
  useMediaQuery,
  useTheme,
} from "@mui/material";
import { useEffect, useState } from "react";
import type { ExistingSoldier } from "../lib/roster";
import { useAuth } from "../lib/auth";
import { dayLabel } from "../lib/dates";
import { rankCandidates, ROLE_LABEL, type Candidate } from "../lib/draft";
import { reasonText } from "../lib/potential";

/**
 * מי יכול לקחת (3.11.1): after publishing, who could take this duty and why the others cannot – for
 * a duty that is filled too, read only. The answer to "why can't they swap?": the swap window shows
 * an employee only those who may take his duty, by the same rules. A name searched is shown even
 * when not eligible, with the reason.
 */
export function SlotCandidatesDialog(props: { slotId: string; title: string; starts_at: string; ends_at: string; onClose: () => void }) {
  const { api } = useAuth();
  const fullScreen = useMediaQuery(useTheme().breakpoints.down("sm"));
  const [cands, setCands] = useState<Candidate[] | null>(null);
  const [people, setPeople] = useState<Map<string, ExistingSoldier>>(new Map());
  const [q, setQ] = useState("");
  const [all, setAll] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    Promise.all([api!.slotCandidates(props.slotId), api!.soldiers()])
      .then(([c, s]) => {
        setPeople(new Map(s.map((x) => [x.id, x])));
        setCands(rankCandidates(c));
      })
      .catch((e) => setError((e as Error).message));
  }, [api, props.slotId]);

  const overlap = (c: Candidate) =>
    c.conflicts.filter((x) => Date.parse(x.starts_at) < Date.parse(props.ends_at) && Date.parse(x.ends_at) > Date.parse(props.starts_at));
  const free = (c: Candidate) => c.reasons.length === 0 && c.conflicts.length === 0 && !c.in_slot;
  const term = q.trim();
  const shown = (cands ?? []).filter((c) => (term ? people.get(c.soldier_id)?.full_name.includes(term) : all || free(c)));
  const nFree = (cands ?? []).filter(free).length;

  return (
    <Dialog open onClose={props.onClose} fullScreen={fullScreen} maxWidth="sm" fullWidth>
      <DialogTitle>
        מי יכול לקחת – {props.title}
        <Typography variant="body2" color="text.secondary">
          {dayLabel(props.starts_at)} · {cands ? `${nFree} זכאים ופנויים` : "…"}
        </Typography>
      </DialogTitle>
      <DialogContent dividers>
        <Stack spacing={1.5}>
          <Typography variant="body2" color="text.secondary">
            לפי אותם כללים של חלון ההחלפה: עובד רואה שם רק מי שזכאי ופנוי למשימה שלו. חפש שם כדי לראות למה הוא לא מופיע.
          </Typography>
          <Stack direction="row" spacing={1} sx={{ alignItems: "center", flexWrap: "wrap", gap: 1 }}>
            <TextField
              size="small"
              placeholder="חיפוש לפי שם"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              slotProps={{ input: { startAdornment: <InputAdornment position="start"><SearchIcon fontSize="small" /></InputAdornment> } }}
              sx={{ flex: 1, minWidth: 160 }}
            />
            <FormControlLabel control={<Switch checked={all || !!term} disabled={!!term} onChange={(e) => setAll(e.target.checked)} />} label="גם לא זכאים" />
          </Stack>
          {error && <Alert severity="error">{error}</Alert>}
          {!cands ? (
            !error && <Typography color="text.secondary">טוען…</Typography>
          ) : (
            <Box sx={{ border: 1, borderColor: "divider", borderRadius: 1, maxHeight: 420, overflow: "auto" }}>
              {shown.slice(0, 150).map((c) => {
                const s = people.get(c.soldier_id);
                const clash = overlap(c);
                return (
                  <Box key={c.soldier_id} sx={{ px: 1.5, py: 1, borderTop: 1, borderColor: "divider", "&:first-of-type": { borderTop: 0 } }}>
                    <Stack direction="row" spacing={1} sx={{ alignItems: "center", flexWrap: "wrap", rowGap: 0.5 }}>
                      <Typography variant="body2" sx={{ fontWeight: 600 }}>
                        {s?.full_name ?? "?"}
                      </Typography>
                      <Typography variant="caption" color="text.secondary">
                        {s?.gaf_name} · {s?.rank_name}
                      </Typography>
                      {c.in_slot ? (
                        <Chip size="small" label={`כבר ${ROLE_LABEL[c.in_slot]}`} />
                      ) : free(c) ? (
                        <Chip size="small" color="success" variant="outlined" label="זכאי ופנוי" />
                      ) : (
                        <>
                          {c.reasons.length > 0 && <Chip size="small" color="error" variant="outlined" label="לא זכאי" />}
                          {clash.length > 0 ? (
                            <Chip size="small" color="error" label="משובץ באותו זמן" />
                          ) : (
                            c.conflicts.length > 0 && <Chip size="small" color="warning" variant="outlined" label="מנוחה" />
                          )}
                        </>
                      )}
                    </Stack>
                    {(c.reasons.length > 0 || c.conflicts.length > 0) && (
                      <Typography variant="caption" color={c.reasons.length ? "error.main" : "warning.main"} component="div">
                        {c.reasons.length > 0 && reasonText(c.reasons)}
                        {c.reasons.length > 0 && c.conflicts.length > 0 && " · "}
                        {c.conflicts.length > 0 && c.conflicts.map((x) => `${x.task} ${dayLabel(x.starts_at)}`).join(", ")}
                      </Typography>
                    )}
                  </Box>
                );
              })}
              {shown.length === 0 && (
                <Typography variant="body2" color="text.secondary" sx={{ p: 2 }}>
                  {term ? "לא נמצא עובד בשם הזה." : "אין עובדים זכאים ופנויים. הפעל \"גם לא זכאים\" כדי לראות את כולם והסיבות."}
                </Typography>
              )}
            </Box>
          )}
        </Stack>
      </DialogContent>
      <DialogActions>
        <Button onClick={props.onClose}>סגירה</Button>
      </DialogActions>
    </Dialog>
  );
}
