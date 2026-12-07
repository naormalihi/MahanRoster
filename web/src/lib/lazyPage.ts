import { lazy, type ComponentType } from "react";

/**
 * A screen loaded when first opened – and if the app was updated meanwhile (3.6.2): a page left open
 * on the old version asks for a screen file that the new version no longer has, or that answers with
 * other names ("undefined is not an object (evaluating 'e._result.default')"). Then the page reloads
 * once, to the new version, instead of breaking. A second failure within a minute is a real error.
 */
const KEY = "mahan.reloadedForUpdateAt";

export function reloadOnceForUpdate(e: unknown): Promise<never> {
  let last = 0;
  try {
    last = Number(sessionStorage.getItem(KEY) ?? 0);
  } catch {
    /* private mode: no guard – fall through to the error */
    last = Date.now();
  }
  if (Date.now() - last > 60_000) {
    try {
      sessionStorage.setItem(KEY, String(Date.now()));
    } catch {
      /* ignore */
    }
    window.location.reload();
    return new Promise<never>(() => undefined); // the page is going away
  }
  return Promise.reject(e);
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function lazyPage<T extends ComponentType<any>>(load: () => Promise<{ default: T }>) {
  return lazy(() =>
    load().then(
      (m) => (m && m.default ? m : reloadOnceForUpdate(new Error("a screen of another version"))),
      (e) => reloadOnceForUpdate(e),
    ),
  );
}
