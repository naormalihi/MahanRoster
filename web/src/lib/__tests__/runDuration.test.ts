import { describe, expect, it } from "vitest";
import { aboutMinutes, typicalRunSeconds, type ScheduleJob } from "../schedule";

const job = (kind: ScheduleJob["kind"], secs: number, status: ScheduleJob["status"] = "done", end = "2026-11-30T10:00:00Z"): ScheduleJob =>
  ({
  id: Math.random().toString(),
  status,
  kind,
  progress: 100,
  created_at: end,
  started_at: new Date(Date.parse(end) - secs * 1000).toISOString(),
  finished_at: end,
  error: null,
  params: {},
  }) as unknown as ScheduleJob;

describe("previous runs' duration", () => {
  it("averages the finished runs of the same kind", () => {
    const jobs = [job("update", 100), job("update", 140), job("full", 400), job("stability", 200), job("update", 999, "failed")];
    expect(typicalRunSeconds(jobs, "update")).toBe(120);
    expect(typicalRunSeconds(jobs, "full")).toBe(300);
    expect(typicalRunSeconds([], "full")).toBeNull();
  });
  it("says it in minutes", () => {
    expect(aboutMinutes(20)).toBe("פחות מדקה");
    expect(aboutMinutes(70)).toBe("כדקה");
    expect(aboutMinutes(250)).toBe("כ-4 דקות");
  });
});
