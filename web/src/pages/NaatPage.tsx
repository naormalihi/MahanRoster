import AddIcon from "@mui/icons-material/Add";
import ArrowDownward from "@mui/icons-material/ArrowDownward";
import ArrowUpward from "@mui/icons-material/ArrowUpward";
import DeleteIcon from "@mui/icons-material/DeleteOutlined";
import EditIcon from "@mui/icons-material/EditOutlined";
import PhoneIcon from "@mui/icons-material/PhoneOutlined";
import SearchIcon from "@mui/icons-material/Search";
import WhatsAppIcon from "@mui/icons-material/WhatsApp";
import {
  Alert,
  Autocomplete,
  Box,
  Button,
  Chip,
  IconButton,
  InputAdornment,
  Paper,
  Stack,
  TextField,
  Tooltip,
  Typography,
} from "@mui/material";
import { useCallback, useEffect, useState } from "react";
import { useAuth } from "../lib/auth";
import { telHref, waHref } from "../lib/contacts";
import { useLiveTick } from "../lib/live";
import { NAAT_ABOUT_MAX, naatMatches, naatProblems, type NaatBoard, type NaatInput } from "../lib/naat";
import { formatPhone } from "../lib/phone";

/** "לוח האחראים": who holds each נע"ת in the unit, with WhatsApp and call. אחראי השיבוצים and מפקד היחידה edit it here. */
export default function NaatPage() {
  const { api } = useAuth();
  const live = useLiveTick();
  const [board, setBoard] = useState<NaatBoard | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [q, setQ] = useState("");
  const [editing, setEditing] = useState<NaatInput[] | null>(null);

  const load = useCallback(async () => {
    try {
      setBoard(await api!.naatBoard());
    } catch (e) {
      setError((e as Error).message);
    }
  }, [api]);
  useEffect(() => void load(), [load, live]);

  if (!board) return error ? <Alert severity="error">{error}</Alert> : null;
  const rows = board.rows.filter((r) => naatMatches(r, q));
  const vacant = board.rows.filter((r) => !r.holder_name).length;

  return (
    <Stack spacing={2} sx={{ maxWidth: 720 }}>
      <Box>
        <Stack direction="row" sx={{ alignItems: "center" }}>
          <Typography variant="h1" sx={{ flex: 1 }}>
            לוח האחראים
          </Typography>
          {board.can_manage && !editing && (
            <Button startIcon={<EditIcon />} onClick={() => setEditing(board.rows.map(({ id, title, about, soldier_id }) => ({ id, title, about, soldier_id })))}>
              עריכה
            </Button>
          )}
        </Stack>
        <Typography variant="body2" color="text.secondary">
          בעלי התפקידים נוסף על התפקיד (נע״ת) ביחידה – למי פונים בכל תחום.
        </Typography>
      </Box>
      {error && (
        <Alert severity="error" onClose={() => setError(null)}>
          {error}
        </Alert>
      )}
      {board.can_manage && !editing && vacant > 0 && (
        <Alert severity="warning">
          {vacant === 1 ? "תחום אחד בלי אחראי" : `${vacant} תחומים בלי אחראי`} – הם לא מוצגים לעובדים.
        </Alert>
      )}

      {editing ? (
        <Editor
          rows={editing}
          candidates={board.candidates ?? []}
          onChange={setEditing}
          onCancel={() => setEditing(null)}
          onSave={async () => {
            try {
              await api!.saveNaatBoard(editing);
              setEditing(null);
              setError(null);
              await load();
            } catch (e) {
              setError((e as Error).message);
            }
          }}
        />
      ) : (
        <>
          {board.rows.length > 5 && (
            <TextField
              size="small"
              placeholder="חיפוש: תחום או שם (רכב, בינוי…)"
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
                {board.rows.length ? "אין תחום שמתאים לחיפוש." : board.can_manage ? "עוד אין תחומים – \"עריכה\" כדי להוסיף." : "עוד לא הוגדרו אחראים."}
              </Typography>
            ) : (
              <Stack divider={<Box sx={{ borderTop: 1, borderColor: "divider" }} />}>
                {rows.map((r) => (
                  <Stack key={r.id} direction="row" spacing={1} sx={{ alignItems: "center", py: 1.25 }}>
                    <Box sx={{ flex: 1, minWidth: 0 }}>
                      <Typography variant="caption" color="primary" sx={{ fontWeight: 700, display: "block" }}>
                        {r.title}
                      </Typography>
                      <Typography sx={{ fontWeight: 600 }}>
                        {r.holder_name ?? (
                          <Chip size="small" color="warning" variant="outlined" label={r.vacant ? "צריך אחראי חדש" : "אין אחראי"} />
                        )}
                      </Typography>
                      {r.about && (
                        <Typography variant="body2" color="text.secondary">
                          {r.about}
                        </Typography>
                      )}
                      {board.can_manage && r.holder_name && !r.phone && (
                        <Typography variant="caption" color="warning.main">
                          אין טלפון בכרטיס שלו בכוח אדם
                        </Typography>
                      )}
                      {r.phone && (
                        <Typography variant="caption" color="text.secondary" dir="ltr" sx={{ display: "block", textAlign: "right" }}>
                          {formatPhone(r.phone)}
                        </Typography>
                      )}
                    </Box>
                    {r.phone && (
                      <>
                        <Tooltip title="וואטסאפ">
                          <IconButton color="success" component="a" href={waHref(r.phone)} target="_blank" rel="noopener" aria-label={`וואטסאפ ל${r.holder_name}`}>
                            <WhatsAppIcon />
                          </IconButton>
                        </Tooltip>
                        <Tooltip title="חיוג">
                          <IconButton color="primary" component="a" href={telHref(r.phone)} aria-label={`חיוג ל${r.holder_name}`}>
                            <PhoneIcon />
                          </IconButton>
                        </Tooltip>
                      </>
                    )}
                  </Stack>
                ))}
              </Stack>
            )}
          </Paper>
        </>
      )}
    </Stack>
  );
}

function Editor({
  rows,
  candidates,
  onChange,
  onSave,
  onCancel,
}: {
  rows: NaatInput[];
  candidates: { id: string; name: string }[];
  onChange: (rows: NaatInput[]) => void;
  onSave: () => Promise<void>;
  onCancel: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const set = (i: number, p: Partial<NaatInput>) => onChange(rows.map((r, k) => (k === i ? { ...r, ...p } : r)));
  const move = (i: number, d: number) => {
    const o = [...rows];
    [o[i], o[i + d]] = [o[i + d], o[i]];
    onChange(o);
  };
  const problems = naatProblems(rows);
  return (
    <Stack spacing={1.5}>
      {rows.map((r, i) => (
        <Paper key={r.id ?? `new-${i}`} variant="outlined" sx={{ p: 1.5 }}>
          <Stack spacing={1.25}>
            <Stack direction="row" spacing={1} sx={{ alignItems: "center" }}>
              <TextField
                size="small"
                label="תחום"
                placeholder="אחראי רכב"
                value={r.title}
                onChange={(e) => set(i, { title: e.target.value })}
                sx={{ flex: 1 }}
                slotProps={{ htmlInput: { maxLength: 60 } }}
              />
              <IconButton size="small" aria-label="למעלה" disabled={i === 0} onClick={() => move(i, -1)}>
                <ArrowUpward fontSize="small" />
              </IconButton>
              <IconButton size="small" aria-label="למטה" disabled={i === rows.length - 1} onClick={() => move(i, 1)}>
                <ArrowDownward fontSize="small" />
              </IconButton>
              <IconButton size="small" aria-label="מחיקה" onClick={() => onChange(rows.filter((_, k) => k !== i))}>
                <DeleteIcon fontSize="small" />
              </IconButton>
            </Stack>
            <Autocomplete
              size="small"
              options={candidates}
              value={candidates.find((c) => c.id === r.soldier_id) ?? null}
              onChange={(_, v) => set(i, { soldier_id: v?.id ?? null })}
              getOptionLabel={(c) => c.name}
              renderInput={(p) => <TextField {...p} label="האחראי (מכוח האדם)" />}
            />
            <TextField
              size="small"
              label="במה פונים אליו"
              placeholder="רכבי היחידה, טפסים ודלק"
              value={r.about ?? ""}
              onChange={(e) => set(i, { about: e.target.value || null })}
              helperText={`${(r.about ?? "").length}/${NAAT_ABOUT_MAX}`}
              error={(r.about ?? "").length > NAAT_ABOUT_MAX}
            />
          </Stack>
        </Paper>
      ))}
      <Box>
        <Button startIcon={<AddIcon />} onClick={() => onChange([...rows, { title: "", about: null, soldier_id: null }])}>
          הוספת תחום
        </Button>
      </Box>
      {problems.length > 0 && <Alert severity="warning">{problems.join(" · ")}</Alert>}
      <Stack direction="row" spacing={1}>
        <Button
          variant="contained"
          disabled={busy || problems.length > 0}
          onClick={async () => {
            setBusy(true);
            await onSave();
            setBusy(false);
          }}
        >
          שמירה
        </Button>
        <Button onClick={onCancel}>ביטול</Button>
      </Stack>
    </Stack>
  );
}
