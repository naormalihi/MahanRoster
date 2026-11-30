/** "נעתים": the נע"ת holders of the unit (נוסף על תפקיד) – one per domain, picked from כוח האדם. */

export interface NaatRow {
  id: string;
  /** "אחראי בינוי" */
  title: string;
  soldier_id: string | null;
  /** the holder, as on his card; null when none or no longer active */
  holder_name: string | null;
  /** 9725XXXXXXXX from his card, or null */
  phone: string | null;
  /** the holder left / was deactivated: a new one is needed */
  vacant: boolean;
}

export interface NaatBoard {
  rows: NaatRow[];
  /** אחראי השיבוצים and מפקד היחידה */
  can_manage: boolean;
  /** only for managers: active soldiers to pick from */
  candidates?: { id: string; name: string }[];
}

export type NaatInput = Pick<NaatRow, "title" | "soldier_id"> & { id?: string };

/** What is wrong with the list before saving (empty = fine). */
export function naatProblems(list: NaatInput[]): string[] {
  const out: string[] = [];
  list.forEach((r, i) => {
    if (!r.title.trim()) out.push(`שורה ${i + 1}: חסר שם תחום`);
  });
  const titles = list.map((r) => r.title.trim()).filter(Boolean);
  const dup = titles.find((t, i) => titles.indexOf(t) !== i);
  if (dup) out.push(`"${dup}" מופיע פעמיים`);
  return out;
}

/** The search on the board: the domain or the holder's name. */
export function naatMatches(r: NaatRow, q: string): boolean {
  const s = q.trim();
  if (!s) return true;
  return [r.title, r.holder_name ?? ""].some((x) => x.includes(s));
}
