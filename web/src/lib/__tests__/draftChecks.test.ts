import { describe, expect, it } from "vitest";
import { loads, type DraftAssignment } from "../draft";
import { closePairs, countStats, dutiesBySoldier, weekendChecks, type CheckSlot } from "../draftChecks";

const a = (id: string, slot_id: string, soldier_id: string, role: "performer" | "reserve" = "performer", o: Partial<DraftAssignment> = {}): DraftAssignment => ({
  id, slot_id, soldier_id, role, status: "draft", source: "solver", points: 1, normalized_points: 1, weekend_units: 0, explanation: null, manual_reason: null, ...o,
});
const k = (id: string, from: string, to: string, task = "wk"): CheckSlot => ({ id, task_type_id: task, starts_at: `${from}:00+02:00`, ends_at: `${to}:00+02:00` });
const rest = (t: string) => (t === "guard" ? 12 : 0);

describe("draft checks", () => {
  // two week-long guard duties handing over, the second as a reserve: still back to back
  const slots = [
    k("w1", "2027-01-27T08:00", "2027-02-03T08:00"),
    k("w2", "2027-02-03T08:00", "2027-02-10T08:00"),
    k("g1", "2027-03-01T08:00", "2027-03-02T08:00", "guard"),
    k("g2", "2027-03-02T14:00", "2027-03-03T08:00", "guard"),
    k("g3", "2027-03-05T08:00", "2027-03-06T08:00", "guard"),
  ];
  const by = dutiesBySoldier(
    [a("1", "w1", "A"), a("2", "w2", "A", "reserve"), a("3", "g1", "B"), a("4", "g2", "B"), a("5", "g3", "B"), a("6", "w1", "C", "performer", { status: "dropped" }), a("7", "w2", "C")],
    slots,
  );

  it("closer than the rules allow – back to back (a reserve too, as if activated) and short rest", () => {
    // no minimum gap: only the back-to-back pair and the short rest
    expect(closePairs(by, rest, 0).map((p) => [p.soldier_id, p.first.k.id, p.second.k.id, p.gapHours])).toEqual([
      ["A", "w1", "w2", 0],
      ["B", "g1", "g2", 6],
    ]);
  });

  it("a minimum gap of a week (2.92): any two duties less than 7 days apart", () => {
    expect(closePairs(by, rest, 7).map((p) => [p.soldier_id, p.first.k.id, p.second.k.id, p.needHours])).toEqual([
      ["A", "w1", "w2", 168],
      ["B", "g1", "g2", 168],
      ["B", "g2", "g3", 168],
    ]);
  });

  it("duty counts per group: min, mean, max and who is off his target", () => {
    const sn = (id: string, target: number | null) => ({ soldier_id: id, balance_population: "mandatory", baseline_score: 0, duty_target: target });
    const ls = loads([sn("A", 2), sn("B", 3), sn("C", 1), sn("D", 3), sn("Z", 0)], [
      a("1", "x", "A"), a("2", "x", "A"),
      a("3", "x", "B"), a("4", "x", "B"), a("5", "x", "B"), a("6", "x", "B"), a("7", "x", "B"),
      a("8", "x", "C"),
    ]);
    const [s] = countStats(ls);
    expect(s).toMatchObject({ soldiers: 4, min: 0, max: 5, mean: 2, minIds: ["D"], maxIds: ["B"] });
    expect(s.off.map((o) => [o.soldier_id, o.off])).toEqual([["D", -3], ["B", 2]]);
    expect(s.targets).toEqual([1, 3]); // by who can do what – not all alike (3.8.0)
  });

  it("weekends: well above the group and in two weeks in a row", () => {
    const sn = (id: string) => ({ soldier_id: id, balance_population: "mandatory", baseline_score: 0 });
    const wk = (id: string, slot: string, who: string) => a(id, slot, who, "performer", { weekend_units: 1 });
    const ws = [k("s1", "2027-01-08T08:00", "2027-01-09T08:00"), k("s2", "2027-01-15T08:00", "2027-01-16T08:00"), k("s3", "2027-01-29T08:00", "2027-01-30T08:00")];
    const as = [wk("1", "s1", "A"), wk("2", "s2", "A"), wk("3", "s3", "A")];
    const ls = loads([sn("A"), sn("B"), sn("C"), sn("D")], as);
    const r = weekendChecks(ls, dutiesBySoldier(as, ws));
    expect(r.stats[0]).toMatchObject({ max: 3, mean: 0.8, heavy: [{ soldier_id: "A", weekends: 3 }] });
    expect(r.consecutive.map((c) => [c.first.k.id, c.second.k.id])).toEqual([["s1", "s2"]]);
  });

  it("a week is counted on the wall clock – across the change to summer time too (2.96.3)", () => {
    // summer time begins 26.3.2027: 24.3 08:00 to 31.3 08:00 is 167 real hours, yet 7 days
    const ws = [
      { id: "a", task_type_id: "wk", starts_at: "2027-03-17T08:00:00+02:00", ends_at: "2027-03-24T08:00:00+02:00" },
      { id: "b", task_type_id: "wk", starts_at: "2027-03-31T08:00:00+03:00", ends_at: "2027-04-07T08:00:00+03:00" },
    ];
    const by2 = dutiesBySoldier([a("1", "a", "S", "reserve"), a("2", "b", "S", "reserve")], ws);
    expect(closePairs(by2, () => 0, 7)).toEqual([]);
    expect(closePairs(by2, () => 0, 8).map((p) => p.gapHours)).toEqual([168]);
  });
});
