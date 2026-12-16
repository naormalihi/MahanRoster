import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/** The words the user reads – one civilian language (3.10.0, the glossary): עובד, מסגרת, מוביל,
 *  מנהל יחידה / מסגרת, ארגון, זכאות לינה, תחילת / סיום העסקה, כונן. Never the military word
 *  (נע"ת, נעתים, מ"מ and a duty that fits ת"ש stay, by choice). The few lines that must keep the old word read the source system (the HR file, its framework
 *  path, its rank names) or old messages. */
const WORD =
  /(^|[^א-ת])[והבלמשכ]{0,3}(גף|גפים|גפי|חייל|חיילים|חיילי|חיילת|קצין|קצינים|קציני|קצינה|ת["״]ש|גיוס|מפקד|מפקדי|מפקדת|מפקדים|רס["״]ן|בסיס(?! הנתונים)|כונן מבצעי|שחרור(?! נעילה| הנעילה))(?=[^א-ת]|$)/;
const ALLOWED = [
  /synonyms:/, // the HR file's column names
  /\/\^גף/, // reading the framework path
  /replace\(\/\^גף/,
  /\(\?:לעובד\|לחייל\)/, // warnings saved by earlier runs
  /החלק שמתחיל ב"גף"/, // tells where the name is taken from in the file
  /norm\("קצינים ונגדים"\)/, // a population name in the unit's duties file
  /\/\/ not a rank: /, // a comment on reading the duties file
  /מתאימה לת\\?"ש|לא לת"ש|לבעלי הת\\?"ש|label='ת"ש'|שדה ת\\"ש|הקלת ת\\"ש/, // a duty that fits ת"ש (kept, 3.10.0)
];
const root = new URL("../..", import.meta.url).pathname;

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    // the demo's duties and frameworks are a unit's own names (as the unit's data – not changed)
    if (statSync(p).isDirectory()) return n === "__tests__" || n === "demo" ? [] : files(p);
    return /\.(ts|tsx)$/.test(n) && !/\.test\./.test(n) ? [p] : [];
  });
}

describe("wording", () => {
  it("says מסגרת and עובד everywhere the user reads", () => {
    const bad: string[] = [];
    for (const f of files(root)) {
      readFileSync(f, "utf8")
        .split("\n")
        .forEach((line, i) => {
          if (/^\s*(\/\/|\*|\/\*)/.test(line)) return; // comments
          if (WORD.test(line) && !ALLOWED.some((a) => a.test(line))) bad.push(`${f.slice(root.length)}:${i + 1}: ${line.trim()}`);
        });
    }
    expect(bad).toEqual([]);
  });
});
