import { useState } from "react";
import { Link, Navigate, useNavigate } from "react-router-dom";
import { Eye, EyeOff, LockKeyhole, Mail } from "lucide-react";
import { SprocketLogo } from "../components/Logo";
import { Button, Field } from "../components/ui";
import { useAuth } from "../lib/auth";
import { useTitle } from "../lib/hooks";
import { useToast } from "../lib/toast";

export default function LoginPage() {
  const { user, login } = useAuth();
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

  if (user?.workspace) return <Navigate to="/contacts" replace />;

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
              Ask a workspace administrator to issue a one-time reset link from Settings → Users.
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

        <div className="login-footer">Moonlight CRM · secure workspace access</div>
      </div>
    </div>
  );
}
