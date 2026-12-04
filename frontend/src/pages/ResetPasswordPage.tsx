import { useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { LockKeyhole, Mail } from "lucide-react";
import { SprocketLogo } from "../components/Logo";
import { Button, Field, TextInput } from "../components/ui";
import { api } from "../lib/api";
import { useTitle } from "../lib/hooks";

export default function ResetPasswordPage() {
  useTitle("Reset password");
  const [params] = useSearchParams();
  const token = params.get("token") ?? "";
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [done, setDone] = useState(false);

  const submit = async () => {
    if (password.length < 12) {
      setError("Use at least 12 characters.");
      return;
    }
    if (password !== confirm) {
      setError("The passwords do not match.");
      return;
    }
    setError(null);
    setLoading(true);
    try {
      await api.post("/account/reset-password", { newPassword: password, token });
      setDone(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : "This reset link is invalid or has expired.");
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
        <h1 className="login-title">Choose a new password</h1>

        {!token ? (
          <>
            <div className="danger-box" role="alert">
              This reset link is missing its token. Ask an administrator for a new link.
            </div>
            <div className="login-switch">
              <Link to="/login">Back to log in</Link>
            </div>
          </>
        ) : done ? (
          <>
            <div className="inline-note" role="status">
              Your password was updated. You can now sign in with the new password.
            </div>
            <div className="login-switch">
              <Link to="/login">Go to log in</Link>
            </div>
          </>
        ) : (
          <form
            className="form-stack"
            onSubmit={(event) => {
              event.preventDefault();
              void submit();
            }}
          >
            <Field label="New password" required hint="At least 12 characters.">
              <div style={{ position: "relative" }}>
                <LockKeyhole size={16} className="search-strip-icon" style={{ top: 10 }} strokeWidth={1.75} />
                <TextInput
                  type="password"
                  autoComplete="new-password"
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                  style={{ paddingLeft: 34 }}
                  required
                />
              </div>
            </Field>
            <Field label="Confirm new password" required>
              <div style={{ position: "relative" }}>
                <LockKeyhole size={16} className="search-strip-icon" style={{ top: 10 }} strokeWidth={1.75} />
                <TextInput
                  type="password"
                  autoComplete="new-password"
                  value={confirm}
                  onChange={(event) => setConfirm(event.target.value)}
                  style={{ paddingLeft: 34 }}
                  required
                />
              </div>
            </Field>
            {error ? (
              <div className="danger-box" role="alert">
                {error}
              </div>
            ) : null}
            <Button type="submit" variant="primary" size="lg" loading={loading} className="btn-block">
              Save new password
            </Button>
            <div className="login-switch">
              <Link to="/login">
                <Mail size={13} /> Back to log in
              </Link>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
