import { describe, expect, it } from "vitest";
import { canAskSwap, swapAttemptText, swapStatusLabel } from "../swaps";

describe("swaps", () => {
  const now = Date.parse("2027-01-10T08:00:00Z");
  it("offers a swap on a live duty at least 24 hours ahead", () => {
    expect(canAskSwap({ status: "assigned", starts_at: "2027-01-11T08:00:00Z" }, now)).toBe(true);
    expect(canAskSwap({ status: "reserve_idle", starts_at: "2027-01-12T08:00:00Z" }, now)).toBe(true);
    expect(canAskSwap({ status: "assigned", starts_at: "2027-01-11T07:59:00Z" }, now)).toBe(false);
    expect(canAskSwap({ status: "reserve_activated", starts_at: "2027-01-15T08:00:00Z" }, now)).toBe(false);
  });
  it("labels a request from each side", () => {
    expect(swapStatusLabel({ status: "pending_peer", expired: false, mine: true }).text).toBe("ממתין לתשובה");
    expect(swapStatusLabel({ status: "pending_peer", expired: false, mine: false }).text).toBe("מחכה לך");
    // 3.11.0: both agreed – waiting for אחראי השיבוצים, for both of them
    expect(swapStatusLabel({ status: "pending_approval", expired: false, mine: true })).toEqual({ text: "ממתינה לאישור", tone: "warning" });
    expect(swapStatusLabel({ status: "pending_approval", expired: false, mine: false }).text).toBe("ממתינה לאישור");
    expect(swapStatusLabel({ status: "pending_peer", expired: true, mine: false }).text).toBe("פג תוקף");
    expect(swapStatusLabel({ status: "approved", expired: false, mine: true }).tone).toBe("success");
  });
});

describe("swapAttemptText", () => {
  it("says what happened to a try", () => {
    expect(swapAttemptText({ kind: "no_options", tab: "handover", reason: null, target: null })).toBe("לא נמצא מי שיכול לקחת");
    expect(swapAttemptText({ kind: "no_options", tab: "mutual", reason: null, target: null })).toBe("לא נמצאה החלפה מתאימה");
    expect(swapAttemptText({ kind: "abandoned", tab: "mutual", reason: null, target: null })).toBe("פתח ולא שלח בקשה");
    expect(swapAttemptText({ kind: "error", tab: "handover", reason: "פחות מ-24 שעות", target: "דנה" })).toBe("נחסם (מול דנה): פחות מ-24 שעות");
  });
});
