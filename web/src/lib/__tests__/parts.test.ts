import { describe, expect, it } from "vitest";
import { inParts } from "../parts";

describe("inParts", () => {
  it("asks every part once, retries a failed part, and reports progress", async () => {
    const asked: string[][] = [];
    let failOnce = true;
    const progress: string[] = [];
    const r = await inParts(
      ["a", "b", "c", "d", "e"],
      2,
      async (part) => {
        asked.push(part);
        if (part[0] === "c" && failOnce) {
          failOnce = false;
          throw new Error("timeout");
        }
        return part.map((x) => x.toUpperCase());
      },
      { parallel: 2, onProgress: (d, t) => progress.push(`${d}/${t}`) },
    );
    expect(r.sort()).toEqual(["A", "B", "C", "D", "E"]);
    expect(asked.filter((p) => p[0] === "c")).toHaveLength(2);
    expect(progress[0]).toBe("0/3");
    expect(progress[progress.length - 1]).toBe("3/3");
  });

  it("fails when a part fails twice", async () => {
    await expect(inParts(["a"], 1, async () => Promise.reject(new Error("x")))).rejects.toThrow("x");
  });
});
