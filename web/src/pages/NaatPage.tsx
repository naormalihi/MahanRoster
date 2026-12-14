import PhoneIcon from "@mui/icons-material/PhoneOutlined";
import SearchIcon from "@mui/icons-material/Search";
import WhatsAppIcon from "@mui/icons-material/WhatsApp";
import { Alert, Box, IconButton, InputAdornment, Paper, Stack, TextField, Tooltip, Typography } from "@mui/material";
import { alpha } from "@mui/material/styles";
import { useCallback, useEffect, useState } from "react";
import { useAuth } from "../lib/auth";
import { telHref, waHref } from "../lib/contacts";
import { useLiveTick } from "../lib/live";
import { naatMatches, type NaatBoard } from "../lib/naat";

/** "אחראי התחומים": who holds each domain in the unit, with WhatsApp and call – as employees see it; managed in הגדרות › אחראי התחומים. */
export default function NaatPage() {
  const { api } = useAuth();
  const live = useLiveTick();
  const [board, setBoard] = useState<NaatBoard | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [q, setQ] = useState("");

  const load = useCallback(async () => {
    try {
      setBoard(await api!.naatBoard());
    } catch (e) {
      setError((e as Error).message);
    }
  }, [api]);
  useEffect(() => void load(), [load, live]);

  if (!board) return error ? <Alert severity="error">{error}</Alert> : null;
  // the page is what employees see: domains with a holder (managing is in the settings)
  const shown = board.rows.filter((r) => r.holder_name);
  const rows = shown.filter((r) => naatMatches(r, q));

  return (
    <Stack spacing={2} sx={{ maxWidth: 720 }}>
      <Box>
        <Stack direction="row" sx={{ alignItems: "center" }}>
          <Typography variant="h1" sx={{ flex: 1 }}>
            אחראי התחומים
          </Typography>
        </Stack>
      </Box>
      {error && (
        <Alert severity="error" onClose={() => setError(null)}>
          {error}
        </Alert>
      )}

          {shown.length > 5 && (
            <TextField
              size="small"
              placeholder="חיפוש: תחום או שם"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              slotProps={{
                input: {
                  startAdornment: (
                    <InputAdornment position="start">
                      <SearchIcon fontSize="small" />
                    </InputAdornment>
                  ),
                },
              }}
            />
          )}
          <Paper variant="outlined" sx={{ px: 2, py: 0.5 }}>
            {rows.length === 0 ? (
              <Typography color="text.secondary" sx={{ py: 2 }}>
                {shown.length ? "אין תחום שמתאים לחיפוש." : board.can_manage ? "עוד אין תחומים – מוסיפים בהגדרות › אחראי התחומים." : "עוד לא הוגדרו אחראים."}
              </Typography>
            ) : (
              <Stack divider={<Box sx={{ borderTop: 1, borderColor: "divider" }} />}>
                {rows.map((r) => (
                  <Stack key={r.id} direction="row" spacing={1.5} sx={{ alignItems: "center", py: 1.5 }}>
                    {/* the domain is what people look for; the name under it */}
                    <Box sx={{ flex: 1, minWidth: 0 }}>
                      <Typography sx={{ fontWeight: 700, fontSize: 17, lineHeight: 1.3 }}>{r.title}</Typography>
                      <Typography variant="body2" color="text.secondary" noWrap>
                        {r.holder_name}
                      </Typography>
                    </Box>
                    {r.phone && (
                      <Stack direction="row" spacing={1} sx={{ flexShrink: 0 }}>
                        <Tooltip title="וואטסאפ">
                          <IconButton
                            component="a"
                            href={waHref(r.phone)}
                            target="_blank"
                            rel="noopener"
                            aria-label={`וואטסאפ ל${r.holder_name}`}
                            sx={(t) => ({ color: "success.main", bgcolor: alpha(t.palette.success.main, 0.12), "&:hover": { bgcolor: alpha(t.palette.success.main, 0.2) } })}
                          >
                            <WhatsAppIcon />
                          </IconButton>
                        </Tooltip>
                        <Tooltip title="חיוג">
                          <IconButton
                            component="a"
                            href={telHref(r.phone)}
                            aria-label={`חיוג ל${r.holder_name}`}
                            sx={(t) => ({ color: "primary.main", bgcolor: alpha(t.palette.primary.main, 0.12), "&:hover": { bgcolor: alpha(t.palette.primary.main, 0.2) } })}
                          >
                            <PhoneIcon />
                          </IconButton>
                        </Tooltip>
                      </Stack>
                    )}
                  </Stack>
                ))}
              </Stack>
            )}
          </Paper>
    </Stack>
  );
}

