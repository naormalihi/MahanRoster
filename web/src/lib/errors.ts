/**
 * Errors in the app reach "מצב המערכת" (3.6.0): the message, the screen (the path, no query), the
 * user's role and the version – no name and nothing typed. Repeats of one message are sent once a
 * minute at most; noise of the browser itself is left out.
 */
import { getApi } from "./api";
import { APP_VERSION } from "./version";

let role = "";
/** set by the layout once the user is known */
export const setErrorRole = (r: string) => {
  role = r;
};

const NOISE = [/^ResizeObserver loop/, /^Script error\.?$/, /dynamically imported module/i, /Importing a module script failed/i];
const lastSent = new Map<string, number>();

export function errorMessage(e: unknown): string {
  if (e instanceof Error) return `${e.name !== "Error" ? `${e.name}: ` : ""}${e.message}`;
  if (typeof e === "string") return e;
  try {
    return JSON.stringify(e).slice(0, 300);
  } catch {
    return String(e);
  }
}

/** Should this message be sent now? (not noise, and not sent in the last minute) */
export function shouldReport(message: string, now = Date.now()): boolean {
  if (!message || NOISE.some((r) => r.test(message))) return false;
  const last = lastSent.get(message);
  if (last && now - last < 60_000) return false;
  lastSent.set(message, now);
  return true;
}

export function reportError(e: unknown): void {
  const message = errorMessage(e).slice(0, 300);
  if (!shouldReport(message)) return;
  void getApi()
    .then((api) => api.reportClientError(message, window.location.pathname, role, APP_VERSION))
    .catch(() => undefined);
}

let installed = false;
export function installErrorReporting(): void {
  if (installed || typeof window === "undefined") return;
  installed = true;
  window.addEventListener("error", (ev) => reportError(ev.error ?? ev.message));
  window.addEventListener("unhandledrejection", (ev) => reportError(ev.reason));
}

/** "מצב המערכת" changed (after "סימנתי כנקרא", 3.6.3) – the menu's dot looks again */
export const HEALTH_CHANGED = "mahan:health-changed";
