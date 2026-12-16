import { EvenBar } from "../components/EvenBar";
import CalculateIcon from "@mui/icons-material/Calculate";
import { frameworkName } from "../lib/gafName";
import DownloadIcon from "@mui/icons-material/Download";
import SearchIcon from "@mui/icons-material/Search";
import {
  Alert,
  Box,
  Button,
  CircularProgress,
  Collapse,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  FormControlLabel,
  IconButton,
  InputAdornment,
  MenuItem,
  Paper,
  Stack,
  Switch,
  Tab,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableSortLabel,
  TableRow,
  Tabs,
  TextField,
  Typography,
  Chip,
  alpha,
  type Theme,
  useTheme,
} from "@mui/material";
import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { useSearchParams } from "react-router-dom";
import CloseIcon from "@mui/icons-material/Close";
import ExpandMoreIcon from "@mui/icons-material/ExpandMore";
import ExpandLessIcon from "@mui/icons-material/ExpandLess";
import type { NamedRef } from "../lib/api";
import { useAuth } from "../lib/auth";
import { useCycle } from "../lib/cycleContext";
import { useCanEdit } from "../components/ReadOnly";
import type { Cycle } from "../lib/cycles";
import {
  cellText,
  effective,
  orderByPopulation,
  exportSheets,
  heat,
  overrideProblems,
  reasonText,
  summarize,
  weekly,
  type DailyAvailability,
  type PotentialCell,
  type SnapshotSoldier,
  WHY_LABEL,
  whyRange,
  type PotentialWhy,
} from "../lib/potential";
import type { ExistingSoldier } from "../lib/roster";
import { CardList, RowCard, useNarrow } from "../components/CardList";
import { useLiveTick } from "../lib/live";

const fmt = (iso: string | null | undefined) => (iso ? iso.slice(0, 10).split("-").reverse().join("/") : "—");
const short = (iso: string) => `${Number(iso.slice(8, 10))}.${Number(iso.slice(5, 7))}`;

function Loading() {
  return (
    <Box sx={{ py: 6, display: "grid", placeItems: "center" }}>
      <CircularProgress />
    </Box>
  );
}

interface Data {
  cells: PotentialCell[];
  snapshot: SnapshotSoldier[];
  daily: DailyAvailability[] | null;
}

// ---------------------------------------------------------------------------

/** "סיום העסקה 07.02.2027 · 01.06–30.06 · 30 ימים" – the days a fraction leaves out, cause by cause */
function WhyDays({ cycleId, cell }: { cycleId: string; cell: PotentialCell }) {
  const live = useLiveTick();
  const { api } = useAuth();
  const [rows, setRows] = useState<PotentialWhy[] | null>(null);
  useEffect(() => {
    api!.potentialCellWhy(cycleId, cell.soldier_id, cell.best_task_type_id).then(setRows, () => setRows([]));
  }, [api, cycleId, cell.soldier_id, cell.best_task_type_id, live]);
  if (!rows) return <CircularProgress size={18} />;
  if (!rows.length) return null;
  const missing = cell.cycle_days - cell.available_days;
  const sum = rows.reduce((a, r) => a + r.days, 0);
  return (
    <Box sx={{ p: 1.25, borderRadius: 1.5, bgcolor: "action.hover" }}>
      <Typography variant="body2" sx={{ fontWeight: 700, mb: 0.5 }}>
        למה לא 1 – {missing} ימים חסרים
      </Typography>
      <Stack spacing={0.25}>
        {rows.map((r, i) => (
          <Typography key={i} variant="body2">
            <b>{WHY_LABEL[r.cause] ?? r.cause}</b>
            {r.detail ? ` (${r.detail})` : ""} · <span dir="ltr">{whyRange(r.from_day, r.to_day)}</span> · {r.days === 1 ? "יום אחד" : `${r.days} ימים`}
          </Typography>
        ))}
      </Stack>
      {sum > missing && (
        <Typography variant="caption" color="text.secondary">
          חלק מהימים חופפים, ולכן הסכום גדול מהימים החסרים.
        </Typography>
      )}
    </Box>
  );
}

function OverrideDialog(props: {
  cycleId: string;
  readOnly?: boolean;
  cell: PotentialCell;
  who: string;
  category: string;
  onClose: () => void;
  onSave: (value: number, reason: string) => Promise<void>;
  onClear: () => Promise<void>;
}) {
  const c = props.cell;
  const [value, setValue] = useState(String(c.override_value ?? c.value));
  const [reason, setReason] = useState(c.override_reason ?? "");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function run(f: () => Promise<void>) {
    setBusy(true);
    try {
      await f();
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  }

  return (
    <Dialog open onClose={props.onClose} maxWidth="xs" fullWidth>
      <DialogTitle>
        {props.who} · {props.category}
      </DialogTitle>
      <DialogContent dividers>
        <Stack spacing={2}>
          <Typography variant="body2">
            ערך מחושב: <b>{cellText(c.value) || "לא זכאי"}</b>
            {c.value > 0 && c.value < 1 && ` (זמין ${c.available_days} מתוך ${c.cycle_days} ימים)`}
            {c.value === 0 && c.reasons.length > 0 && ` – ${reasonText(c.reasons)}`}
          </Typography>
          {c.value > 0 && c.value < 1 && <WhyDays cycleId={props.cycleId} cell={c} />}
          {!props.readOnly && (
          <>
          <TextField
            type="number"
            label="ערך מתוקן (0 עד 1)"
            value={value}
            onChange={(e) => setValue(e.target.value)}
            slotProps={{ htmlInput: { step: 0.05, min: 0, max: 1 } }}
            autoFocus
          />
          <TextField label="נימוק" value={reason} onChange={(e) => setReason(e.target.value)} multiline minRows={2} />
          </>
          )}
          {error && <Alert severity="error">{error}</Alert>}
        </Stack>
      </DialogContent>
      <DialogActions>
        {c.override_value !== null && !props.readOnly && (
          <Button color="error" onClick={() => run(props.onClear)} disabled={busy} sx={{ ml: "auto" }}>
            החזרה לערך המחושב
          </Button>
        )}
        <Button onClick={props.onClose}>{props.readOnly ? "סגירה" : "ביטול"}</Button>
        {!props.readOnly && (
        <Button
          variant="contained"
          disabled={busy}
          onClick={() => {
            const v = Number(value);
            const p = overrideProblems(v, reason);
            if (p) return setError(p);
            void run(() => props.onSave(v, reason.trim()));
          }}
        >
          שמירה
        </Button>
        )}
      </DialogActions>
    </Dialog>
  );
}

function MatrixTab(props: {
  cycle: Cycle;
  data: Data;
  soldiers: Map<string, ExistingSoldier>;
  categories: NamedRef[];
  /** categories with a qualifying duty: everyone can do it, the qualifying come first */
  qualifyingCats?: Set<string>;
  reload: () => void;
  locked?: boolean;
}) {
  const { api } = useAuth();
  const { data, categories } = props;
  const [q, setQ] = useState("");
  const [gaf, setGaf] = useState("");
  const [onlyEligible, setOnlyEligible] = useState(true);
  const [onlyMarked, setOnlyMarked] = useState(false);
  const [editing, setEditing] = useState<PotentialCell | null>(null);
  // sort by any column – a category by its value, highest first (2.81.1); by default מסגרת, then name
  const [sort, setSort] = useState<{ key: string; dir: "asc" | "desc" }>({ key: "gaf", dir: "asc" });
  const sortBy = (key: string) =>
    setSort((cur) => (cur.key === key ? { key, dir: cur.dir === "asc" ? "desc" : "asc" } : { key, dir: key.startsWith("cat:") ? "desc" : "asc" }));
  const narrow = useNarrow();
  // "מי יכול לבצע" (3.7.4): a category picked in "סה״כ פוטנציאל" – only those who can, the most available
  // first; the others folded at the end with the reason. Kept in the address, as on the board.
  const [params, setParams] = useSearchParams();
  const pick = params.get("cat") && categories.some((c) => c.id === params.get("cat")) ? params.get("cat")! : "";
  const setPick = (id: string) =>
    setParams(
      (p) => {
        const n = new URLSearchParams(p);
        if (id && id !== pick) n.set("cat", id);
        else n.delete("cat");
        return n;
      },
      { replace: true },
    );
  const [showOut, setShowOut] = useState(false);

  const at = useMemo(() => new Map(data.cells.map((c) => [`${c.soldier_id}|${c.category_id}`, c])), [data.cells]);
  const rank = useMemo(() => new Map(data.snapshot.map((s) => [s.soldier_id, s.rank_name])), [data.snapshot]);
  const summary = summarize(data.cells, categories.map((c) => c.id));
  const gafim = [...new Set(data.snapshot.map((s) => props.soldiers.get(s.soldier_id)?.gaf_name ?? ""))].sort((a, b) => a.localeCompare(b, "he"));

  const rows = data.snapshot
    .map((s) => ({ s, info: props.soldiers.get(s.soldier_id) }))
    .filter(({ s, info }) => {
      if (q && !info?.full_name.includes(q.trim())) return false;
      if (gaf && info?.gaf_name !== gaf) return false;
      const mine = categories.map((c) => at.get(`${s.soldier_id}|${c.id}`)).filter(Boolean) as PotentialCell[];
      if (pick) {
        const c = at.get(`${s.soldier_id}|${pick}`);
        if (!c || effective(c) <= 0) return false;
      } else if (onlyEligible && !mine.some((c) => effective(c) > 0)) return false;
      if (onlyMarked && !mine.some((c) => c.override_value !== null || (effective(c) > 0 && effective(c) < 1))) return false;
      return true;
    })
    .sort((a, b) => {
      const name = (a.info?.full_name ?? "").localeCompare(b.info?.full_name ?? "", "he");
      const sign = sort.dir === "asc" ? 1 : -1;
      let d = 0;
      if (pick) {
        const v = (id: string) => effective(at.get(`${id}|${pick}`)!);
        return v(b.s.soldier_id) - v(a.s.soldier_id) || name;
      }
      if (sort.key === "gaf") d = (a.info?.gaf_name ?? "").localeCompare(b.info?.gaf_name ?? "", "he");
      else if (sort.key === "rank") d = (rank.get(a.s.soldier_id) ?? "").localeCompare(rank.get(b.s.soldier_id) ?? "", "he", { numeric: true });
      else if (sort.key.startsWith("cat:")) {
        const cat = sort.key.slice(4);
        const v = (id: string) => {
          const c = at.get(`${id}|${cat}`);
          return c ? effective(c) : -1;
        };
        d = v(a.s.soldier_id) - v(b.s.soldier_id);
      } else return sign * name;
      return sign * d || name;
    });
  const picked = categories.find((c) => c.id === pick);
  const out = pick
    ? data.snapshot
        .map((s) => ({ s, info: props.soldiers.get(s.soldier_id), cell: at.get(`${s.soldier_id}|${pick}`) }))
        .filter(({ info, cell }) => (!q || info?.full_name.includes(q.trim())) && (!gaf || info?.gaf_name === gaf) && !(cell && effective(cell) > 0))
        .sort((a, b) => (a.info?.full_name ?? "").localeCompare(b.info?.full_name ?? "", "he"))
    : [];
  const pickedBar = picked && (
    <Paper variant="outlined" sx={{ px: 1.5, py: 0.75, display: "flex", alignItems: "center", gap: 1, borderColor: "primary.main" }}>
      <Typography variant="body2" sx={{ flex: 1 }}>
        <b>{picked.name}</b> · {rows.length} יכולים לבצע{out.length ? ` · ${out.length} לא` : ""}
      </Typography>
      <IconButton size="small" aria-label="ביטול הסינון" onClick={() => setPick("")}>
        <CloseIcon fontSize="small" />
      </IconButton>
    </Paper>
  );
  const outList = pick && out.length > 0 && (
    <Paper variant="outlined">
      <Button fullWidth onClick={() => setShowOut((v) => !v)} endIcon={showOut ? <ExpandLessIcon /> : <ExpandMoreIcon />} sx={{ justifyContent: "space-between", px: 1.5 }} color="inherit">
        לא זכאים ({out.length})
      </Button>
      <Collapse in={showOut} unmountOnExit>
        <Stack sx={{ px: 1.5, pb: 1 }} divider={<Box sx={{ borderTop: 1, borderColor: "divider" }} />}>
          {out.map(({ s, info, cell }) => (
            <Box key={s.soldier_id} sx={{ py: 0.75, cursor: cell ? "pointer" : undefined }} onClick={() => cell && setEditing(cell)}>
              <Typography variant="body2">
                {info?.full_name ?? "—"}{" "}
                <Typography component="span" variant="caption" color="text.secondary">
                  {frameworkName(info?.gaf_name)} · {rank.get(s.soldier_id) ?? ""}
                </Typography>
              </Typography>
              <Typography variant="caption" color="text.secondary" dir="auto">
                {cell ? (cell.override_value !== null ? `תוקן ידנית ל-0 – ${cell.override_reason}` : reasonText(cell.reasons) || "לא זכאי") : "לא זכאי"}
              </Typography>
            </Box>
          ))}
        </Stack>
      </Collapse>
    </Paper>
  );
  const head = (key: string, label: ReactNode, sx?: object) => (
    <TableCell key={key} sx={sx} sortDirection={sort.key === key ? sort.dir : false}>
      <TableSortLabel active={sort.key === key} direction={sort.key === key ? sort.dir : key.startsWith("cat:") ? "desc" : "asc"} onClick={() => sortBy(key)}>
        {label}
      </TableSortLabel>
    </TableCell>
  );

  const cellSx = (c: PotentialCell | undefined) => {
    if (!c) return {};
    const v = effective(c);
    return {
      textAlign: "center" as const,
      cursor: "pointer",
      fontVariantNumeric: "tabular-nums",
      bgcolor: (t: Theme) => (v === 1 ? alpha(t.palette.success.main, 0.16) : v > 0 ? alpha(t.palette.warning.main, 0.18) : undefined),
      outline: c.override_value !== null ? "2px solid #e8700f" : undefined,
      outlineOffset: -3,
      "&:hover": { bgcolor: "action.hover" },
    };
  };
  const cellTitle = (c: PotentialCell) => {
    const parts: string[] = [];
    if (c.value === 0) parts.push(reasonText(c.reasons) || "לא זכאי");
    else if (c.value < 1) parts.push(`זמין ${c.available_days} מתוך ${c.cycle_days} ימים`);
    if (c.override_value !== null) parts.push(`תוקן ידנית (מחושב: ${cellText(c.value) || "0"}) – ${c.override_reason}`);
    return parts.join("\n");
  };

  return (
    <Stack spacing={2}>
      <EvenBar
        narrow={narrow}
        items={[
          {
            wide: true,
            node: (
              <TextField
                key="q"
                size="small"
                placeholder="חיפוש לפי שם"
                value={q}
                onChange={(e) => setQ(e.target.value)}
                slotProps={{ input: { startAdornment: <InputAdornment position="start"><SearchIcon fontSize="small" /></InputAdornment> } }}
              />
            ),
          },
          <TextField key="g" select size="small" label="מסגרת" value={gaf} onChange={(e) => setGaf(e.target.value)} sx={{ minWidth: 140 }} slotProps={{ inputLabel: { shrink: true }, select: { displayEmpty: true } }}>
            <MenuItem value="">כל המסגרות</MenuItem>
            {gafim.map((g) => (
              <MenuItem key={g} value={g}>
                {frameworkName(g)}
              </MenuItem>
            ))}
          </TextField>,
          ...(narrow
            ? [
                <TextField
                  key="s"
                  select
                  size="small"
                  label="מיון"
                  value={sort.key}
                  onChange={(e) => setSort({ key: e.target.value, dir: e.target.value.startsWith("cat:") ? "desc" : "asc" })}
                >
                  <MenuItem value="gaf">מסגרת</MenuItem>
                  <MenuItem value="name">שם</MenuItem>
                  <MenuItem value="rank">דרגה</MenuItem>
                  {categories.map((c) => (
                    <MenuItem key={c.id} value={`cat:${c.id}`}>
                      {c.name} – הזמינים קודם
                    </MenuItem>
                  ))}
                </TextField>,
              ]
            : []),
          <FormControlLabel key="e" control={<Switch checked={onlyEligible} onChange={(e) => setOnlyEligible(e.target.checked)} />} label="רק זכאים" />,
          <FormControlLabel key="m" control={<Switch checked={onlyMarked} onChange={(e) => setOnlyMarked(e.target.checked)} />} label={narrow ? "חלקיים ומתוקנים" : "רק חלקיים ומתוקנים"} />,
        ]}
      />
      <Typography variant="body2" color="text.secondary">
        {narrow
          ? "ירוק = זמין לכל המחזור · כתום = לחלק מהמחזור (השבר) · מסגרת כתומה = תוקן ידנית. לחיצה על קטגוריה פותחת תיקון."
          : "1 = זמין לכל המחזור · ריק = לא זכאי · שבר = חלק המחזור שבו זמין. מסגרת כתומה = תוקן ידנית. מעבר עם העכבר מראה את הסיבה; לחיצה על תא פותחת תיקון."}
      </Typography>
      {narrow ? (
        <>
          <Paper variant="outlined" sx={{ p: 1.25, bgcolor: (t) => alpha(t.palette.primary.main, 0.1) }}>
            <Typography variant="subtitle2" sx={{ mb: 0.5 }}>
              סה״כ פוטנציאל
            </Typography>
            <Stack direction="row" sx={{ gap: 0.75, flexWrap: "wrap" }}>
              {summary.map((x) => (
                <Chip
                  key={x.category_id}
                  size="small"
                  clickable
                  onClick={() => setPick(x.category_id)}
                  color={pick === x.category_id ? "primary" : "default"}
                  sx={pick === x.category_id ? undefined : { bgcolor: "background.paper" }}
                  label={`${categories.find((c) => c.id === x.category_id)?.name ?? ""} · ${x.total}`}
                />
              ))}
            </Stack>
            <Typography variant="caption" color="text.secondary" sx={{ display: "block", mt: 0.5 }}>
              לחיצה על משימה – מי יכול לבצע אותה
            </Typography>
          </Paper>
          {pickedBar}
          <CardList>
            {rows.map(({ s, info }) => {
              if (picked) {
                const cell = at.get(`${s.soldier_id}|${picked.id}`)!;
                const v = effective(cell);
                return (
                  <RowCard
                    key={s.soldier_id}
                    title={info?.full_name ?? "—"}
                    sub={`${frameworkName(info?.gaf_name)} · ${rank.get(s.soldier_id) ?? ""}`}
                    lines={[
                      <Stack key="v" component="span" direction="row" sx={{ gap: 0.5, mt: 0.25, alignItems: "center" }}>
                        <Chip
                          size="small"
                          label={`${picked.name} ${cellText(v) || "0"}`}
                          title={cellTitle(cell)}
                          onClick={() => setEditing(cell)}
                          sx={{
                            bgcolor: (t) => (v === 1 ? alpha(t.palette.success.main, 0.16) : alpha(t.palette.warning.main, 0.18)),
                            border: cell.override_value !== null ? "2px solid #e8700f" : undefined,
                          }}
                        />
                        {v < 1 && (
                          <Typography component="span" variant="caption" color="text.secondary">
                            {cell.override_value !== null ? "תוקן ידנית" : `זמין ${cell.available_days} מתוך ${cell.cycle_days} ימים`}
                          </Typography>
                        )}
                      </Stack>,
                    ]}
                  />
                );
              }
              const cells = categories.map((c) => ({ c, cell: at.get(`${s.soldier_id}|${c.id}`) })).filter((x) => x.cell) as { c: NamedRef; cell: PotentialCell }[];
              const open = cells.filter((x) => effective(x.cell) > 0 || x.cell.override_value !== null);
              const closed = cells.filter((x) => !(effective(x.cell) > 0 || x.cell.override_value !== null));
              return (
                <RowCard
                  key={s.soldier_id}
                  title={info?.full_name ?? "—"}
                  sub={`${frameworkName(info?.gaf_name)} · ${rank.get(s.soldier_id) ?? ""}`}
                  lines={[
                    <Stack key="o" component="span" direction="row" sx={{ gap: 0.5, flexWrap: "wrap", mt: 0.25 }}>
                      {open.length === 0 && "לא זכאי לאף קטגוריה"}
                      {open.map(({ c, cell }) => {
                        const v = effective(cell);
                        return (
                          <Chip
                            key={c.id}
                            size="small"
                            label={`${c.name} ${cellText(v) || "0"}`}
                            title={cellTitle(cell)}
                            onClick={() => setEditing(cell)}
                            sx={{
                              bgcolor: (t) => (v === 1 ? alpha(t.palette.success.main, 0.16) : v > 0 ? alpha(t.palette.warning.main, 0.18) : undefined),
                              border: cell.override_value !== null ? "2px solid #e8700f" : undefined,
                            }}
                          />
                        );
                      })}
                    </Stack>,
                    closed.length > 0 && (
                      <Stack key="c" component="span" direction="row" sx={{ gap: 0.5, flexWrap: "wrap", mt: 0.5, alignItems: "center" }}>
                        <Typography component="span" variant="caption" color="text.secondary">
                          לא זכאי:
                        </Typography>
                        {closed.map(({ c, cell }) => (
                          <Chip key={c.id} size="small" variant="outlined" label={c.name} title={cellTitle(cell)} onClick={() => setEditing(cell)} />
                        ))}
                      </Stack>
                    ),
                  ]}
                />
              );
            })}
          </CardList>
          {outList}
        </>
      ) : (
      <>
      {pickedBar}
      <TableContainer component={Paper} variant="outlined" sx={{ maxHeight: "70vh" }}>
        <Table size="small" stickyHeader>
          <TableHead>
            <TableRow>
              {head("name", "עובד", { whiteSpace: "nowrap" })}
              {head("gaf", "מסגרת", { whiteSpace: "nowrap" })}
              {head("rank", "דרגה", { whiteSpace: "nowrap" })}
              {categories.map((c) =>
                head(
                  `cat:${c.id}`,
                  <Box component="span" sx={{ display: "inline-block", textAlign: "center" }}>
                    {c.name}
                    {props.qualifyingCats?.has(c.id) && (
                      <Typography component="span" variant="caption" color="text.secondary" sx={{ display: "block" }} title="פתוחה לכולם; משרתי הורה ובעלי פטור מזכה משובצים בעדיפות">
                        מזכה – עדיפות לזכאים
                      </Typography>
                    )}
                  </Box>,
                  { textAlign: "center", whiteSpace: "nowrap" },
                ),
              )}
            </TableRow>
            <TableRow>
              <TableCell colSpan={3} sx={{ top: 37, fontWeight: 700, bgcolor: (t) => alpha(t.palette.primary.main, 0.1) }}>
                סה״כ פוטנציאל
              </TableCell>
              {summary.map((s) => (
                <TableCell
                  key={s.category_id}
                  onClick={() => setPick(s.category_id)}
                  sx={{
                    top: 37,
                    textAlign: "center",
                    fontWeight: 700,
                    cursor: "pointer",
                    bgcolor: (t) => alpha(t.palette.primary.main, pick === s.category_id ? 0.35 : 0.1),
                    "&:hover": { bgcolor: (t) => alpha(t.palette.primary.main, 0.25) },
                  }}
                  title={`${s.full} מלאים · ${s.partial} חלקיים · ${s.overrides} תיקונים\nלחיצה – מי יכול לבצע`}
                >
                  {s.total}
                </TableCell>
              ))}
            </TableRow>
          </TableHead>
          <TableBody>
            {rows.map(({ s, info }) => (
              <TableRow key={s.soldier_id} hover>
                <TableCell sx={{ whiteSpace: "nowrap" }}>{info?.full_name ?? "—"}</TableCell>
                <TableCell sx={{ whiteSpace: "nowrap" }}>{frameworkName(info?.gaf_name)}</TableCell>
                <TableCell sx={{ whiteSpace: "nowrap" }}>{rank.get(s.soldier_id)}</TableCell>
                {categories.map((c) => {
                  const cell = at.get(`${s.soldier_id}|${c.id}`);
                  return (
                    <TableCell key={c.id} sx={cellSx(cell)} title={cell ? cellTitle(cell) : undefined} onClick={() => cell && setEditing(cell)}>
                      {cell ? cellText(effective(cell)) : ""}
                    </TableCell>
                  );
                })}
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </TableContainer>
      {outList}
      </>
      )}
      <Typography variant="caption" color="text.secondary">
        {rows.length} עובדים מוצגים מתוך {data.snapshot.length} במחזור.
      </Typography>
      {editing && (
        <OverrideDialog
          cycleId={props.cycle.id}
          readOnly={props.locked}
          cell={editing}
          who={props.soldiers.get(editing.soldier_id)?.full_name ?? ""}
          category={categories.find((c) => c.id === editing.category_id)?.name ?? ""}
          onClose={() => setEditing(null)}
          onSave={async (v, r) => {
            await api!.setPotentialOverride(props.cycle.id, editing.soldier_id, editing.category_id, v, r);
            setEditing(null);
            props.reload();
          }}
          onClear={async () => {
            await api!.clearPotentialOverride(props.cycle.id, editing.soldier_id, editing.category_id);
            setEditing(null);
            props.reload();
          }}
        />
      )}
    </Stack>
  );
}

function HeatTab({ daily, categories }: { daily: DailyAvailability[] | null; categories: NamedRef[] }) {
  if (!daily) return <Loading />;
  const rows = categories.map((c) => ({ c, weeks: weekly(daily, c.id) })).filter((r) => r.weeks.length);
  const weeks = rows[0]?.weeks.map((w) => w.week_start) ?? [];
  const dark = useTheme().palette.mode === "dark";
  // red (weak) to green; deep shades on a dark background so the white numbers stay readable
  const color = (t: number) => `hsl(${Math.round(t * 120)}, ${dark ? 45 : 60}%, ${dark ? 22 + t * 6 : 88 - t * 8}%)`;
  return (
    <Stack spacing={2}>
      <Typography variant="body2" color="text.secondary">
        בכל תא: כמה עובדים זמינים לקטגוריה ביום הכי חלש של השבוע (אחרי היעדרויות, פטורים, תחילת וסיום העסקה). אדום = השבועות החלשים של אותה קטגוריה.
        התיקונים הידניים במטריצה לא נכללים כאן.
      </Typography>
      <TableContainer component={Paper} variant="outlined">
        <Table size="small" sx={{ "& td, & th": { px: 0.75 } }}>
          <TableHead>
            <TableRow>
              <TableCell sx={{ position: "sticky", insetInlineStart: 0, bgcolor: "background.paper", zIndex: 2 }}>קטגוריה</TableCell>
              {weeks.map((w) => (
                <TableCell key={w} sx={{ textAlign: "center", fontSize: 12, whiteSpace: "nowrap" }}>
                  {short(w)}
                </TableCell>
              ))}
            </TableRow>
          </TableHead>
          <TableBody>
            {rows.map(({ c, weeks: ws }) => {
              const all = ws.map((w) => w.min);
              return (
                <TableRow key={c.id}>
                  <TableCell sx={{ whiteSpace: "nowrap", position: "sticky", insetInlineStart: 0, bgcolor: "background.paper", zIndex: 1, fontWeight: 600 }}>{c.name}</TableCell>
                  {ws.map((w) => (
                    <TableCell
                      key={w.week_start}
                      title={`שבוע שמתחיל ב-${fmt(w.week_start)}: ${w.min} זמינים ביום החלש (${fmt(w.worst_day)})`}
                      sx={{ textAlign: "center", bgcolor: color(heat(w.min, all)), fontVariantNumeric: "tabular-nums" }}
                    >
                      {w.min}
                    </TableCell>
                  ))}
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </TableContainer>
    </Stack>
  );
}

// ---------------------------------------------------------------------------

export function PotentialPage() {
  const live = useLiveTick();
  const narrow = useNarrow();
  const { api } = useAuth();
  const [cycles, setCycles] = useState<Cycle[] | null>(null);
  const { cycleId, reload: reloadCycle, locked } = useCycle();
  const canEdit = useCanEdit();
  const [soldiers, setSoldiers] = useState<Map<string, ExistingSoldier>>(new Map());
  // categories with a qualifying duty (ממלכ"ת יום): open to all, priority to the qualifying
  const [qualifyingCats, setQualifyingCats] = useState<Set<string>>(new Set());
  const [categories, setCategories] = useState<NamedRef[]>([]);
  const [data, setData] = useState<Data | null>(null);
  const [tab, setTab] = useState<"matrix" | "heat">("matrix");
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadCycles = useCallback(async () => {
    const [c, s, cats, types] = await Promise.all([
      api!.cycles(),
      api!.soldiers(),
      api!.dutyCategories(),
      api!.taskTypes().catch(() => []),
    ]);
    setQualifyingCats(new Set(types.filter((t) => t.qualifying_duty && t.category_id).map((t) => t.category_id!)));
    setCycles(c);
    setSoldiers(new Map(s.map((x) => [x.id, x])));
    setCategories(cats);
    return c;
  }, [api]);

  useEffect(() => {
    loadCycles().catch((e) => setError((e as Error).message));
  }, [loadCycles, live]);

  const cycle = cycles?.find((c) => c.id === cycleId);
  const computed = !!cycle?.potential_computed_at;

  const loadData = useCallback(async () => {
    if (!cycleId) return;
    try {
      // a live reload keeps the daily view shown until the new one is in
      const [cells, snapshot] = await Promise.all([api!.potentialMatrix(cycleId), api!.snapshotSoldiers(cycleId)]);
      setData((d) => ({ cells, snapshot, daily: d?.daily ?? null }));
      const daily = await api!.potentialDaily(cycleId);
      setData((d) => (d ? { ...d, daily } : d));
    } catch (e) {
      setError((e as Error).message);
    }
  }, [api, cycleId]);

  useEffect(() => setData(null), [cycleId]); // another cycle: start empty
  useEffect(() => {
    if (computed) void loadData();
    else setData(null);
  }, [computed, loadData, live]);

  // Only categories with at least one active duty show up in the matrix.
  const shownCategories = useMemo(() => {
    const used = new Set(data?.cells.map((c) => c.category_id));
    // the mandatory employees' categories first, then the officers' and career (2.81.2)
    return orderByPopulation(categories.filter((c) => used.has(c.id)), data?.cells ?? [], data?.snapshot ?? []);
  }, [categories, data]);

  async function compute() {
    setBusy(true);
    setConfirm(false);
    setError(null);
    try {
      await api!.computePotential(cycleId);
      await loadCycles();
      void reloadCycle();
      await loadData();
    } catch (e) {
      setError((e as Error).message);
    }
    setBusy(false);
  }

  async function exportToBase() {
    if (!data || !cycle) return;
    const XLSX = await import("xlsx");
    const rank = new Map(data.snapshot.map((s) => [s.soldier_id, s.rank_name]));
    const list = data.snapshot.map((s) => {
      const info = soldiers.get(s.soldier_id);
      return { id: s.soldier_id, full_name: info?.full_name ?? "", gaf_name: info?.gaf_name ?? "", rank_name: rank.get(s.soldier_id) ?? "" };
    });
    const { summaryRows, nameRows } = exportSheets(list, shownCategories, data.cells, cycle.name);
    const wb = XLSX.utils.book_new();
    wb.Workbook = { Views: [{ RTL: true }] };
    const s1 = XLSX.utils.aoa_to_sheet(summaryRows);
    s1["!cols"] = [{ wch: 22 }, { wch: 14 }, { wch: 18 }, { wch: 14 }];
    const s2 = XLSX.utils.aoa_to_sheet(nameRows);
    s2["!cols"] = [{ wch: 22 }, { wch: 16 }, { wch: 10 }, ...shownCategories.map(() => ({ wch: 12 }))];
    XLSX.utils.book_append_sheet(wb, s1, "סיכום");
    XLSX.utils.book_append_sheet(wb, s2, "רשימה שמית");
    XLSX.writeFile(wb, `פוטנציאל-${cycle.start_date}.xlsx`);
  }

  if (error && !cycles) return <Alert severity="error">{error}</Alert>;
  if (!cycles) return <Loading />;

  return (
    <Stack spacing={2}>
      {error && <Alert severity="error">{error}</Alert>}
      {!cycle ? (
        <Alert severity="info">צריך קודם ליצור מחזור בניהול המחזורים.</Alert>
      ) : !computed ? (
        <Paper variant="outlined" sx={{ p: { xs: 2, sm: 3 }, maxWidth: 720 }}>
          <Stack spacing={2}>
            <Typography variant="h2">חישוב פוטנציאל ל{cycle.name}</Typography>
            <Typography variant="body2">
              המערכת תחשב לכל עובד פעיל, לכל קטגוריית משימה, אם הוא זכאי ולאיזה חלק מהמחזור הוא זמין. הדרגה, האוכלוסייה, משרת הורה והפטור המזכה
              ננעלים ברגע החישוב וחלים על כל המחזור.
            </Typography>
            <Typography variant="body2" color="text.secondary">
              לפני החישוב כדאי לטעון קובץ כוח אדם עדכני ולאשר את הפטורים. אפשר לחשב שוב בהמשך.
            </Typography>
            <Box>
              <Button variant="contained" startIcon={busy ? <CircularProgress size={18} color="inherit" /> : <CalculateIcon />} onClick={compute} disabled={busy}>
                חישוב פוטנציאל
              </Button>
            </Box>
          </Stack>
        </Paper>
      ) : (
        <>
          <Stack direction={narrow ? "column" : "row"} spacing={1} sx={{ alignItems: narrow ? "stretch" : "center", flexWrap: "wrap", gap: 1 }}>
            <Typography variant="body2" color="text.secondary" sx={{ flex: 1, minWidth: 220 }}>
              חושב ב-{new Date(cycle.potential_computed_at!).toLocaleString("he-IL", { dateStyle: "short", timeStyle: "short" })}. הדרגות והאוכלוסיות
              נעולות למחזור; היעדרויות ופטורים שנוספו מאז כבר נכללים.
              {locked && " המחזור פורסם, ולכן הפוטנציאל נעול: אין חישוב מחדש ואין תיקון תאים."}
            </Typography>
            <EvenBar
              narrow={narrow}
              items={[
                !locked && (
                  <Button key="c" variant="outlined" startIcon={<CalculateIcon />} onClick={() => setConfirm(true)} disabled={busy}>
                    חישוב מחדש
                  </Button>
                ),
                locked
                  ? { node: <Button data-read variant="contained" startIcon={<DownloadIcon />} onClick={exportToBase} disabled={!data}>ייצוא לארגון</Button>, wide: true }
                  : (
                    <Button key="x" data-read variant="contained" startIcon={<DownloadIcon />} onClick={exportToBase} disabled={!data}>
                      ייצוא לארגון
                    </Button>
                  ),
              ]}
            />
          </Stack>
          <Tabs value={tab} onChange={(_, v) => setTab(v)}>
            <Tab value="matrix" label="מטריצה" />
            <Tab value="heat" label="זמינות לפי שבוע" />
          </Tabs>
          {!data ? (
            <Loading />
          ) : tab === "matrix" ? (
            <MatrixTab cycle={cycle} data={data} soldiers={soldiers} categories={shownCategories} qualifyingCats={qualifyingCats} reload={loadData} locked={locked || !canEdit} />
          ) : (
            <HeatTab daily={data.daily} categories={shownCategories} />
          )}
        </>
      )}
      <Dialog open={confirm} onClose={() => setConfirm(false)} maxWidth="xs" fullWidth>
        <DialogTitle>חישוב מחדש</DialogTitle>
        <DialogContent dividers>
          <Typography variant="body2">
            הדרגות, האוכלוסיות ומשרתי ההורה יינעלו מחדש לפי הנתונים של היום. התיקונים הידניים במטריצה נשמרים. אם הפוטנציאל כבר נשלח לארגון, ייתכן
            שיהיה צריך לשלוח אותו שוב.
          </Typography>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setConfirm(false)}>ביטול</Button>
          <Button variant="contained" onClick={compute}>
            חישוב מחדש
          </Button>
        </DialogActions>
      </Dialog>
    </Stack>
  );
}
