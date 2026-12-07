import { describe, expect, it } from "vitest";
import { errorMessage, shouldReport } from "../errors";

describe("error reporting (3.6.0)", () => {
  it("leaves out the browser's noise and repeats within a minute", () => {
    expect(shouldReport("ResizeObserver loop completed with undelivered notifications.")).toBe(false);
    expect(shouldReport("Script error.")).toBe(false);
    expect(shouldReport("x is undefined", 1000)).toBe(true);
    expect(shouldReport("x is undefined", 30_000)).toBe(false);
    expect(shouldReport("x is undefined", 62_000)).toBe(true);
  });
  it("words an error", () => {
    expect(errorMessage(new TypeError("a is null"))).toBe("TypeError: a is null");
    expect(errorMessage(new Error("plain"))).toBe("plain");
    expect(errorMessage("text")).toBe("text");
  });
});
