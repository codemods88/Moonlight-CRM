import { Suspense } from "react";
import { Outlet, useLocation } from "react-router-dom";
import { TopNav } from "./TopNav";
import { LeftRail } from "./LeftRail";
import { MobileNav } from "./MobileNav";
import { RouteErrorBoundary } from "../ErrorBoundary";
import { LoadingState } from "../ui";
import { useAuth } from "../../lib/auth";
import { IdleSessionWarning } from "./IdleSessionWarning";

export function AppLayout() {
  const location = useLocation();
  const { user } = useAuth();
  return (
    <div className="app-shell">
      <TopNav />
      <IdleSessionWarning />
      <div className="app-body">
        <LeftRail />
        <main className="content" id="main-content">
          {user?.mfaRequired ? (
            <div
              className="danger-box"
              role="alert"
              style={{ margin: "0 0 14px", display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}
            >
              <strong>MFA required.</strong>
              <span>Your workspace requires administrators to enroll an authenticator app.</span>
              <a href="/settings#security" className="btn-link">
                Set up MFA
              </a>
            </div>
          ) : null}
          <RouteErrorBoundary key={`${location.pathname}${location.search}`}>
            <Suspense fallback={<LoadingState label="Loading page" />}>
              <Outlet />
            </Suspense>
          </RouteErrorBoundary>
        </main>
      </div>
      <MobileNav />
    </div>
  );
}
