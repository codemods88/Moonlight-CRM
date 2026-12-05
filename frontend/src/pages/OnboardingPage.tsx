import { useState } from "react";
import { Navigate, useNavigate, useSearchParams } from "react-router-dom";
import { Building2, KeyRound } from "lucide-react";
import { SprocketLogo } from "../components/Logo";
import { Button, Field } from "../components/ui";
import { api } from "../lib/api";
import { useAuth } from "../lib/auth";
import { useTitle } from "../lib/hooks";
import { useToast } from "../lib/toast";

export default function OnboardingPage() {
  const { user, loading, refresh, logout, emailVerificationRequired } = useAuth();
  const navigate = useNavigate();
  const toast = useToast();
  useTitle("Set up your workspace");
  const [params] = useSearchParams();
  const [name, setName] = useState(() => {
    const fromQuery = params.get("name");
    if (fromQuery) return fromQuery;
    try {
      return sessionStorage.getItem("moonlight:onboarding-workspace-name") ?? "";
    } catch {
      return "";
    }
  });
  const [invite, setInvite] = useState(() => {
    const fromQuery = params.get("invite");
    if (fromQuery) return fromQuery;
    try {
      return sessionStorage.getItem("moonlight:onboarding-invite-token") ?? "";
    } catch {
      return "";
    }
  });
  const [busy, setBusy] = useState(false);
  const [resending, setResending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const unverified = user?.emailVerified === false && emailVerificationRequired;

  if (loading) return null;
  if (!user) return <Navigate to="/login" replace />;
  if (user.workspace) return <Navigate to="/contacts" replace />;

  const createWorkspace = async () => {
    setError(null);
    if (name.trim().length < 2) {
      setError("Enter your company or workspace name.");
      return;
    }
    setBusy(true);
    try {
      await api.post("/workspaces", { name: name.trim() });
      try {
        sessionStorage.removeItem("moonlight:onboarding-workspace-name");
        sessionStorage.removeItem("moonlight:onboarding-invite-token");
      } catch {
        /* storage unavailable */
      }
      await refresh();
      toast.success("Workspace created.");
      navigate("/contacts", { replace: true });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not create the workspace.");
    } finally {
      setBusy(false);
    }
  };

  const resendVerification = async () => {
    if (!user) return;
    setResending(true);
    setError(null);
    try {
      await api.post("/auth/send-verification-email", { email: user.email });
      toast.success("Verification email sent. Check your inbox.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not resend the verification email.");
    } finally {
      setResending(false);
    }
  };

  const joinWorkspace = async () => {
    setError(null);
    if (!invite.trim()) {
      setError("Paste the invitation token or use the invitation link.");
      return;
    }
    setBusy(true);
    try {
      await api.post("/workspaces/accept", { token: invite.trim() });
      try {
        sessionStorage.removeItem("moonlight:onboarding-workspace-name");
        sessionStorage.removeItem("moonlight:onboarding-invite-token");
      } catch {
        /* storage unavailable */
      }
      await refresh();
      toast.success("You joined the workspace.");
      navigate("/contacts", { replace: true });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not accept the invitation.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="login-page">
      <div className="login-card">
        <div className="login-logo">
          <SprocketLogo size={30} /> Moonlight CRM
        </div>
        <h1 className="login-title">Set up your workspace</h1>
        <p className="small muted" style={{ marginTop: -4 }}>
          Signed in as {user.email}. Create a new company workspace or join your team with an invitation.
        </p>

        {unverified ? (
          <div className="info-box" style={{ marginBottom: 14 }} role="status">
            <div className="strong">Verify your email address</div>
            <div className="small" style={{ marginTop: 4 }}>
              We sent a link to {user.email}. Open it before creating or joining a workspace.
            </div>
            <Button
              variant="outline"
              loading={resending}
              onClick={() => void resendVerification()}
              style={{ marginTop: 10 }}
            >
              Resend verification email
            </Button>
          </div>
        ) : user?.emailVerified === false ? (
          <div className="inline-note" style={{ marginBottom: 14 }} role="status">
            Email verification is not required on this instance. You can create your workspace now.
          </div>
        ) : null}

        <div className="form-stack">
          <Field label="Company or workspace name" required>
            <div style={{ position: "relative" }}>
              <Building2 size={16} className="search-strip-icon" style={{ top: 10 }} strokeWidth={1.75} />
              <input
                className="input"
                value={name}
                onChange={(event) => setName(event.target.value)}
                style={{ paddingLeft: 34 }}
                placeholder="Acme Ltd"
              />
            </div>
          </Field>
          <Button
            variant="primary"
            loading={busy}
            disabled={unverified}
            onClick={() => void createWorkspace()}
            className="btn-block"
          >
            Create workspace
          </Button>

          <div className="row-between" style={{ margin: "6px 0" }}>
            <span className="tiny muted">or join an existing workspace</span>
          </div>

          <Field label="Invitation token">
            <div style={{ position: "relative" }}>
              <KeyRound size={16} className="search-strip-icon" style={{ top: 10 }} strokeWidth={1.75} />
              <input
                className="input"
                value={invite}
                onChange={(event) => setInvite(event.target.value)}
                style={{ paddingLeft: 34 }}
                placeholder="Paste invitation token"
              />
            </div>
          </Field>
          <Button
            variant="outline"
            loading={busy}
            disabled={unverified}
            onClick={() => void joinWorkspace()}
            className="btn-block"
          >
            Join workspace
          </Button>

          {error ? (
            <div className="danger-box" role="alert">
              {error}
            </div>
          ) : null}

          <button
            type="button"
            className="btn-link"
            onClick={() => {
              void logout().then(() => navigate("/login"));
            }}
          >
            Sign out
          </button>
        </div>
      </div>
    </div>
  );
}
