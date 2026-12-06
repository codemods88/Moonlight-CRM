import { useEffect, useState } from "react";
import { Link, Navigate, useNavigate, useSearchParams } from "react-router-dom";
import { Building2, Eye, EyeOff, LockKeyhole, Mail, UserRound } from "lucide-react";
import { SprocketLogo } from "../components/Logo";
import { Button, Field } from "../components/ui";
import { api } from "../lib/api";
import { useAuth } from "../lib/auth";
import { useTitle } from "../lib/hooks";
import { useToast } from "../lib/toast";

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

type InviteInfo = { workspace: string; email: string; role: string };

export default function SignupPage() {
  const { user, signup, refresh } = useAuth();
  const navigate = useNavigate();
  const toast = useToast();
  const [params] = useSearchParams();
  const inviteToken = params.get("invite") ?? "";
  const requestedPlan = params.get("plan") === "growth" || params.get("plan") === "scale" ? params.get("plan")! : "";
  useTitle("Sign up");

  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [workspaceName, setWorkspaceName] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [inviteInfo, setInviteInfo] = useState<InviteInfo | null>(null);
  const [inviteError, setInviteError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (inviteToken) return;
    try {
      sessionStorage.removeItem("moonlight:onboarding-invite-token");
      sessionStorage.removeItem("moonlight:onboarding-workspace-name");
    } catch {
      /* storage unavailable */
    }
  }, [inviteToken]);

  useEffect(() => {
    if (!inviteToken) return;
    let cancelled = false;
    void api
      .get<InviteInfo>(`/workspaces/invite/${encodeURIComponent(inviteToken)}`)
      .then((info) => {
        if (cancelled) return;
        setInviteInfo(info);
        setEmail(info.email);
      })
      .catch((err: unknown) => {
        if (!cancelled) setInviteError(err instanceof Error ? err.message : "This invitation is invalid.");
      });
    return () => {
      cancelled = true;
    };
  }, [inviteToken]);

  if (user?.bootstrapSetupRequired) return <Navigate to="/setup" replace />;
  if (user?.workspace) return <Navigate to="/contacts" replace />;

  const submit = async () => {
    setError(null);
    if (name.trim().length < 2) {
      setError("Enter your full name.");
      return;
    }
    if (!EMAIL_PATTERN.test(email.trim())) {
      setError("Enter a valid email address.");
      return;
    }
    if (password.length < 12) {
      setError("Use a password with at least 12 characters.");
      return;
    }
    if (password !== confirm) {
      setError("The two passwords do not match.");
      return;
    }
    if (!inviteToken && workspaceName.trim().length < 2) {
      setError("Enter your company or workspace name.");
      return;
    }

    setLoading(true);
    try {
      const created = await signup(name.trim(), email.trim(), password);
      if (created && !created.emailVerified) {
        const query = new URLSearchParams();
        if (inviteToken) {
          query.set("invite", inviteToken);
          try {
            sessionStorage.setItem("moonlight:onboarding-invite-token", inviteToken);
            sessionStorage.removeItem("moonlight:onboarding-workspace-name");
          } catch {
            /* storage unavailable; the query still carries the invite */
          }
        } else if (workspaceName.trim()) {
          query.set("name", workspaceName.trim());
          if (requestedPlan) query.set("plan", requestedPlan);
          try {
            sessionStorage.setItem("moonlight:onboarding-workspace-name", workspaceName.trim());
          } catch {
            /* storage unavailable; the query still carries the name */
          }
        }
        const suffix = query.toString() ? `?${query.toString()}` : "";
        toast.success("Account created. Finish setting up your workspace.");
        navigate(`/onboarding${suffix}`, { replace: true });
        return;
      }
      if (inviteToken) {
        await api.post("/workspaces/accept", { token: inviteToken });
      } else {
        await api.post("/workspaces", { name: workspaceName.trim() });
      }
      // The signup response has no workspace yet. Refresh before navigating so
      // ProtectedLayout does not bounce the new user back to onboarding.
      await refresh();
      toast.success(inviteToken ? "You joined the workspace." : "Workspace created.");
      navigate(requestedPlan ? `/pricing?plan=${encodeURIComponent(requestedPlan)}` : "/contacts", { replace: true });
    } catch (err) {
      const message = err instanceof Error ? err.message : "";
      if (/already exists|user_already_exists/i.test(message)) {
        setError("An account with this email already exists. Log in instead, or use a different email.");
      } else if (/too short|minimum/i.test(message)) {
        setError("Use a password with at least 12 characters.");
      } else if (/invalid email/i.test(message)) {
        setError("Enter a valid email address.");
      } else if (user || /workspace/i.test(message)) {
        setError(message || "Your account was created. Finish setting up your workspace.");
        navigate("/onboarding", { replace: true });
      } else {
        setError(message || "We could not create your account. Please try again.");
      }
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="login-page">
      <div className="login-card">
        <div className="login-logo">
          <SprocketLogo size={30} /> Moonlight CRM
        </div>
        <h1 className="login-title">Create your Moonlight CRM account</h1>
        {inviteInfo ? (
          <div className="info-box" style={{ marginBottom: 14 }}>
            You are joining <span className="strong">{inviteInfo.workspace}</span> as {inviteInfo.role}.
          </div>
        ) : null}
        {inviteError ? (
          <div className="danger-box" style={{ marginBottom: 14 }} role="alert">
            {inviteError}
          </div>
        ) : null}

        <form
          className="form-stack"
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          <Field label="Full name" required>
            <div style={{ position: "relative" }}>
              <UserRound size={16} className="search-strip-icon" style={{ top: 10 }} strokeWidth={1.75} />
              <input
                className="input"
                type="text"
                autoComplete="name"
                value={name}
                onChange={(event) => setName(event.target.value)}
                style={{ paddingLeft: 34 }}
                required
              />
            </div>
          </Field>

          {!inviteToken ? (
            <Field label="Company or workspace name" required>
              <div style={{ position: "relative" }}>
                <Building2 size={16} className="search-strip-icon" style={{ top: 10 }} strokeWidth={1.75} />
                <input
                  className="input"
                  type="text"
                  value={workspaceName}
                  onChange={(event) => setWorkspaceName(event.target.value)}
                  style={{ paddingLeft: 34 }}
                  placeholder="Acme Ltd"
                  required
                />
              </div>
            </Field>
          ) : null}

          <Field label="Email address" required>
            <div style={{ position: "relative" }}>
              <Mail size={16} className="search-strip-icon" style={{ top: 10 }} strokeWidth={1.75} />
              <input
                className="input"
                type="email"
                autoComplete="email"
                value={email}
                onChange={(event) => setEmail(event.target.value)}
                readOnly={Boolean(inviteInfo)}
                style={{ paddingLeft: 34 }}
                required
              />
            </div>
          </Field>

          <Field label="Password" hint="At least 12 characters." required>
            <div style={{ position: "relative" }}>
              <LockKeyhole size={16} className="search-strip-icon" style={{ top: 10 }} strokeWidth={1.75} />
              <input
                className="input"
                type={showPassword ? "text" : "password"}
                autoComplete="new-password"
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                style={{ paddingLeft: 34, paddingRight: 38 }}
                required
              />
              <button
                type="button"
                className="icon-btn"
                style={{ position: "absolute", right: 2, top: 2, width: 30, height: 30 }}
                onClick={() => setShowPassword((value) => !value)}
                aria-label={showPassword ? "Hide password" : "Show password"}
              >
                {showPassword ? <EyeOff size={15} /> : <Eye size={15} />}
              </button>
            </div>
          </Field>

          <Field label="Confirm password" required>
            <div style={{ position: "relative" }}>
              <LockKeyhole size={16} className="search-strip-icon" style={{ top: 10 }} strokeWidth={1.75} />
              <input
                className="input"
                type={showPassword ? "text" : "password"}
                autoComplete="new-password"
                value={confirm}
                onChange={(event) => setConfirm(event.target.value)}
                style={{ paddingLeft: 34 }}
                required
              />
            </div>
          </Field>

          <div className="inline-note" role="note">
            {inviteToken
              ? "Your account will join the workspace that invited you."
              : "You will be the first Super Admin of a new, isolated workspace."}
          </div>

          {error ? (
            <div className="danger-box" role="alert">
              {error}
            </div>
          ) : null}

          <Button type="submit" variant="primary" size="lg" loading={loading} className="btn-block">
            Create account
          </Button>
        </form>

        <div className="login-switch">
          Already have an account? <Link to="/login">Log in</Link>
        </div>

        <div className="login-footer">
          By creating an account you agree to the <Link to="/legal/eula">End User Licence Agreement</Link> and{" "}
          <Link to="/legal/dpa">Data Processing Addendum</Link>.
          <div style={{ marginTop: 6 }}>
            Moonlight CRM · <Link to="/pricing">Pricing</Link>
          </div>
        </div>
      </div>
    </div>
  );
}
