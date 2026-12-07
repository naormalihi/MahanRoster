import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import { AppTheme } from "./theme";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { installErrorReporting } from "./lib/errors";
// the font comes with the app (3.5.5): no blocking trip to Google before the first paint, and kept
// by the service worker like the rest of the files; the browser fetches only the Hebrew/Latin parts in use
import "@fontsource/assistant/400.css";
import "@fontsource/assistant/600.css";
import "@fontsource/assistant/700.css";
import "@fontsource/assistant/800.css";

// a page of an older version that is no longer on the server: the owl screen in index.html reloads
window.addEventListener("vite:preloadError", (e) => {
  e.preventDefault();
  (window as unknown as { __appUpdate?: () => void }).__appUpdate?.();
});

// the service worker: push, and opening "my duties" without reception (built site only)
if (import.meta.env.PROD && "serviceWorker" in navigator) {
  window.addEventListener("load", () => void navigator.serviceWorker.register("/sw.js").catch(() => undefined));
}

// errors in the app reach "מצב המערכת" (3.6.0)
installErrorReporting();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <AppTheme>
      <ErrorBoundary>
        <App />
      </ErrorBoundary>
    </AppTheme>
  </StrictMode>,
);
