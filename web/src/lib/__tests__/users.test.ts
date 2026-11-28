import { describe, expect, it } from "vitest";
import { mfaResetters, sortUsers, tempPassword, usernameProblem, type AppUser } from "../users";

describe("users", () => {
  it("makes temporary passwords without look-alike characters", () => {
    const p = tempPassword(12);
    expect(p).toHaveLength(12);
    expect(p).not.toMatch(/[01lIoO]/);
  });
  it("checks usernames", () => {
    expect(usernameProblem("Dana.K", [])).toBeNull();
    expect(usernameProblem("דנה", [])).not.toBeNull();
    expect(usernameProblem("dana.k", ["dana.k"])).toBe("שם המשתמש כבר קיים");
  });
});

describe("mfaResetters", () => {
  const u = (id: string, role: string, extra: Partial<{ is_locked: boolean; valid_to: string | null }> = {}) =>
    ({ user_id: id, username: id, soldier_id: null, soldier_name: null, is_locked: !!extra.is_locked, must_change_password: false,
       last_login_at: null, roles: [{ id: id, role, gaf_id: null, valid_from: null, valid_to: extra.valid_to ?? null }] }) as never;
  it("counts active, unlocked אחראי השיבוצים and מ\"מ only", () => {
    const now = new Date("2027-01-10T08:00:00Z");
    const list = [u("a", "coordinator"), u("b", "deputy"), u("c", "deputy", { is_locked: true }), u("d", "deputy", { valid_to: "2027-01-01T00:00:00Z" }), u("e", "gaf_commander")];
    expect(mfaResetters(list, now).map((x) => (x as { user_id: string }).user_id)).toEqual(["a", "b"]);
  });
});

describe("sortUsers", () => {
  const mk = (username: string, o: Partial<AppUser> & { role?: string } = {}): AppUser => ({
    user_id: username, username, soldier_id: null, soldier_name: null, is_locked: false, must_change_password: false, last_login_at: null,
    roles: [{ id: username, role: (o.role ?? "soldier") as AppUser["roles"][0]["role"] } as AppUser["roles"][0]], ...o,
  });
  const users = [
    mk("dana", { soldier_name: "דנה לוי", last_login_at: "2026-11-27T10:00:00Z" }),
    mk("avi", { soldier_name: "אבי כהן", must_change_password: true }),
    mk("boss", { role: "coordinator", last_login_at: "2026-11-28T10:00:00Z" }),
  ];
  const gaf = (u: AppUser) => ({ dana: "רימון", avi: "קרן אור" })[u.username as "dana"];
  const names = (key: Parameters<typeof sortUsers>[1], dir: "asc" | "desc") => sortUsers(users, key, dir, gaf).map((u) => u.username);
  it("sorts by any column, empty values last either way", () => {
    expect(names("username", "asc")).toEqual(["avi", "boss", "dana"]);
    expect(names("username", "desc")).toEqual(["dana", "boss", "avi"]);
    expect(names("soldier", "asc")).toEqual(["avi", "dana", "boss"]);
    expect(names("soldier", "desc")).toEqual(["dana", "avi", "boss"]);
    expect(names("gaf", "asc")).toEqual(["avi", "dana", "boss"]);
    expect(names("login", "desc")).toEqual(["boss", "dana", "avi"]);
    expect(names("role", "asc")).toEqual(["boss", "avi", "dana"]);
    expect(names("state", "asc")).toEqual(["avi", "boss", "dana"]);
  });
});
