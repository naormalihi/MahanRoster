import { describe, expect, it } from "vitest";
import { naatMatches, naatProblems, type NaatRow } from "../naat";

describe("נעתים", () => {
  it("checks the list", () => {
    expect(naatProblems([{ title: "אחראי רכב", soldier_id: null }])).toEqual([]);
    expect(naatProblems([{ title: " ", soldier_id: null }])).toEqual(["שורה 1: חסר שם תחום"]);
    expect(naatProblems([{ title: "א", soldier_id: null }, { title: "א", soldier_id: null }])).toEqual(['"א" מופיע פעמיים']);
  });
  it("searches the domain and the name", () => {
    const r: NaatRow = { id: "1", title: "אחראי רכב", soldier_id: "s", holder_name: "דנה כהן", phone: null, vacant: false };
    expect(naatMatches(r, "רכב")).toBe(true);
    expect(naatMatches(r, "דנה")).toBe(true);
    expect(naatMatches(r, "בינוי")).toBe(false);
  });
});
