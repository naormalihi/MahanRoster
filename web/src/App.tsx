import { Alert, Box, CircularProgress } from "@mui/material";
import { Suspense, useEffect, type ReactElement } from "react";
import { lazyPage as lazy } from "./lib/lazyPage";
import { BrowserRouter, Navigate, Route, Routes } from "react-router-dom";
import { Layout } from "./components/Layout";
import {
  isFrameCommander,
  canRead,
  isSoldier,
  isStaff,
  isUnitCommander,
} from "./lib/api";
import { ReadOnlyScope } from "./components/ReadOnly";
import { AuthProvider, useAuth } from "./lib/auth";
import { isStaleBuild, showUpdate } from "./lib/staleBuild";
import { ChangePasswordPage, LoginPage, MfaPage } from "./pages/AuthPages";
import { CycleProvider } from "./lib/cycleContext";

// Every screen loads on its own (3.5.5): the first paint parses only the frame and the screen opened.
// Once the app is up, the rest load in the background while the phone is idle – kept by the service
// worker, so moving between screens stays instant, and opening without reception still works.
const loaders = {
  AccountPage: () =>
    import("./pages/AccountPage").then((m) => ({ default: m.AccountPage })),
  MyProfilePage: () =>
    import("./pages/MyProfilePage").then((m) => ({ default: m.MyProfilePage })),
  MyScorePage: () =>
    import("./pages/MyScorePage").then((m) => ({ default: m.MyScorePage })),
  BoardPage: () =>
    import("./pages/BoardPage").then((m) => ({ default: m.BoardPage })),
  CyclesPage: () =>
    import("./pages/CyclesPage").then((m) => ({ default: m.CyclesPage })),
  CycleWorkspace: () =>
    import("./pages/CycleWorkspace").then((m) => ({
      default: m.CycleWorkspace,
    })),
  HomePage: () =>
    import("./pages/HomePage").then((m) => ({ default: m.HomePage })),
  MyPage: () => import("./pages/MyPage").then((m) => ({ default: m.MyPage })),
  DashboardPage: () =>
    import("./pages/DashboardPage").then((m) => ({ default: m.DashboardPage })),
  FeedbackInbox: () =>
    import("./components/FeedbackInbox").then((m) => ({
      default: m.FeedbackInbox,
    })),
  RequestsPage: () =>
    import("./pages/RequestsPage").then((m) => ({ default: m.RequestsPage })),
  SoldiersPage: () =>
    import("./pages/SoldiersPage").then((m) => ({ default: m.SoldiersPage })),
};
const AccountPage = lazy(loaders.AccountPage);
const MyProfilePage = lazy(loaders.MyProfilePage);
const MyScorePage = lazy(loaders.MyScorePage);
const BoardPage = lazy(loaders.BoardPage);
const CyclesPage = lazy(loaders.CyclesPage);
const CycleWorkspace = lazy(loaders.CycleWorkspace);
const HomePage = lazy(loaders.HomePage);
const MyPage = lazy(loaders.MyPage);
const DashboardPage = lazy(loaders.DashboardPage);
const FeedbackInbox = lazy(loaders.FeedbackInbox);
const RequestsPage = lazy(loaders.RequestsPage);
const SoldiersPage = lazy(loaders.SoldiersPage);
let prefetched = false;
function prefetchScreens() {
  if (prefetched) return;
  prefetched = true;
  const idle = (cb: () => void) => {
    const w = window as Window & {
      requestIdleCallback?: (f: () => void, o?: { timeout: number }) => number;
    };
    if (w.requestIdleCallback) w.requestIdleCallback(cb, { timeout: 4000 });
    else window.setTimeout(cb, 1500);
  };
  idle(() => {
    for (const load of Object.values(loaders))
      void load().catch(() => undefined);
  });
}

// Excel parsing is heavy and only אחראי השיבוצים needs it (the cycle steps load lazily inside the workspace).
const HealthPage = lazy(() => import("./pages/HealthPage"));
const AdminPage = lazy(() =>
  import("./pages/AdminPage").then((m) => ({ default: m.AdminPage })),
);
const SpecPage = lazy(() =>
  import("./pages/SpecPage").then((m) => ({ default: m.SpecPage })),
);
const NaatPage = lazy(() => import("./pages/NaatPage"));
const ScoringPage = lazy(() =>
  import("./pages/ScoringPage").then((m) => ({ default: m.ScoringPage })),
);
const RosterImportPage = lazy(() =>
  import("./pages/RosterImportPage").then((m) => ({
    default: m.RosterImportPage,
  })),
);

function Gate() {
  const { stage, me, error } = useAuth();
  // back from another page, or a tab left open over a deploy: the old version's files are gone,
  // so the owl screen reloads into the new version instead of a configuration error
  const stale = stage === "error" && isStaleBuild(error);
  useEffect(() => {
    if (stale) showUpdate();
  }, [stale]);
  if (stage === "loading" || stale)
    return (
      <Box sx={{ minHeight: "100vh", display: "grid", placeItems: "center" }}>
        <CircularProgress />
      </Box>
    );
  if (stage === "error")
    return (
      <Box sx={{ p: 3, maxWidth: 560, mx: "auto", mt: 6 }}>
        <Alert severity="error">האפליקציה לא מוגדרת כראוי: {error}</Alert>
      </Box>
    );
  if (stage === "signedOut") return <LoginPage />;
  if (stage === "mfa") return <MfaPage />;
  if (stage === "changePassword") return <ChangePasswordPage />;
  prefetchScreens();
  const staff = isStaff(me);
  const reader = canRead(me);
  const lazyEl = (el: ReactElement) => (
    <Suspense fallback={<CircularProgress />}>{el}</Suspense>
  );
  const ro = (el: ReactElement) => <ReadOnlyScope>{el}</ReadOnlyScope>;
  return (
    <CycleProvider>
      <Layout>
        <Suspense
          fallback={
            <Box sx={{ display: "grid", placeItems: "center", py: 8 }}>
              <CircularProgress />
            </Box>
          }
        >
          <Routes>
            <Route
              path="/"
              element={
                isUnitCommander(me) && !staff ? (
                  <DashboardPage />
                ) : isFrameCommander(me) ? (
                  <DashboardPage mine />
                ) : reader ? (
                  <HomePage />
                ) : isSoldier(me) ? (
                  <MyPage />
                ) : (
                  <BoardPage />
                )
              }
            />
            {reader && !isFrameCommander(me) && (
              <Route path="/dashboard" element={<DashboardPage />} />
            )}
            {(isStaff(me) || isUnitCommander(me)) && (
              <Route path="/feedback" element={<FeedbackInbox />} />
            )}
            {/* "מצב המערכת" (3.6.0): the coordinator, his deputy and the unit commander */}
            {(isStaff(me) || isUnitCommander(me)) && <Route path="/health" element={lazyEl(<HealthPage />)} />}
            {reader && <Route path="/spec" element={lazyEl(<SpecPage />)} />}
            <Route path="/board" element={<BoardPage />} />
            <Route path="/scoring" element={lazyEl(<ScoringPage />)} />
            <Route path="/naat" element={lazyEl(<NaatPage />)} />
            <Route path="/account" element={<AccountPage />} />
            {isSoldier(me) && (
              <Route path="/requests" element={<RequestsPage />} />
            )}
            {isSoldier(me) && (
              <Route path="/my/profile" element={<MyProfilePage />} />
            )}
            {isSoldier(me) && (
              <Route path="/my/score" element={<MyScorePage />} />
            )}
            {/* staff and commanders who do duties too: their own duties, next to the unit's home */}
            {isSoldier(me) && <Route path="/my" element={<MyPage />} />}
            {reader && (
              <>
                <Route
                  path="/cycle"
                  element={ro(<CycleWorkspace step="overview" />)}
                />
                <Route
                  path="/cycle/constraints"
                  element={ro(<CycleWorkspace step="constraints" />)}
                />
                <Route
                  path="/cycle/potential"
                  element={ro(<CycleWorkspace step="potential" />)}
                />
                <Route
                  path="/cycle/slots"
                  element={ro(<CycleWorkspace step="slots" />)}
                />
                <Route
                  path="/cycle/schedule"
                  element={ro(<CycleWorkspace step="schedule" />)}
                />
                <Route
                  path="/cycle/operate"
                  element={ro(<CycleWorkspace step="operate" />)}
                />
                <Route
                  path="/soldiers"
                  element={
                    <ReadOnlyScope
                      commanderNote={
                        'לעובדי המסגרת שלך אפשר לעדכן טלפון, מטווח ותפקידי הקלה, ולשלוח קודי הצטרפות. פטורים, זכאות לינה, הקלות ושאר הפרטים – אצל אחראי השיבוצים.'
                      }
                    >
                      <SoldiersPage />
                    </ReadOnlyScope>
                  }
                />
              </>
            )}
            {staff && (
              <>
                <Route path="/cycles" element={<CyclesPage />} />
                <Route
                  path="/soldiers/import"
                  element={lazyEl(<RosterImportPage />)}
                />
                <Route path="/admin" element={lazyEl(<AdminPage />)} />
                {/* old addresses, kept so bookmarks still work */}
                <Route
                  path="/constraints"
                  element={<Navigate to="/cycle/constraints" replace />}
                />
                <Route
                  path="/potential"
                  element={<Navigate to="/cycle/potential" replace />}
                />
                <Route
                  path="/slots"
                  element={<Navigate to="/cycle/slots" replace />}
                />
                <Route
                  path="/schedule"
                  element={<Navigate to="/cycle/schedule" replace />}
                />
                <Route
                  path="/draft"
                  element={<Navigate to="/cycle/schedule" replace />}
                />
                <Route
                  path="/roster"
                  element={<Navigate to="/soldiers/import" replace />}
                />
              </>
            )}
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </Suspense>
      </Layout>
    </CycleProvider>
  );
}

export default function App() {
  return (
    <BrowserRouter>
      <AuthProvider>
        <Gate />
      </AuthProvider>
    </BrowserRouter>
  );
}
