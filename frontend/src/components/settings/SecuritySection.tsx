import { useEffect, useState } from "react";
import { CheckCircle2, Copy, KeyRound, ShieldCheck, ShieldOff } from "lucide-react";
import { Badge, Button, Field, TextInput } from "../ui";
import { api } from "../../lib/api";
import { useAuth } from "../../lib/auth";
import { useToast } from "../../lib/toast";

type Setup = { totpURI: string; backupCodes: string[] };

type SessionRow = {
  id: string;
  createdAt: string;
  updatedAt: string;
  expiresAt: string;
  current: boolean;
};

function secretFromUri(uri: string): string {
  try {
    return new URL(uri).searchParams.get("secret") ?? "";
  } catch {
    return "";
  }
}

export function SecuritySection() {
  const { user, refresh } = useAuth();
  const toast = useToast();
  const [password, setPassword] = useState("");
  const [setup, setSetup] = useState<Setup | null>(null);
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [disabling, setDisabling] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sessions, setSessions] = useState<SessionRow[]>([]);
  const [sessionsError, setSessionsError] = useState<string | null>(null);
  const [sessionsBusy, setSessionsBusy] = useState(false);

  const enabled = Boolean(user?.twoFactorEnabled);

  const loadSessions = async () => {
    try {
      const data = await api.get<{ sessions: SessionRow[] }>("/account/sessions");
      setSessions(data.sessions);
      setSessionsError(null);
    } catch (err) {
      setSessionsError(err instanceof Error ? err.message : "Could not load your sessions.");
    }
  };

  useEffect(() => {
    void loadSessions();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const revokeSession = async (id: string) => {
    setSessionsBusy(true);
    try {
      await api.del(`/account/sessions/${id}`);
      toast.success("Session revoked.");
      await loadSessions();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not revoke that session.");
    } finally {
      setSessionsBusy(false);
    }
  };

  const revokeOtherSessions = async () => {
    setSessionsBusy(true);
    try {
      const result = await api.post<{ revoked: number }>("/account/sessions/revoke-others");
      toast.success(`${result.revoked} other session${result.revoked === 1 ? "" : "s"} revoked.`);
      await loadSessions();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not revoke the other sessions.");
    } finally {
      setSessionsBusy(false);
    }
  };

  const beginEnrollment = async () => {
    setError(null);
    if (!password) {
      setError("Enter your current password.");
      return;
    }
    setBusy(true);
    try {
      const result = await api.post<Setup>("/auth/two-factor/enable", { password, method: "totp" });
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
      setSetup(null);
      setCode("");
      await refresh();
      toast.success("Multi-factor authentication enabled.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "That code was not accepted.");
    } finally {
      setBusy(false);
    }
  };

  const disable = async () => {
    setError(null);
    if (!password) {
      setError("Enter your current password.");
      return;
    }
    setBusy(true);
    try {
      await api.post("/auth/two-factor/disable", { password });
      setPassword("");
      setDisabling(false);
      await refresh();
      toast.success("Multi-factor authentication disabled.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not disable MFA.");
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
    <div className="stack gap-16">
      <div className="settings-card">
        <div className="row-between" style={{ gap: 12, flexWrap: "wrap" }}>
          <div>
            <h2 className="section-title">
              <ShieldCheck size={16} /> Multi-factor authentication
            </h2>
            <p className="small muted">
              Protect your account with an authenticator app. Backup codes are shown once when you enroll.
            </p>
          </div>
          <Badge tone={enabled ? "success" : "warning"}>
            {enabled ? <CheckCircle2 size={12} /> : <ShieldOff size={12} />} {enabled ? "Enabled" : "Not enabled"}
          </Badge>
        </div>

        {user?.mfaRequired && !enabled ? (
          <div className="danger-box" style={{ marginTop: 14 }}>
            Your workspace requires MFA for administrators. Enroll now to restore access to the rest of the CRM.
          </div>
        ) : null}

        {enabled ? (
          <div className="stack gap-12" style={{ marginTop: 16 }}>
            <div className="info-box">
              MFA is active. Signing in from a new session requires a code from your authenticator app or a backup
              code.
            </div>
            {!disabling ? (
              <div>
                <Button variant="outline" icon={<KeyRound size={14} />} onClick={() => setDisabling(true)}>
                  Disable MFA
                </Button>
              </div>
            ) : (
              <div className="stack gap-8" style={{ maxWidth: 420 }}>
                <Field label="Current password" required>
                  <TextInput
                    type="password"
                    autoComplete="current-password"
                    value={password}
                    onChange={(event) => setPassword(event.target.value)}
                  />
                </Field>
                <div className="inline" style={{ gap: 8 }}>
                  <Button variant="danger" loading={busy} onClick={() => void disable()}>
                    Confirm disable
                  </Button>
                  <Button
                    variant="outline"
                    onClick={() => {
                      setDisabling(false);
                      setPassword("");
                      setError(null);
                    }}
                  >
                    Cancel
                  </Button>
                </div>
              </div>
            )}
          </div>
        ) : setup ? (
          <div className="stack gap-12" style={{ marginTop: 16 }}>
            <div className="info-box">
              Add this URI to your authenticator app. If your app asks for a key instead, enter the secret below.
            </div>
            <Field label="Setup URI">
              <div className="inline" style={{ gap: 6 }}>
                <TextInput readOnly value={setup.totpURI} onFocus={(event) => event.target.select()} />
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
                <TextInput readOnly value={secretFromUri(setup.totpURI)} onFocus={(event) => event.target.select()} />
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
              <p className="small muted" style={{ marginBottom: 8 }}>
                Store these somewhere safe. Each code works once if you lose your authenticator.
              </p>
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
            <Field label="Authenticator code" required hint="Enter the current six-digit code to finish enrollment.">
              <TextInput
                inputMode="numeric"
                autoComplete="one-time-code"
                value={code}
                onChange={(event) => setCode(event.target.value)}
                placeholder="123456"
              />
            </Field>
            <div className="inline" style={{ gap: 8 }}>
              <Button variant="primary" loading={busy} onClick={() => void verify()}>
                Verify and enable
              </Button>
              <Button
                variant="outline"
                onClick={() => {
                  setSetup(null);
                  setCode("");
                  setError(null);
                }}
              >
                Cancel
              </Button>
            </div>
          </div>
        ) : (
          <div className="stack gap-8" style={{ marginTop: 16, maxWidth: 420 }}>
            <Field label="Current password" required hint="Required to start enrollment.">
              <TextInput
                type="password"
                autoComplete="current-password"
                value={password}
                onChange={(event) => setPassword(event.target.value)}
              />
            </Field>
            <div>
              <Button variant="primary" icon={<ShieldCheck size={14} />} loading={busy} onClick={() => void beginEnrollment()}>
                Set up authenticator
              </Button>
            </div>
          </div>
        )}

        {error ? (
          <div className="danger-box" style={{ marginTop: 12 }} role="alert">
            {error}
          </div>
        ) : null}
      </div>

      <div className="settings-card">
        <div className="row-between" style={{ gap: 12, flexWrap: "wrap" }}>
          <div>
            <h2 className="section-title">Active sessions</h2>
            <p className="small muted">
              Sessions are created when you sign in. Revoke one you no longer recognize. No IP address or device
              fingerprint is stored.
            </p>
          </div>
          {sessions.some((session) => !session.current) ? (
            <Button
              size="sm"
              variant="outline"
              loading={sessionsBusy}
              onClick={() => void revokeOtherSessions()}
            >
              Sign out other sessions
            </Button>
          ) : null}
        </div>
        {sessionsError ? (
          <div className="danger-box" style={{ marginTop: 12 }} role="alert">
            {sessionsError}
          </div>
        ) : null}
        <div className="stack gap-8" style={{ marginTop: 14 }}>
          {sessions.map((session) => (
            <div
              key={session.id}
              className="row-between"
              style={{ gap: 12, padding: "10px 0", borderTop: "1px solid #e5e7eb" }}
            >
              <div>
                <div className="strong">{session.current ? "This session" : "Signed-in session"}</div>
                <div className="small muted">
                  Started {new Date(session.createdAt).toLocaleString()} · expires{" "}
                  {new Date(session.expiresAt).toLocaleDateString()}
                </div>
              </div>
              {session.current ? (
                <Badge tone="success">Current</Badge>
              ) : (
                <Button
                  size="sm"
                  variant="outline"
                  loading={sessionsBusy}
                  onClick={() => void revokeSession(session.id)}
                >
                  Revoke
                </Button>
              )}
            </div>
          ))}
          {!sessions.length && !sessionsError ? (
            <p className="small muted">No active sessions were returned.</p>
          ) : null}
        </div>
      </div>
    </div>
  );
}
