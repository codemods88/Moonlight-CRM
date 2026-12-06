import { useEffect, useState } from "react";
import { Link, Navigate, useNavigate } from "react-router-dom";
import { Eye, EyeOff, LockKeyhole, Mail } from "lucide-react";
import { SprocketLogo } from "../components/Logo";
import { Button, Field } from "../components/ui";
import { api } from "../lib/api";
import { useAuth } from "../lib/auth";
import { useTitle } from "../lib/hooks";
import { useToast } from "../lib/toast";

export default function LoginPage() {
  const { user, login, refresh } = useAuth();
  const navigate = useNavigate();
  const toast = useToast();
  useTitle("Log in");

  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [rememberMe, setRememberMe] = useState(true);
  const [showPassword, setShowPassword] = useState(false);
  const [forgot, setForgot] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [twoFactor, setTwoFactor] = useState(false);
  const [twoFactorCode, setTwoFactorCode] = useState("");
  const [useBackupCode, setUseBackupCode] = useState(false);

  useEffect(() => {
    try {
      sessionStorage.removeItem("moonlight:onboarding-invite-token");
      sessionStorage.removeItem("moonlight:onboarding-workspace-name");
    } catch {
      /* storage unavailable */
    }
  }, []);

  if (user?.bootstrapSetupRequired) return <Navigate to="/setup" replace />;
  if (user?.workspace) return <Navigate to="/contacts" replace />;

  const submit = async (nextEmail = email, nextPassword = password) => {
    setError(null);
    setLoading(true);
    try {
      const result = await login(nextEmail.trim(), nextPassword, rememberMe);
      if (result.twoFactorRedirect) {
        setTwoFactor(true);
        setTwoFactorCode("");
        return;
      }
      toast.success("Welcome back to Moonlight CRM.");
      navigate("/contacts", { replace: true });
    } catch (err) {
      setError(err instanceof Error ? err.message : "We could not sign you in. Check your email and password.");
    } finally {
      setLoading(false);
    }
  };

  const verifySecondFactor = async () => {
    setError(null);
    if (twoFactorCode.trim().length < 6) {
      setError("Enter the six-digit code from your authenticator app.");
      return;
    }
    setLoading(true);
    try {
      await api.post(useBackupCode ? "/auth/two-factor/verify-backup-code" : "/auth/two-factor/verify-totp", {
        code: twoFactorCode.trim(),
      });
      await refresh();
      toast.success("Welcome back to Moonlight CRM.");
      navigate("/contacts", { replace: true });
    } catch (err) {
      setError(err instanceof Error ? err.message : "That verification code was not accepted.");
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
        <h1 className="login-title">Log in to Moonlight CRM</h1>

        <form
          className="form-stack"
          onSubmit={(event) => {
            event.preventDefault();
            if (twoFactor) void verifySecondFactor();
            else void submit();
          }}
        >
          {twoFactor ? (
            <>
              <div className="info-box" role="note">
                Enter the code from your authenticator app. You can use one of your one-time backup codes instead.
              </div>
              <Field label={useBackupCode ? "Backup code" : "Authentication code"} required>
                <input
                  className="input"
                  inputMode={useBackupCode ? "text" : "numeric"}
                  autoComplete="one-time-code"
                  autoFocus
                  value={twoFactorCode}
                  onChange={(event) => setTwoFactorCode(event.target.value)}
                  placeholder={useBackupCode ? "One-time backup code" : "123456"}
                  required
                />
              </Field>
              <div className="row-between">
                <button
                  type="button"
                  className="btn-link"
                  onClick={() => {
                    setUseBackupCode((value) => !value);
                    setTwoFactorCode("");
                  }}
                >
                  {useBackupCode ? "Use authenticator code" : "Use a backup code"}
                </button>
                <button
                  type="button"
                  className="btn-link"
                  onClick={() => {
                    setTwoFactor(false);
                    setTwoFactorCode("");
                    setError(null);
                  }}
                >
                  Start over
                </button>
              </div>
            </>
          ) : (
            <>
          <Field label="Email address" required>
            <div style={{ position: "relative" }}>
              <Mail size={16} className="search-strip-icon" style={{ top: 10 }} strokeWidth={1.75} />
              <input
                className="input"
                type="email"
                autoComplete="email"
                value={email}
                onChange={(event) => setEmail(event.target.value)}
                style={{ paddingLeft: 34 }}
                required
              />
            </div>
          </Field>

          <Field label="Password" required>
            <div style={{ position: "relative" }}>
              <LockKeyhole size={16} className="search-strip-icon" style={{ top: 10 }} strokeWidth={1.75} />
              <input
                className="input"
                type={showPassword ? "text" : "password"}
                autoComplete="current-password"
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

          <div className="row-between">
            <label className="inline" style={{ gap: 7, cursor: "pointer" }}>
              <input
                type="checkbox"
                className="checkbox"
                checked={rememberMe}
                onChange={(event) => setRememberMe(event.target.checked)}
              />
              <span>Remember me</span>
            </label>
            <button type="button" className="btn-link" onClick={() => setForgot((value) => !value)}>
              Forgot password?
            </button>
          </div>

          {forgot ? (
            <div className="inline-note" role="note">
              Ask a workspace administrator to issue a one-time reset link from Settings → Users.
            </div>
          ) : null}
            </>
          )}

          {error ? (
            <div className="danger-box" role="alert">
              {error}
            </div>
          ) : null}

          <Button type="submit" variant="primary" size="lg" loading={loading} className="btn-block">
            {twoFactor ? "Verify and log in" : "Log in"}
          </Button>
        </form>

        <div className="login-switch">
          New to Moonlight CRM? <Link to="/signup">Create an account</Link>
        </div>

        <div className="login-footer">
          Moonlight CRM · <Link to="/pricing">Pricing</Link> · <Link to="/legal/eula">Terms</Link>
        </div>
      </div>
    </div>
  );
}
