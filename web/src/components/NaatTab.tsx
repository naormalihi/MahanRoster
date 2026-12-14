import AddIcon from "@mui/icons-material/Add";
import ArrowDownward from "@mui/icons-material/ArrowDownward";
import ArrowUpward from "@mui/icons-material/ArrowUpward";
import DeleteIcon from "@mui/icons-material/DeleteOutlined";
import { Alert, Autocomplete, Box, Button, IconButton, Paper, Stack, TextField, Typography } from "@mui/material";
import { useCallback, useEffect, useState } from "react";
import { useAuth } from "../lib/auth";
import { useLiveTick } from "../lib/live";
import { naatProblems, type NaatBoard, type NaatInput } from "../lib/naat";

const toInput = (b: NaatBoard): NaatInput[] => b.rows.map(({ id, title, soldier_id }) => ({ id, title, soldier_id }));

/** הגדרות › אחראי התחומים: the domains, who holds each (from כוח האדם) and their order. */
export function NaatTab() {
  const { api } = useAuth();
  const live = useLiveTick();
  const [board, setBoard] = useState<NaatBoard | null>(null);
  const [rows, setRows] = useState<NaatInput[] | null>(null);
  const [dirty, setDirty] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setBoard(await api!.naatBoard());
    } catch (e) {
      setError((e as Error).message);
    }
  }, [api]);
  useEffect(() => void load(), [load, live]);
  // a reload from elsewhere: take it unless in the middle of editing
  useEffect(() => {
    if (board && !dirty) setRows(toInput(board));
  }, [board, dirty]);

  if (!board || !rows) return error ? <Alert severity="error">{error}</Alert> : null;
  const byId = new Map(board.rows.map((r) => [r.id, r]));
  const vacant = board.rows.filter((r) => !r.holder_name).length;
  const noPhone = board.rows.filter((r) => r.holder_name && !r.phone);

  return (
    <Stack spacing={2} sx={{ mt: 2, maxWidth: 720 }}>
      <Typography variant="body2" color="text.secondary">
        בעלי התפקידים נוסף על התפקיד (אחראי תחום) ביחידה. העובדים רואים אותם במסך "אחראי התחומים", עם וואטסאפ וחיוג. הטלפון נלקח מכרטיס העובד בכוח אדם. תחום בלי
        אחראי לא מוצג לעובדים.
      </Typography>
      {msg && (
        <Alert severity="success" onClose={() => setMsg(null)}>
          {msg}
        </Alert>
      )}
      {error && (
        <Alert severity="error" onClose={() => setError(null)}>
          {error}
        </Alert>
      )}
      {!dirty && vacant > 0 && (
        <Alert severity="warning">{vacant === 1 ? "תחום אחד בלי אחראי" : `${vacant} תחומים בלי אחראי`} – הם לא מוצגים לעובדים.</Alert>
      )}
      {!dirty && noPhone.length > 0 && (
        <Alert severity="warning">אין טלפון בכרטיס של {noPhone.map((r) => r.holder_name).join(", ")} – עדכנו בכוח אדם.</Alert>
      )}
      <Editor
        rows={rows}
        candidates={board.candidates ?? []}
        vacantOf={(id) => (id ? byId.get(id)?.vacant ?? false : false)}
        dirty={dirty}
        onChange={(r) => {
          setRows(r);
          setDirty(true);
        }}
        onCancel={() => {
          setRows(toInput(board));
          setDirty(false);
        }}
        onSave={async () => {
          try {
            await api!.saveNaatBoard(rows);
            setDirty(false);
            setError(null);
            setMsg("נשמר");
            await load();
          } catch (e) {
            setError((e as Error).message);
          }
        }}
      />
    </Stack>
  );
}

function Editor({
  rows,
  candidates,
  vacantOf,
  dirty,
  onChange,
  onSave,
  onCancel,
}: {
  rows: NaatInput[];
  candidates: { id: string; name: string }[];
  vacantOf: (id?: string) => boolean;
  dirty: boolean;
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
              renderInput={(p) => (
                <TextField
                  {...p}
                  label="האחראי (מכוח האדם)"
                  error={!r.soldier_id && !vacantOf(r.id)}
                  helperText={vacantOf(r.id) && !r.soldier_id ? "האחראי הקודם כבר לא פעיל – צריך אחראי חדש" : !r.soldier_id ? "בלי אחראי – לא מוצג לעובדים" : undefined}
                />
              )}
            />
          </Stack>
        </Paper>
      ))}
      <Box>
        <Button startIcon={<AddIcon />} onClick={() => onChange([...rows, { title: "", soldier_id: null }])}>
          הוספת תחום
        </Button>
      </Box>
      {problems.length > 0 && <Alert severity="warning">{problems.join(" · ")}</Alert>}
      <Stack direction="row" spacing={1}>
        <Button
          variant="contained"
          disabled={!dirty || busy || problems.length > 0}
          onClick={async () => {
            setBusy(true);
            await onSave();
            setBusy(false);
          }}
        >
          שמירה
        </Button>
        {dirty && <Button onClick={onCancel}>ביטול</Button>}
      </Stack>
    </Stack>
  );
}
