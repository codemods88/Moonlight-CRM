import { Suspense } from "react";
import { Outlet, useLocation } from "react-router-dom";
import { TopNav } from "./TopNav";
import { LeftRail } from "./LeftRail";
import { MobileNav } from "./MobileNav";
import { RouteErrorBoundary } from "../ErrorBoundary";
import { LoadingState } from "../ui";

export function AppLayout() {
  const location = useLocation();
  return (
    <div className="app-shell">
      <TopNav />
      <div className="app-body">
        <LeftRail />
        <main className="content" id="main-content">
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
