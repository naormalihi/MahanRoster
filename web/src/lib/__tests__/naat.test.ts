import { describe, expect, it } from "vitest";
import { naatMatches, naatProblems, type NaatRow } from "../naat";

describe("נעתים", () => {
  it("checks the list", () => {
    expect(naatProblems([{ title: "אחראי רכב", about: null, soldier_id: null }])).toEqual([]);
    expect(naatProblems([{ title: " ", about: null, soldier_id: null }])).toEqual(["שורה 1: חסר שם תחום"]);
    expect(naatProblems([{ title: "א", about: "x".repeat(121), soldier_id: null }])[0]).toContain("120");
    expect(naatProblems([{ title: "א", about: null, soldier_id: null }, { title: "א", about: null, soldier_id: null }])).toEqual(['"א" מופיע פעמיים']);
  });
  it("searches domain, about and name", () => {
    const r: NaatRow = { id: "1", title: "אחראי רכב", about: "רכבים ודלק", soldier_id: "s", holder_name: "דנה כהן", phone: null, vacant: false };
    expect(naatMatches(r, "דלק")).toBe(true);
    expect(naatMatches(r, "דנה")).toBe(true);
    expect(naatMatches(r, "בינוי")).toBe(false);
  });
});
