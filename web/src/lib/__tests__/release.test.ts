import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * A release is the site and the database together (3.11.7): web/package.json's version, the newest
 * migration that sets app.spec_document.version, and the spec's header all say the same number –
 * otherwise "מצב המערכת" shows the version red. This runs with the site's tests, so a release that
 * bumps only the site fails here before it is merged.
 */
const root = join(process.cwd(), "..");
const pkg = JSON.parse(readFileSync(join(root, "web/package.json"), "utf8")) as { version: string };

describe("release", () => {
  it("the newest version migration says the site's version", () => {
    const dir = join(root, "supabase/migrations");
    const set = /update\s+app\.spec_document\s+set\s+version\s*=\s*'([\d.]+)'/i;
    const last = readdirSync(dir)
      .filter((f) => f.endsWith(".sql"))
      .sort()
      .map((f) => readFileSync(join(dir, f), "utf8").match(set)?.[1])
      .filter(Boolean)
      .pop();
    expect(last, "add a migration: update app.spec_document set version = '<version>' … where id = 1").toBe(pkg.version);
  });

  it("the spec's header says it too", () => {
    const head = readFileSync(join(root, "docs/spec.md"), "utf8").match(/גרסה ([\d.]+) ·/)?.[1];
    expect(head).toBe(pkg.version);
  });
});
