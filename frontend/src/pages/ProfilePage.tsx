import { useEffect, useState } from "react";
import { KeyRound, LogOut, Monitor, ShieldCheck, Trash2 } from "lucide-react";
import { useNavigate } from "react-router-dom";
import { Avatar, Badge, Button, ConfirmDialog, Field, LoadingState, TextArea, TextInput } from "../components/ui";
import { api } from "../lib/api";
import { useAuth } from "../lib/auth";
import { formatDateTime } from "../lib/format";
import { useTitle } from "../lib/hooks";
import { useToast } from "../lib/toast";

type SessionRow = {
  id: string;
  token: string;
  createdAt: string;
  expiresAt: string;
  ipAddress?: string | null;
  userAgent?: string | null;
};

function roleLabel(role: string) {
  if (role === "super_admin") return "Super Admin";
  if (role === "admin") return "Admin";
  return "Member";
}

export default function ProfilePage() {
  useTitle("Profile & security");
  const { user, logout } = useAuth();
  const toast = useToast();
  const navigate = useNavigate();

  const [sessions, setSessions] = useState<SessionRow[]>([]);
  const [currentToken, setCurrentToken] = useState<string | null>(null);
  const [loadingSessions, setLoadingSessions] = useState(true);
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [savingPassword, setSavingPassword] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleteEmail, setDeleteEmail] = useState("");
  const [deleting, setDeleting] = useState(false);
  const [signature, setSignature] = useState("");
  const [signatureSaved, setSignatureSaved] = useState("");
  const [savingSignature, setSavingSignature] = useState(false);

  const loadSessions = async () => {
    setLoadingSessions(true);
    try {
      const [current, rows] = await Promise.all([
        api.get<{ session?: { token?: string } }>("/auth/get-session"),
        api.get<SessionRow[] | { sessions?: SessionRow[] }>("/auth/list-sessions"),
      ]);
      setCurrentToken(current.session?.token ?? null);
      setSessions(Array.isArray(rows) ? rows : (rows.sessions ?? []));
    } catch {
      toast.error("Could not load your active sessions.");
    } finally {
      setLoadingSessions(false);
    }
  };

  useEffect(() => {
    void loadSessions();
    api
      .get<{ user: { emailSignature: string | null } }>("/account/profile")
      .then((result) => {
        setSignature(result.user.emailSignature ?? "");
        setSignatureSaved(result.user.emailSignature ?? "");
      })
      .catch(() => undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const saveSignature = async () => {
    setSavingSignature(true);
    try {
      const result = await api.patch<{ user: { emailSignature: string | null } }>("/account/profile", {
        emailSignature: signature.trim() || null,
      });
      setSignature(result.user.emailSignature ?? "");
      setSignatureSaved(result.user.emailSignature ?? "");
      toast.success("Email signature saved.");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not save your signature.");
    } finally {
      setSavingSignature(false);
    }
  };

  if (!user) return null;

  const changePassword = async () => {
    if (newPassword.length < 12) {
      toast.error("Use at least 12 characters for the new password.");
      return;
    }
    if (newPassword !== confirmPassword) {
      toast.error("The new passwords do not match.");
      return;
    }
    setSavingPassword(true);
    try {
      await api.post("/auth/change-password", {
        currentPassword,
        newPassword,
        revokeOtherSessions: true,
      });
      setCurrentPassword("");
      setNewPassword("");
      setConfirmPassword("");
      toast.success("Password updated. Other sessions were signed out.");
      void loadSessions();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not update your password.");
    } finally {
      setSavingPassword(false);
    }
  };

  const revokeSession = async (token: string) => {
    try {
      await api.post("/auth/revoke-session", { token });
      toast.success("Session signed out.");
      void loadSessions();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not revoke that session.");
    }
  };

  const revokeOthers = async () => {
    try {
      await api.post("/auth/revoke-other-sessions", {});
      toast.success("Other sessions signed out.");
      void loadSessions();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not sign out other sessions.");
    }
  };

  const deleteAccount = async () => {
    setDeleting(true);
    try {
      await api.del("/account", { confirmEmail: deleteEmail });
      toast.success("Your account was deleted.");
      await logout();
      navigate("/login", { replace: true });
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not delete your account.");
    } finally {
      setDeleting(false);
    }
  };

  return (
    <div className="page">
      <div className="page-header">
        <div>
          <h1 className="page-title">Profile &amp; security</h1>
          <p className="page-subtitle">Your account, password and signed-in devices.</p>
        </div>
      </div>

      <div className="settings-card" style={{ marginBottom: 16 }}>
        <div className="inline" style={{ gap: 14, alignItems: "center" }}>
          <Avatar name={user.name} image={user.image} size={48} />
          <div>
            <div className="strong" style={{ fontSize: 17 }}>{user.name}</div>
            <div className="small muted">{user.email}</div>
            <div className="inline" style={{ gap: 6, marginTop: 6 }}>
              <Badge tone={user.role === "member" ? "neutral" : "purple"}>{roleLabel(user.role)}</Badge>
              {user.team ? <Badge tone="outline">{user.team.name}</Badge> : null}
              {user.jobTitle ? <span className="tiny muted">{user.jobTitle}</span> : null}
            </div>
          </div>
        </div>
      </div>

      <div className="settings-card" style={{ marginBottom: 16 }}>
        <h2 className="section-title">Email signature</h2>
        <p className="small muted" style={{ marginBottom: 10 }}>
          Added to mail you send when the mailbox has no signature of its own.
        </p>
        <div className="form-stack" style={{ maxWidth: 520 }}>
          <Field label="Signature" hint="Plain text, up to 1000 characters.">
            <TextArea
              rows={4}
              maxLength={1000}
              value={signature}
              onChange={(event) => setSignature(event.target.value)}
              placeholder="Pat Buyer\nBrightwave Solar"
            />
          </Field>
          <div className="inline" style={{ gap: 8 }}>
            <Button
              variant="primary"
              loading={savingSignature}
              disabled={signature === signatureSaved}
              onClick={() => void saveSignature()}
            >
              Save signature
            </Button>
            {signature !== signatureSaved ? <span className="tiny muted">Unsaved changes</span> : null}
          </div>
        </div>
      </div>

      <div className="settings-card" style={{ marginBottom: 16 }}>
        <h2 className="section-title">
          <KeyRound size={16} /> Change password
        </h2>
        <div className="form-stack" style={{ maxWidth: 420 }}>
          <Field label="Current password" required>
            <TextInput
              type="password"
              autoComplete="current-password"
              value={currentPassword}
              onChange={(event) => setCurrentPassword(event.target.value)}
            />
          </Field>
          <Field label="New password" required hint="At least 12 characters.">
            <TextInput
              type="password"
              autoComplete="new-password"
              value={newPassword}
              onChange={(event) => setNewPassword(event.target.value)}
            />
          </Field>
          <Field label="Confirm new password" required>
            <TextInput
              type="password"
              autoComplete="new-password"
              value={confirmPassword}
              onChange={(event) => setConfirmPassword(event.target.value)}
            />
          </Field>
          <div>
            <Button variant="primary" loading={savingPassword} onClick={() => void changePassword()}>
              Update password
            </Button>
          </div>
        </div>
      </div>

      <div className="settings-card" style={{ marginBottom: 16 }}>
        <div className="row-between" style={{ marginBottom: 8 }}>
          <h2 className="section-title" style={{ margin: 0 }}>
            <Monitor size={16} /> Active sessions
          </h2>
          <Button size="sm" variant="outline" onClick={() => void revokeOthers()} disabled={sessions.length < 2}>
            <LogOut size={14} /> Sign out other sessions
          </Button>
        </div>
        {loadingSessions ? (
          <LoadingState label="Loading sessions" />
        ) : sessions.length === 0 ? (
          <p className="small muted">No active sessions were found.</p>
        ) : (
          <div className="stack gap-8">
            {sessions.map((session) => {
              const isCurrent = Boolean(currentToken && session.token === currentToken);
              return (
                <div key={session.id} className="row-between" style={{ gap: 12, padding: "10px 0", borderBottom: "1px solid var(--border)" }}>
                  <div>
                    <div className="strong">
                      {isCurrent ? "This device" : "Signed-in device"}{" "}
                      {isCurrent ? <Badge tone="success">Current</Badge> : null}
                    </div>
                    <div className="small muted">
                      Started {formatDateTime(session.createdAt)} · Expires {formatDateTime(session.expiresAt)}
                    </div>
                  </div>
                  {!isCurrent ? (
                    <Button size="sm" variant="ghost" onClick={() => void revokeSession(session.token)}>
                      Sign out
                    </Button>
                  ) : null}
                </div>
              );
            })}
          </div>
        )}
      </div>

      <div className="settings-card" style={{ borderColor: "var(--danger-border, #e5b5b5)" }}>
        <h2 className="section-title">
          <ShieldCheck size={16} /> Delete account
        </h2>
        <p className="small muted" style={{ marginBottom: 10 }}>
          Any records you own are transferred to a Super Admin before your account is removed. This cannot be undone.
        </p>
        <Button
          variant="danger"
          onClick={() => {
            setDeleteEmail("");
            setConfirmDelete(true);
          }}
          disabled={user.role === "super_admin"}
          title={user.role === "super_admin" ? "Super Admin accounts cannot be deleted here" : undefined}
        >
          <Trash2 size={15} /> Delete my account
        </Button>
      </div>

      <ConfirmDialog
        open={confirmDelete}
        title="Delete your account?"
        message={
          <div className="form-stack">
            <p className="small">
              This permanently removes your login. Type <strong>{user.email}</strong> to confirm.
            </p>
            <Field label="Email address" required>
              <TextInput
                type="email"
                value={deleteEmail}
                onChange={(event) => setDeleteEmail(event.target.value)}
                autoComplete="off"
              />
            </Field>
          </div>
        }
        confirmLabel="Delete account"
        loading={deleting}
        onCancel={() => setConfirmDelete(false)}
        onConfirm={() => void deleteAccount()}
      />
    </div>
  );
}
