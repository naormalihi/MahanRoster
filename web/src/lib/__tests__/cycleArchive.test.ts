import { describe, expect, it } from "vitest";
import { autoArchiveDay, canArchive, type Cycle } from "../cycles";

const cyc = (end: string, status: Cycle["status"], archived_at: string | null = null): Cycle => ({
  id: "x", name: "x", start_date: "2025-01-01", end_date: end, exemption_deadline: null, status, published_at: null, archived_at,
});

describe("cycle archive", () => {
  it("only a published (or closed) cycle that is over", () => {
    expect(canArchive(cyc("2026-05-31", "published"), "2026-11-29")).toBe(true);
    expect(canArchive(cyc("2026-05-31", "closed"), "2026-11-29")).toBe(true);
    expect(canArchive(cyc("2026-11-30", "published"), "2026-11-29")).toBe(false);
    expect(canArchive(cyc("2026-05-31", "review"), "2026-11-29")).toBe(false);
    expect(canArchive(cyc("2026-05-31", "published", "2026-06-01T00:00:00Z"), "2026-11-29")).toBe(false);
  });

  it("goes by itself a year after the end", () => {
    expect(autoArchiveDay({ end_date: "2026-05-31" })).toBe("2027-06-01");
  });
});
