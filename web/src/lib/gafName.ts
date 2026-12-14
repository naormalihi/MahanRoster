/** "גף פיד כחול" → "פיד כחול": the framework's own name, without the prefix the HR file puts on it. */
export function frameworkName(gaf: string | null | undefined): string {
  return (gaf ?? "").replace(/^גף\s+/, "").trim();
}
