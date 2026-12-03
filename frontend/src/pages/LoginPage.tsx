import { useState } from "react";
import { Link, Navigate, useNavigate } from "react-router-dom";
import { Eye, EyeOff, LockKeyhole, Mail } from "lucide-react";
import { SprocketLogo } from "../components/Logo";
import { Button, Field, TextInput } from "../components/ui";
import { useAuth } from "../lib/auth";
import { useTitle } from "../lib/hooks";
import { useToast } from "../lib/toast";

const DEMO_EMAIL = "dana.whitfield@brightwavesolar.example";
const DEMO_PASSWORD = "hubspot-demo";

export default function LoginPage() {
  const { user, login } = useAuth();
  const navigate = useNavigate();
  const toast = useToast();
  useTitle("Log in");

  const [email, setEmail] = useState(DEMO_EMAIL);
  const [password, setPassword] = useState(DEMO_PASSWORD);
  const [rememberMe, setRememberMe] = useState(true);
  const [showPassword, setShowPassword] = useState(false);
  const [forgot, setForgot] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  if (user) return <Navigate to="/contacts" replace />;

  const submit = async (nextEmail = email, nextPassword = password) => {
    setError(null);
    setLoading(true);
    try {
      await login(nextEmail.trim(), nextPassword, rememberMe);
      toast.success("Welcome back to Moonlight CRM.");
      navigate("/contacts", { replace: true });
    } catch (err) {
      setError(err instanceof Error ? err.message : "We could not sign you in. Check your email and password.");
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
            void submit();
          }}
        >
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
              Contact the portal administrator to reset your password. Demo portals do not send password-reset emails.
            </div>
          ) : null}

          {error ? (
            <div className="danger-box" role="alert">
              {error}
            </div>
          ) : null}

          <Button type="submit" variant="primary" size="lg" loading={loading} className="btn-block">
            Log in
          </Button>
        </form>

        <div className="login-switch">
          New to Moonlight CRM? <Link to="/signup">Create an account</Link>
        </div>

        <div className="login-demo">
          <h4>Demo portal: Brightwave Solar</h4>
          <p className="muted" style={{ marginBottom: 8 }}>
            Sample data for a fictional solar installation company.
          </p>
          <div className="small">
            <div>
              Email: <span className="login-demo-code">{DEMO_EMAIL}</span>
            </div>
            <div>
              Password: <span className="login-demo-code">{DEMO_PASSWORD}</span>
            </div>
          </div>
          <Button
            variant="outline"
            size="sm"
            style={{ marginTop: 12, width: "100%" }}
            onClick={() => {
              setEmail(DEMO_EMAIL);
              setPassword(DEMO_PASSWORD);
              void submit(DEMO_EMAIL, DEMO_PASSWORD);
            }}
            loading={loading}
          >
            Log in as Dana Whitfield
          </Button>
        </div>

        <div className="login-footer">
          Moonlight CRM is an independent demonstration inspired by modern CRM workflows. It is not affiliated with
          HubSpot. Emails are logged to the timeline and never delivered.
        </div>
      </div>
    </div>
  );
}
