/**
 * A heavy server check asked in parts (3.2.3–3.2.4): a few ids per request, a few requests at a time,
 * each part tried twice. It takes as long as it needs, and no single request runs into the server's
 * time limit. Stops early (and resolves with what it has) once cancelled() says so.
 */
export async function inParts<T>(
  ids: string[],
  size: number,
  ask: (part: string[]) => Promise<T[]>,
  opts: {
    parallel?: number;
    /** parts done / all, and the ids they hold ("18/144 משבצות") */
    onProgress?: (done: number, total: number, doneIds: number, totalIds: number) => void;
    cancelled?: () => boolean;
  } = {},
): Promise<T[]> {
  const parts: string[][] = [];
  for (let i = 0; i < ids.length; i += size) parts.push(ids.slice(i, i + size));
  const found: T[] = [];
  let next = 0;
  let done = 0;
  let doneIds = 0;
  opts.onProgress?.(0, parts.length, 0, ids.length);
  const worker = async (): Promise<void> => {
    while (!opts.cancelled?.() && next < parts.length) {
      const part = parts[next++];
      found.push(...(await ask(part).catch(() => ask(part))));
      doneIds += part.length;
      opts.onProgress?.(++done, parts.length, doneIds, ids.length);
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, opts.parallel ?? 2) }, worker));
  return found;
}
