import { useState } from "react";
import { Navigate, useNavigate } from "react-router-dom";
import { Copy, KeyRound, ShieldCheck } from "lucide-react";
import { SprocketLogo } from "../components/Logo";
import { Button, Field, LoadingState, TextInput } from "../components/ui";
import { api } from "../lib/api";
import { useAuth } from "../lib/auth";
import { useTitle } from "../lib/hooks";
import { useToast } from "../lib/toast";

type Setup = { totpURI: string; backupCodes: string[] };

function secretFromUri(uri: string): string {
  try {
    return new URL(uri).searchParams.get("secret") ?? "";
  } catch {
    return "";
  }
}

/**
 * Mandatory first-login security setup for the first Super Admin. The API
 * rejects every CRM route until the account has verified an authenticator.
 */
export default function FirstLoginPage() {
  const { user, loading, refresh, logout, bootstrapSetupRequired } = useAuth();
  const navigate = useNavigate();
  const toast = useToast();
  useTitle("Secure the Super Admin account");

  const [password, setPassword] = useState("");
  const [setup, setSetup] = useState<Setup | null>(null);
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (loading) return <LoadingState label="Loading your portal" />;
  if (!user) return <Navigate to="/login" replace />;
  if (!user.workspace) return <Navigate to="/onboarding" replace />;
  if (!bootstrapSetupRequired) return <Navigate to="/contacts" replace />;

  const beginEnrollment = async () => {
    setError(null);
    if (!password) {
      setError("Enter your current password.");
      return;
    }
    setBusy(true);
    try {
      const result = await api.post<Setup>("/auth/two-factor/enable", {
        password,
        method: "totp",
      });
      setSetup(result);
      setPassword("");
      toast.success("Scan the setup URI, then verify a code.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not start MFA enrollment.");
    } finally {
      setBusy(false);
    }
  };

  const verify = async () => {
    setError(null);
    if (code.trim().length < 6) {
      setError("Enter the six-digit code from your authenticator app.");
      return;
    }
    setBusy(true);
    try {
      await api.post("/auth/two-factor/verify-totp", { code: code.trim() });
      await refresh();
      toast.success("MFA is active. Your Super Admin account is ready.");
      navigate("/contacts", { replace: true });
    } catch (err) {
      setError(err instanceof Error ? err.message : "That code was not accepted.");
    } finally {
      setBusy(false);
    }
  };

  const copy = async (value: string, label: string) => {
    try {
      await navigator.clipboard.writeText(value);
      toast.success(`${label} copied.`);
    } catch {
      toast.error("Copy failed. Select the value and copy it manually.");
    }
  };

  return (
    <div className="login-page">
      <div className="login-card">
        <div className="login-logo">
          <SprocketLogo size={30} /> Moonlight CRM
        </div>
        <h1 className="login-title">Secure the first Super Admin</h1>
        <p className="small muted" style={{ marginTop: -4 }}>
          Signed in as {user.email}. This account must enroll an authenticator app before it can use the CRM.
        </p>

        <div className="info-box" style={{ marginBottom: 14 }} role="note">
          The first workspace is locked until MFA is active. The API enforces this even if this page is bypassed.
        </div>

        {setup ? (
          <div className="form-stack">
            <div className="info-box">
              Add this URI to your authenticator app, or enter the secret manually. Store the backup codes
              somewhere safe; they are shown once.
            </div>
            <Field label="Setup URI">
              <div className="inline" style={{ gap: 6 }}>
                <TextInput
                  readOnly
                  value={setup.totpURI}
                  onFocus={(event) => event.target.select()}
                />
                <Button
                  size="sm"
                  variant="outline"
                  icon={<Copy size={14} />}
                  aria-label="Copy MFA setup URI"
                  onClick={() => void copy(setup.totpURI, "Setup URI")}
                />
              </div>
            </Field>
            <Field label="Secret">
              <div className="inline" style={{ gap: 6 }}>
                <TextInput
                  readOnly
                  value={secretFromUri(setup.totpURI)}
                  onFocus={(event) => event.target.select()}
                />
                <Button
                  size="sm"
                  variant="outline"
                  icon={<Copy size={14} />}
                  aria-label="Copy MFA secret"
                  onClick={() => void copy(secretFromUri(setup.totpURI), "Secret")}
                />
              </div>
            </Field>
            <div>
              <div className="strong" style={{ marginBottom: 6 }}>
                Backup codes
              </div>
              <div
                className="small"
                style={{
                  display: "grid",
                  gridTemplateColumns: "repeat(auto-fit, minmax(120px, 1fr))",
                  gap: 6,
                  fontFamily: "monospace",
                }}
              >
                {setup.backupCodes.map((backupCode) => (
                  <span key={backupCode}>{backupCode}</span>
                ))}
              </div>
              <Button
                size="sm"
                variant="ghost"
                icon={<Copy size={14} />}
                style={{ marginTop: 8 }}
                onClick={() => void copy(setup.backupCodes.join("\n"), "Backup codes")}
              >
                Copy backup codes
              </Button>
            </div>
            <Field
              label="Authenticator code"
              required
              hint="Enter the current six-digit code to finish enrollment."
            >
              <TextInput
                inputMode="numeric"
                autoComplete="one-time-code"
                value={code}
                onChange={(event) => setCode(event.target.value)}
                placeholder="123456"
              />
            </Field>
            {error ? (
              <div className="danger-box" role="alert">
                {error}
              </div>
            ) : null}
            <div className="inline" style={{ gap: 8 }}>
              <Button variant="primary" loading={busy} onClick={() => void verify()}>
                Verify and unlock the CRM
              </Button>
              <Button
                variant="outline"
                onClick={() => {
                  setSetup(null);
                  setCode("");
                  setError(null);
                }}
              >
                Start over
              </Button>
            </div>
          </div>
        ) : (
          <div className="form-stack">
            <Field label="Current password" required hint="Required to start MFA enrollment.">
              <div style={{ position: "relative" }}>
                <KeyRound
                  size={16}
                  className="search-strip-icon"
                  style={{ top: 10 }}
                  strokeWidth={1.75}
                />
                <TextInput
                  type="password"
                  autoComplete="current-password"
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                  style={{ paddingLeft: 34 }}
                />
              </div>
            </Field>
            {error ? (
              <div className="danger-box" role="alert">
                {error}
              </div>
            ) : null}
            <Button
              variant="primary"
              size="lg"
              loading={busy}
              className="btn-block"
              icon={<ShieldCheck size={15} />}
              onClick={() => void beginEnrollment()}
            >
              Set up authenticator
            </Button>
          </div>
        )}

        <div className="login-switch">
          <button
            type="button"
            className="btn-link"
            onClick={() => {
              void logout().then(() => navigate("/login", { replace: true }));
            }}
          >
            Sign out
          </button>
        </div>
        <div className="login-footer">Moonlight CRM · first-admin security setup</div>
      </div>
    </div>
  );
}
