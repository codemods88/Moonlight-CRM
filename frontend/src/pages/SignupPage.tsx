import { useState } from "react";
import { Link, Navigate, useNavigate } from "react-router-dom";
import { Eye, EyeOff, LockKeyhole, Mail, UserRound } from "lucide-react";
import { SprocketLogo } from "../components/Logo";
import { Button, Field } from "../components/ui";
import { useAuth } from "../lib/auth";
import { useTitle } from "../lib/hooks";
import { useToast } from "../lib/toast";

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export default function SignupPage() {
  const { user, signup } = useAuth();
  const navigate = useNavigate();
  const toast = useToast();
  useTitle("Sign up");

  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  if (user) return <Navigate to="/contacts" replace />;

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
    if (password.length < 6) {
      setError("Use a password with at least 6 characters.");
      return;
    }
    if (password !== confirm) {
      setError("The two passwords do not match.");
      return;
    }

    setLoading(true);
    try {
      await signup(name.trim(), email.trim(), password);
      toast.success("Account created. Welcome to Moonlight CRM.");
      navigate("/contacts", { replace: true });
    } catch (err) {
      const message = err instanceof Error ? err.message : "";
      if (/already exists|user_already_exists/i.test(message)) {
        setError("An account with this email already exists. Log in instead, or use a different email.");
      } else if (/too short|minimum/i.test(message)) {
        setError("Use a password with at least 6 characters.");
      } else if (/invalid email/i.test(message)) {
        setError("Enter a valid email address.");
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

          <Field label="Password" hint="At least 6 characters." required>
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
            New accounts are created with the Member role. An administrator can grant additional access.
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
          Moonlight CRM is an independent demonstration inspired by modern CRM workflows. It is not affiliated with
          HubSpot. Emails are logged to the timeline and never delivered.
        </div>
      </div>
    </div>
  );
}
