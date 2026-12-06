import { Suspense } from "react";
import { BrowserRouter, Navigate, Route, Routes } from "react-router-dom";
import { AuthProvider, useAuth } from "./lib/auth";
import { ToastProvider } from "./lib/toast";
import { MetaProvider } from "./lib/meta";
import { AppLayout } from "./components/chrome/AppLayout";
import { LoadingState } from "./components/ui";
import { lazyWithRetry } from "./lib/lazy";
import { SprocketLogo } from "./components/Logo";

const LoginPage = lazyWithRetry(() => import("./pages/LoginPage"));
const SignupPage = lazyWithRetry(() => import("./pages/SignupPage"));
const OnboardingPage = lazyWithRetry(() => import("./pages/OnboardingPage"));
const FirstLoginPage = lazyWithRetry(() => import("./pages/FirstLoginPage"));
const ResetPasswordPage = lazyWithRetry(() => import("./pages/ResetPasswordPage"));
const ProfilePage = lazyWithRetry(() => import("./pages/ProfilePage"));
const NotFoundPage = lazyWithRetry(() => import("./pages/NotFoundPage"));
const AiCopilotPage = lazyWithRetry(() => import("./pages/AiCopilotPage"));
const ContactsPage = lazyWithRetry(() => import("./pages/contacts/ContactsPage"));
const ContactPage = lazyWithRetry(() => import("./pages/contacts/ContactPage"));
const CompaniesPage = lazyWithRetry(() => import("./pages/companies/CompaniesPage"));
const CompanyPage = lazyWithRetry(() => import("./pages/companies/CompanyPage"));
const DealsPage = lazyWithRetry(() => import("./pages/deals/DealsPage"));
const DealPage = lazyWithRetry(() => import("./pages/deals/DealPage"));
const TicketsPage = lazyWithRetry(() => import("./pages/tickets/TicketsPage"));
const TicketPage = lazyWithRetry(() => import("./pages/tickets/TicketPage"));
const TasksPage = lazyWithRetry(() => import("./pages/TasksPage"));
const InboxPage = lazyWithRetry(() => import("./pages/InboxPage"));
const HelpDeskPage = lazyWithRetry(() => import("./pages/HelpDeskPage"));
const SequencesPage = lazyWithRetry(() => import("./pages/sequences/SequencesPage"));
const SequencePage = lazyWithRetry(() => import("./pages/sequences/SequencePage"));
const TemplatesPage = lazyWithRetry(() => import("./pages/templates/TemplatesPage"));
const TemplatePage = lazyWithRetry(() => import("./pages/templates/TemplatePage"));
const ReportsPage = lazyWithRetry(() => import("./pages/ReportsPage"));
const SettingsPage = lazyWithRetry(() => import("./pages/SettingsPage"));
const ImportsPage = lazyWithRetry(() => import("./pages/imports/ImportsPage"));
const ImportNewPage = lazyWithRetry(() => import("./pages/imports/ImportNewPage"));
const RevenuePage = lazyWithRetry(() => import("./pages/revenue/RevenuePage"));
const PortalPage = lazyWithRetry(() => import("./pages/portal/PortalPage"));
const PricingPage = lazyWithRetry(() => import("./pages/PricingPage"));
const LegalPage = lazyWithRetry(() => import("./pages/LegalPage"));
const TroubleshootingPage = lazyWithRetry(() => import("./pages/TroubleshootingPage"));

function Splash() {
  return (
    <div className="login-page">
      <div className="login-card" style={{ textAlign: "center" }}>
        <div className="login-logo" style={{ justifyContent: "center" }}>
          <SprocketLogo size={28} /> Moonlight CRM
        </div>
        <LoadingState label="Loading your portal" />
      </div>
    </div>
  );
}

function ProtectedLayout() {
  const { user, loading } = useAuth();
  if (loading) return <Splash />;
  if (!user) return <Navigate to="/login" replace />;
  if (!user.workspace) return <Navigate to="/onboarding" replace />;
  if (user.bootstrapSetupRequired) return <Navigate to="/setup" replace />;
  return (
    <MetaProvider>
      <AppLayout />
    </MetaProvider>
  );
}

export default function App() {
  return (
    <AuthProvider>
      <ToastProvider>
        <BrowserRouter>
          <Routes>
            <Route
              path="/login"
              element={
                <Suspense fallback={<Splash />}>
                  <LoginPage />
                </Suspense>
              }
            />
            <Route
              path="/signup"
              element={
                <Suspense fallback={<Splash />}>
                  <SignupPage />
                </Suspense>
              }
            />
            <Route
              path="/onboarding"
              element={
                <Suspense fallback={<Splash />}>
                  <OnboardingPage />
                </Suspense>
              }
            />
            <Route
              path="/setup"
              element={
                <Suspense fallback={<Splash />}>
                  <FirstLoginPage />
                </Suspense>
              }
            />
            <Route
              path="/reset-password"
              element={
                <Suspense fallback={<Splash />}>
                  <ResetPasswordPage />
                </Suspense>
              }
            />
            <Route
              path="/portal/:kind/:token"
              element={
                <Suspense fallback={<Splash />}>
                  <PortalPage />
                </Suspense>
              }
            />
            <Route
              path="/pricing"
              element={
                <Suspense fallback={<Splash />}>
                  <PricingPage />
                </Suspense>
              }
            />
            <Route
              path="/legal/:doc"
              element={
                <Suspense fallback={<Splash />}>
                  <LegalPage />
                </Suspense>
              }
            />
            <Route
              path="/help/troubleshooting"
              element={
                <Suspense fallback={<Splash />}>
                  <TroubleshootingPage />
                </Suspense>
              }
            />
            <Route element={<ProtectedLayout />}>
              <Route index element={<Navigate to="/contacts" replace />} />
              <Route path="/copilot" element={<AiCopilotPage />} />
              <Route path="/contacts" element={<ContactsPage />} />
              <Route path="/contacts/:id" element={<ContactPage />} />
              <Route path="/companies" element={<CompaniesPage />} />
              <Route path="/companies/:id" element={<CompanyPage />} />
              <Route path="/deals" element={<DealsPage />} />
              <Route path="/deals/:id" element={<DealPage />} />
              <Route path="/tickets" element={<TicketsPage />} />
              <Route path="/tickets/:id" element={<TicketPage />} />
              <Route path="/tasks" element={<TasksPage />} />
              <Route path="/inbox" element={<InboxPage />} />
              <Route path="/help-desk" element={<HelpDeskPage />} />
              <Route path="/sequences" element={<SequencesPage />} />
              <Route path="/sequences/:id" element={<SequencePage />} />
              <Route path="/templates" element={<TemplatesPage />} />
              <Route path="/templates/:id" element={<TemplatePage />} />
              <Route path="/reports" element={<ReportsPage />} />
              <Route path="/revenue" element={<RevenuePage />} />
              <Route path="/settings" element={<SettingsPage />} />
              <Route path="/profile" element={<ProfilePage />} />
              <Route path="/import" element={<ImportsPage />} />
              <Route path="/import/new" element={<ImportNewPage />} />
            </Route>
            <Route
              path="*"
              element={
                <Suspense fallback={<Splash />}>
                  <NotFoundPage />
                </Suspense>
              }
            />
          </Routes>
        </BrowserRouter>
      </ToastProvider>
    </AuthProvider>
  );
}
