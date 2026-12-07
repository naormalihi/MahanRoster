import { afterEach, describe, expect, it, vi } from "vitest";
import { reloadOnceForUpdate } from "../lazyPage";

describe("a screen of another version (3.6.2)", () => {
  afterEach(() => vi.unstubAllGlobals());
  it("reloads once, and a second failure within a minute is an error", async () => {
    const store = new Map<string, string>();
    vi.stubGlobal("sessionStorage", { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v) });
    const reload = vi.fn();
    vi.stubGlobal("window", { location: { reload } });
    void reloadOnceForUpdate(new Error("stale"));
    expect(reload).toHaveBeenCalledTimes(1);
    await expect(reloadOnceForUpdate(new Error("again"))).rejects.toThrow("again");
    expect(reload).toHaveBeenCalledTimes(1);
  });
});
