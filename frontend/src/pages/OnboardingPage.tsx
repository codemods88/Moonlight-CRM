import { useState } from "react";
import { Navigate, useNavigate, useSearchParams } from "react-router-dom";
import { Building2, KeyRound } from "lucide-react";
import { SprocketLogo } from "../components/Logo";
import { Button, Field } from "../components/ui";
import { api } from "../lib/api";
import { useAuth } from "../lib/auth";
import { useToast } from "../lib/toast";

export default function OnboardingPage() {
  const { user, loading, refresh, logout } = useAuth();
  const navigate = useNavigate();
  const toast = useToast();
  const [params] = useSearchParams();
  const [name, setName] = useState("");
  const [invite, setInvite] = useState(params.get("invite") ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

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
      await refresh();
      toast.success("Workspace created.");
      navigate("/contacts", { replace: true });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not create the workspace.");
    } finally {
      setBusy(false);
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
          <Button variant="primary" loading={busy} onClick={() => void createWorkspace()} className="btn-block">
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
          <Button variant="outline" loading={busy} onClick={() => void joinWorkspace()} className="btn-block">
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
