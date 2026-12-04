import { useEffect, useState } from "react";
import {
  Building2,
  Copy,
  Download,
  GitBranch,
  KeyRound,
  LogOut,
  Palette,
  PauseCircle,
  Pencil,
  PlayCircle,
  Plus,
  Save,
  Settings,
  ShieldAlert,
  SlidersHorizontal,
  Mail,
  Trash2,
  Users,
} from "lucide-react";
import {
  Avatar,
  Badge,
  Button,
  ConfirmDialog,
  ErrorState,
  LoadingState,
  Modal,
  Pagination,
  Select,
  TextInput,
} from "../components/ui";
import { api, qs } from "../lib/api";
import { useApi, useDebounced, useTitle } from "../lib/hooks";
import { useAuth } from "../lib/auth";
import { useToast } from "../lib/toast";
import { formatDateTime, formatNumber } from "../lib/format";
import type { Pipeline, Stage, WorkspacePreferences } from "../types";
import { CustomFieldsSection, OutboxSection, TrashSection } from "../components/settings/WorkspaceTools";
import { WorkspacePreferencesSection } from "../components/settings/WorkspacePreferences";
import { MailboxesSection } from "../components/settings/MailboxesSection";

type SettingsUser = {
  id: string;
  name: string;
  email: string;
  image: string | null;
  role: string;
  jobTitle: string | null;
  team: { id: string; name: string } | null;
  lastActiveAt: string | null;
  disabledAt: string | null;
};

type SettingsTeam = { id: string; name: string; description: string | null; lead: { id: string; name: string } | null };

type SettingsData = {
  users: SettingsUser[];
  teams: SettingsTeam[];
  pipelines: Pipeline[];
  counts: { contacts: number; companies: number; deals: number; tickets: number };
  canManage?: boolean;
  workspace: (WorkspacePreferences & { id: string; name: string; slug: string; teamScoping: boolean }) | null;
};

type WorkspaceInvite = {
  id: string;
  email: string;
  role: string;
  token: string;
  expiresAt: string;
  createdAt: string;
};

type AuditEntry = {
  id: string;
  action: string;
  summary: string;
  metadata: Record<string, unknown> | null;
  createdAt: string;
  actor: { id: string; name: string } | null;
};

type AuditData = { rows: AuditEntry[]; total: number; page: number; pageSize: number };

const SECTIONS = [
  { key: "users", label: "Users & Teams", icon: <Users size={15} strokeWidth={1.75} /> },
  { key: "teams", label: "Teams", icon: <Building2 size={15} strokeWidth={1.75} /> },
  { key: "pipelines", label: "Deal pipelines", icon: <GitBranch size={15} strokeWidth={1.75} /> },
  { key: "workspace", label: "Workspace & access", icon: <KeyRound size={15} strokeWidth={1.75} /> },
  { key: "preferences", label: "Workspace preferences", icon: <Palette size={15} strokeWidth={1.75} /> },
  { key: "fields", label: "Custom fields", icon: <SlidersHorizontal size={15} strokeWidth={1.75} /> },
  { key: "outbox", label: "Email outbox", icon: <Mail size={15} strokeWidth={1.75} /> },
  { key: "mailboxes", label: "Mailboxes", icon: <Mail size={15} strokeWidth={1.75} /> },
  { key: "trash", label: "Trash", icon: <Trash2 size={15} strokeWidth={1.75} /> },
];

function roleLabel(role: string) {
  if (role === "super_admin") return "Super Admin";
  if (role === "admin") return "Admin";
  return "Member";
}

export default function SettingsPage() {
  useTitle("Settings");
  const { data, loading, error, reload } = useApi<SettingsData>("/settings");
  const { user: currentUser, refresh: refreshAuth } = useAuth();
  const toast = useToast();
  const [section, setSection] = useState("users");
  const [savingUserId, setSavingUserId] = useState<string | null>(null);
  const [inviteEmail, setInviteEmail] = useState("");
  const [inviteRole, setInviteRole] = useState("member");
  const [inviteBusy, setInviteBusy] = useState(false);
  const [scopeBusy, setScopeBusy] = useState(false);
  const [teamName, setTeamName] = useState("");
  const [teamDescription, setTeamDescription] = useState("");
  const [teamBusy, setTeamBusy] = useState(false);
  const [editingTeamId, setEditingTeamId] = useState<string | null>(null);
  const [editTeamName, setEditTeamName] = useState("");
  const [editTeamDescription, setEditTeamDescription] = useState("");
  const [editTeamLeadId, setEditTeamLeadId] = useState("");
  const [teamEditBusy, setTeamEditBusy] = useState(false);
  const [deleteTeamTarget, setDeleteTeamTarget] = useState<SettingsTeam | null>(null);
  const [deletingTeam, setDeletingTeam] = useState(false);
  const isSuperAdmin = currentUser?.role === "super_admin";
  const isAdmin = isSuperAdmin || currentUser?.role === "admin";
  const visibleSections = SECTIONS.filter((item) => item.key !== "mailboxes" || isSuperAdmin);
  const [auditQuery, setAuditQuery] = useState("");
  const [auditAction, setAuditAction] = useState("");
  const [auditPage, setAuditPage] = useState(1);
  const debouncedAuditQuery = useDebounced(auditQuery, 300);
  const debouncedAuditAction = useDebounced(auditAction, 300);
  const auditParams = { q: debouncedAuditQuery, action: debouncedAuditAction, page: auditPage, pageSize: 25 };
  const audit = useApi<AuditData>(isAdmin ? `/settings/audit${qs(auditParams)}` : null);
  const invites = useApi<{ invites: WorkspaceInvite[] }>(isAdmin ? "/workspaces/invites" : null);
  const [deleteTarget, setDeleteTarget] = useState<SettingsUser | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [resetLink, setResetLink] = useState<{ name: string; email: string; url: string } | null>(null);
  const [resetLinkOpener, setResetLinkOpener] = useState<HTMLElement | null>(null);
  const [resetLinkLoading, setResetLinkLoading] = useState<string | null>(null);

  useEffect(() => {
    const applyHash = () => {
      const hash = window.location.hash.replace("#", "");
      if (SECTIONS.some((item) => item.key === hash)) setSection(hash);
    };
    applyHash();
    window.addEventListener("hashchange", applyHash);
    return () => window.removeEventListener("hashchange", applyHash);
  }, []);

  const changeSection = (key: string) => {
    setSection(key);
    window.history.replaceState(null, "", `#${key}`);
  };

  const updateUser = async (userId: string, payload: { role?: string; teamId?: string | null }) => {
    setSavingUserId(userId);
    try {
      await api.patch(`/settings/users/${userId}`, payload);
      toast.success("User access updated.");
      reload();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not update this user.");
    } finally {
      setSavingUserId(null);
    }
  };

  const setUserDisabled = async (user: SettingsUser, disabled: boolean) => {
    setSavingUserId(user.id);
    try {
      await api.patch(`/settings/users/${user.id}`, { disabled });
      toast.success(disabled ? `${user.name} suspended.` : `${user.name} reactivated.`);
      reload();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not update this user.");
    } finally {
      setSavingUserId(null);
    }
  };

  const forceSignOut = async (user: SettingsUser) => {
    setSavingUserId(user.id);
    try {
      const result = await api.post<{ revoked: number }>(`/settings/users/${user.id}/sign-out`, {});
      toast.success(`Revoked ${result.revoked} session${result.revoked === 1 ? "" : "s"} for ${user.name}.`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not revoke this user's sessions.");
    } finally {
      setSavingUserId(null);
    }
  };

  const createResetLink = async (user: SettingsUser) => {
    setResetLinkOpener(document.activeElement instanceof HTMLElement ? document.activeElement : null);
    setResetLinkLoading(user.id);
    try {
      const result = await api.post<{ url: string; email: string }>(`/account/reset-link/${user.id}`, {});
      setResetLink({ name: user.name, email: result.email, url: result.url });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not create a reset link.");
    } finally {
      setResetLinkLoading(null);
    }
  };

  const deleteUser = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      const result = await api.del<{ transferred: Record<string, number> }>(`/settings/users/${deleteTarget.id}`);
      const total = Object.values(result.transferred).reduce((sum, count) => sum + count, 0);
      toast.success(`${deleteTarget.name} deleted. ${total} record${total === 1 ? "" : "s"} transferred to you.`);
      setDeleteTarget(null);
      reload();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not delete this member.");
    } finally {
      setDeleting(false);
    }
  };

  const exportAudit = async () => {
    try {
      await api.download(`/settings/audit/export${qs(auditParams)}`, "moonlight-audit-log.csv");
      toast.success("Audit log exported.");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not export the audit log.");
    }
  };

  const copyResetLink = async () => {
    if (!resetLink) return;
    try {
      await navigator.clipboard.writeText(resetLink.url);
      toast.success("Reset link copied.");
    } catch {
      toast.error("Copy failed. Select the link and copy it manually.");
    }
  };

  const setTeamScoping = async (teamScoping: boolean) => {
    setScopeBusy(true);
    try {
      await api.patch("/settings/workspace", { teamScoping });
      toast.success(teamScoping ? "Team record scoping enabled." : "Team record scoping disabled.");
      reload();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not update workspace settings.");
    } finally {
      setScopeBusy(false);
    }
  };

  const createTeam = async () => {
    if (teamName.trim().length < 2) {
      toast.error("Enter a team name.");
      return;
    }
    setTeamBusy(true);
    try {
      await api.post("/settings/teams", {
        name: teamName.trim(),
        description: teamDescription.trim() || null,
      });
      setTeamName("");
      setTeamDescription("");
      toast.success("Team created.");
      reload();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not create the team.");
    } finally {
      setTeamBusy(false);
    }
  };

  const beginTeamEdit = (team: SettingsTeam) => {
    setEditingTeamId(team.id);
    setEditTeamName(team.name);
    setEditTeamDescription(team.description ?? "");
    setEditTeamLeadId(team.lead?.id ?? "");
  };

  const cancelTeamEdit = () => {
    setEditingTeamId(null);
    setEditTeamName("");
    setEditTeamDescription("");
    setEditTeamLeadId("");
  };

  const saveTeam = async (team: SettingsTeam) => {
    if (editTeamName.trim().length < 2) {
      toast.error("Enter a team name.");
      return;
    }
    setTeamEditBusy(true);
    try {
      await api.patch(`/settings/teams/${team.id}`, {
        name: editTeamName.trim(),
        description: editTeamDescription.trim() || null,
        leadId: editTeamLeadId || null,
      });
      toast.success("Team updated.");
      cancelTeamEdit();
      reload();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not update the team.");
    } finally {
      setTeamEditBusy(false);
    }
  };

  const deleteTeam = async () => {
    if (!deleteTeamTarget) return;
    setDeletingTeam(true);
    try {
      const result = await api.del<{ membersUnassigned: number }>(`/settings/teams/${deleteTeamTarget.id}`);
      toast.success(
        `${deleteTeamTarget.name} deleted. ${result.membersUnassigned} member${result.membersUnassigned === 1 ? "" : "s"} unassigned.`,
      );
      setDeleteTeamTarget(null);
      reload();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not delete the team.");
    } finally {
      setDeletingTeam(false);
    }
  };

  const createInvite = async () => {
    setInviteBusy(true);
    try {
      await api.post("/workspaces/invites", { email: inviteEmail.trim(), role: inviteRole });
      setInviteEmail("");
      toast.success("Invitation created.");
      invites.reload();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not create the invitation.");
    } finally {
      setInviteBusy(false);
    }
  };

  const revokeInvite = async (invite: WorkspaceInvite) => {
    try {
      await api.del(`/workspaces/invites/${invite.id}`);
      toast.success("Invitation revoked.");
      invites.reload();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not revoke the invitation.");
    }
  };

  const copyInvite = async (invite: WorkspaceInvite) => {
    const url = `${window.location.origin}/signup?invite=${invite.token}`;
    try {
      await navigator.clipboard.writeText(url);
      toast.success("Invitation link copied.");
    } catch {
      toast.error("Copy failed. Select the link and copy it manually.");
    }
  };

  if (loading && !data) {
    return (
      <div className="page">
        <LoadingState label="Loading settings" />
      </div>
    );
  }
  if (error || !data) {
    return (
      <div className="page">
        <ErrorState message={error ?? "We couldn't load settings."} onRetry={reload} />
      </div>
    );
  }

  return (
    <div className="page">
      <div className="page-header">
        <div>
          <h1 className="page-title">
            <Settings size={22} strokeWidth={1.75} style={{ color: "var(--muted)" }} /> Settings
          </h1>
          <p className="page-subtitle">
            {data.counts.contacts} contacts · {data.counts.companies} companies · {data.counts.deals} deals ·{" "}
            {data.counts.tickets} tickets
          </p>
        </div>
        {!isAdmin ? (
          <Badge tone="warning">
            <ShieldAlert size={12} /> Admin access required to change settings
          </Badge>
        ) : null}
      </div>

      <div className="settings-grid">
        <nav className="settings-nav" aria-label="Settings sections">
          {visibleSections.map((item) => (
            <button
              key={item.key}
              type="button"
              className={section === item.key ? "active" : ""}
              onClick={() => changeSection(item.key)}
            >
              <span className="inline" style={{ gap: 8 }}>
                {item.icon}
                {item.label}
              </span>
            </button>
          ))}
        </nav>

        <div className="stack gap-16">
          {section === "users" ? (
            <div className="settings-card">
              <div className="row-between" style={{ marginBottom: 4 }}>
                <div>
                  <h2 className="section-title">Users &amp; Teams</h2>
                  <p className="small muted">Roles and team membership for your workspace.</p>
                </div>
                <Badge tone="neutral">{data.users.length} {data.users.length === 1 ? "user" : "users"}</Badge>
              </div>
              {data.users.map((user) => (
                <div className="user-row" key={user.id} style={{ flexWrap: "wrap" }}>
                  <Avatar name={user.name} image={user.image} size={38} />
                  <div className="user-main">
                    <div className="strong">{user.name}</div>
                    <div className="small muted">{user.email}</div>
                    <div className="inline" style={{ gap: 6, marginTop: 4, flexWrap: "wrap" }}>
                      <span className="tiny muted">{user.jobTitle ?? "Team member"}</span>
                      {user.team ? <Badge tone="outline">{user.team.name}</Badge> : null}
                      <span className="tiny muted">Last active {user.lastActiveAt ? formatDateTime(user.lastActiveAt) : "--"}</span>
                    </div>
                  </div>
                  <div className="inline" style={{ gap: 8, flexWrap: "wrap", justifyContent: "flex-end" }}>
                    <Select
                      className="role-select"
                      aria-label={`Role for ${user.name}`}
                      value={user.role}
                      disabled={!isAdmin || savingUserId === user.id}
                      onChange={(event) => void updateUser(user.id, { role: event.target.value })}
                    >
                      <option value="member">Member</option>
                      <option value="admin">Admin</option>
                      <option value="super_admin">Super Admin</option>
                    </Select>
                    <Select
                      aria-label={`Team for ${user.name}`}
                      value={user.team?.id ?? ""}
                      style={{ width: 160 }}
                      disabled={!isAdmin || savingUserId === user.id}
                      onChange={(event) => void updateUser(user.id, { teamId: event.target.value || null })}
                    >
                      <option value="">No team</option>
                      {data.teams.map((team) => (
                        <option key={team.id} value={team.id}>
                          {team.name}
                        </option>
                      ))}
                    </Select>
                    {user.disabledAt ? <Badge tone="danger">Suspended</Badge> : null}
                  </div>
                  {isAdmin ? (
                    <div className="inline" style={{ gap: 4, flexWrap: "wrap", justifyContent: "flex-end", width: "100%" }}>
                      <Button
                        size="sm"
                        variant="ghost"
                        icon={user.disabledAt ? <PlayCircle size={14} /> : <PauseCircle size={14} />}
                        loading={savingUserId === user.id}
                        disabled={user.id === currentUser?.id}
                        onClick={() => void setUserDisabled(user, !user.disabledAt)}
                      >
                        {user.disabledAt ? "Reactivate" : "Suspend"}
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        icon={<LogOut size={14} />}
                        loading={savingUserId === user.id}
                        onClick={() => void forceSignOut(user)}
                      >
                        Sign out
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        icon={<KeyRound size={14} />}
                        loading={resetLinkLoading === user.id}
                        onClick={() => void createResetLink(user)}
                      >
                        Reset link
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        icon={<Trash2 size={14} />}
                        disabled={user.id === currentUser?.id}
                        onClick={() => setDeleteTarget(user)}
                      >
                        Delete
                      </Button>
                    </div>
                  ) : null}
                </div>
              ))}
              {!isAdmin ? (
                <div className="info-box" style={{ marginTop: 12 }}>
                  Sign in as a Super Admin or Admin to change roles and team membership. The server also rejects
                  unauthorized role changes.
                </div>
              ) : null}
            </div>
          ) : null}

          {section === "teams" ? (
            <div className="settings-card">
              <h2 className="section-title">Teams</h2>
              <p className="small muted" style={{ marginBottom: 14 }}>
                Teams group users for ownership, reporting and routing.
              </p>
              {isAdmin ? (
                <div className="inline" style={{ gap: 8, flexWrap: "wrap", marginBottom: 16 }}>
                  <TextInput
                    value={teamName}
                    placeholder="Team name"
                    aria-label="New team name"
                    style={{ minWidth: 200, flex: 1 }}
                    onChange={(event) => setTeamName(event.target.value)}
                  />
                  <TextInput
                    value={teamDescription}
                    placeholder="Description (optional)"
                    aria-label="New team description"
                    style={{ minWidth: 220, flex: 1 }}
                    onChange={(event) => setTeamDescription(event.target.value)}
                  />
                  <Button variant="primary" icon={<Plus size={14} />} loading={teamBusy} onClick={() => void createTeam()}>
                    Create team
                  </Button>
                </div>
              ) : null}
              {!data.teams.length ? (
                <div className="small muted" style={{ marginBottom: 14 }}>
                  No teams yet. Create one, then assign members from Users &amp; Teams.
                </div>
              ) : null}
              <div className="report-grid">
                {data.teams.map((team) => {
                  const members = data.users.filter((user) => user.team?.id === team.id);
                  const editing = editingTeamId === team.id;
                  return (
                    <div key={team.id} className="card card-pad">
                      <div className="row-between">
                        <div>
                          <div className="strong">{team.name}</div>
                          <div className="tiny muted" style={{ marginTop: 2 }}>
                            {team.lead ? `Lead: ${team.lead.name}` : "No lead assigned"}
                          </div>
                        </div>
                        <div className="inline" style={{ gap: 6 }}>
                          <Badge tone="info">{members.length} {members.length === 1 ? "member" : "members"}</Badge>
                          {isAdmin && !editing ? (
                            <>
                              <Button
                                variant="ghost"
                                size="sm"
                                aria-label={`Edit ${team.name}`}
                                icon={<Pencil size={14} />}
                                onClick={() => beginTeamEdit(team)}
                              >
                                Edit
                              </Button>
                              <Button
                                variant="ghost"
                                size="sm"
                                aria-label={`Delete ${team.name}`}
                                icon={<Trash2 size={14} />}
                                onClick={() => setDeleteTeamTarget(team)}
                              >
                                Delete
                              </Button>
                            </>
                          ) : null}
                        </div>
                      </div>
                      {editing ? (
                        <div className="stack gap-8" style={{ marginTop: 12 }}>
                          <TextInput
                            value={editTeamName}
                            aria-label={`Team name for ${team.name}`}
                            placeholder="Team name"
                            onChange={(event) => setEditTeamName(event.target.value)}
                          />
                          <TextInput
                            value={editTeamDescription}
                            aria-label={`Team description for ${team.name}`}
                            placeholder="Description (optional)"
                            onChange={(event) => setEditTeamDescription(event.target.value)}
                          />
                          <Select
                            value={editTeamLeadId}
                            aria-label={`Team lead for ${team.name}`}
                            onChange={(event) => setEditTeamLeadId(event.target.value)}
                          >
                            <option value="">No team lead</option>
                            {members.map((member) => (
                              <option key={member.id} value={member.id}>
                                {member.name}
                              </option>
                            ))}
                          </Select>
                          <div className="inline" style={{ gap: 8 }}>
                            <Button
                              variant="primary"
                              size="sm"
                              icon={<Save size={14} />}
                              loading={teamEditBusy}
                              onClick={() => void saveTeam(team)}
                            >
                              Save team
                            </Button>
                            <Button variant="outline" size="sm" onClick={cancelTeamEdit}>
                              Cancel
                            </Button>
                          </div>
                        </div>
                      ) : (
                        <>
                          <p className="small muted" style={{ marginTop: 4 }}>
                            {team.description ?? "No description."}
                          </p>
                          <div className="stack gap-8" style={{ marginTop: 12 }}>
                            {members.map((member) => (
                              <div key={member.id} className="inline" style={{ gap: 8 }}>
                                <Avatar name={member.name} image={member.image} size={24} />
                                <span className="small">{member.name}</span>
                                <span className="tiny muted">{roleLabel(member.role)}</span>
                              </div>
                            ))}
                            {!members.length ? <span className="small muted">No members assigned.</span> : null}
                          </div>
                        </>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          ) : null}

          {section === "pipelines" ? (
            <div className="stack gap-16">
              {data.pipelines.map((pipeline) => (
                <PipelineEditor
                  key={pipeline.id}
                  pipeline={pipeline}
                  disabled={!isAdmin}
                  onSaved={reload}
                />
              ))}
            </div>
          ) : null}

          {section === "fields" ? <CustomFieldsSection isAdmin={isAdmin} /> : null}
          {section === "outbox" ? <OutboxSection isAdmin={isAdmin} /> : null}
          {section === "mailboxes" && isSuperAdmin ? <MailboxesSection /> : null}
          {section === "trash" ? <TrashSection isAdmin={isAdmin} /> : null}

          {section === "preferences" && data.workspace ? (
            <WorkspacePreferencesSection
              workspace={data.workspace}
              isAdmin={Boolean(isAdmin)}
              isSuperAdmin={currentUser?.role === "super_admin"}
              onSaved={async () => {
                reload();
                await refreshAuth();
              }}
            />
          ) : null}

          {section === "workspace" ? (
            <div className="stack gap-16">
              <div className="settings-card">
                <div className="row-between">
                  <div>
                    <h2 className="section-title">Workspace</h2>
                    <p className="small muted">This company has its own isolated CRM data and users.</p>
                  </div>
                  <Badge tone="info">{data.workspace?.name ?? "Workspace"}</Badge>
                </div>
                <div className="detail-grid" style={{ marginTop: 16 }}>
                  <div>
                    <div className="detail-item-label">Workspace name</div>
                    <div className="detail-item-value">{data.workspace?.name ?? "--"}</div>
                  </div>
                  <div>
                    <div className="detail-item-label">Workspace slug</div>
                    <div className="detail-item-value">{data.workspace?.slug ?? "--"}</div>
                  </div>
                  <div>
                    <div className="detail-item-label">Contacts</div>
                    <div className="detail-item-value">{formatNumber(data.counts.contacts)}</div>
                  </div>
                  <div>
                    <div className="detail-item-label">Deals</div>
                    <div className="detail-item-value">{formatNumber(data.counts.deals)}</div>
                  </div>
                </div>
                <div className="row-between" style={{ marginTop: 18, gap: 12, flexWrap: "wrap" }}>
                  <div>
                    <div className="strong">Team record scoping</div>
                    <div className="small muted">
                      When enabled, Members only see records owned by their team. Admins and Super Admins always see everything.
                    </div>
                  </div>
                  <label className="inline" style={{ gap: 7, cursor: isAdmin ? "pointer" : "default" }}>
                    <input
                      type="checkbox"
                      className="checkbox"
                      checked={Boolean(data.workspace?.teamScoping)}
                      disabled={!isAdmin || scopeBusy}
                      onChange={(event) => void setTeamScoping(event.target.checked)}
                    />
                    <span className="small">{data.workspace?.teamScoping ? "Enabled" : "Disabled"}</span>
                  </label>
                </div>
              </div>

              <div className="settings-card">
                <h2 className="section-title">Invite teammates</h2>
                <p className="small muted" style={{ marginBottom: 14 }}>
                  Invitations are tied to the invitee&apos;s email address and expire after seven days.
                </p>
                {isAdmin ? (
                  <>
                    <div className="inline" style={{ gap: 8, flexWrap: "wrap" }}>
                      <TextInput
                        value={inviteEmail}
                        placeholder="teammate@company.com"
                        aria-label="Invite email address"
                        style={{ minWidth: 240, flex: 1 }}
                        onChange={(event) => setInviteEmail(event.target.value)}
                      />
                      <Select
                        aria-label="Invite role"
                        value={inviteRole}
                        style={{ width: 130, flex: "0 0 130px" }}
                        onChange={(event) => setInviteRole(event.target.value)}
                      >
                        <option value="member">Member</option>
                        <option value="admin">Admin</option>
                      </Select>
                      <Button variant="primary" icon={<Plus size={14} />} loading={inviteBusy} onClick={() => void createInvite()}>
                        Create invite
                      </Button>
                    </div>
                    {invites.error ? <div className="danger-box" style={{ marginTop: 10 }}>{invites.error}</div> : null}
                    <div style={{ marginTop: 16 }}>
                      {invites.loading ? <LoadingState label="Loading invitations" /> : null}
                      {invites.data?.invites.map((invite) => (
                        <div className="recent-activity" key={invite.id}>
                          <div style={{ flex: 1, minWidth: 0 }}>
                            <div className="truncate">{invite.email}</div>
                            <div className="tiny muted">
                              {roleLabel(invite.role)} · expires {formatDateTime(invite.expiresAt)}
                            </div>
                          </div>
                          <Button size="sm" variant="ghost" icon={<Copy size={14} />} onClick={() => void copyInvite(invite)}>
                            Copy link
                          </Button>
                          <Button size="sm" variant="ghost" icon={<Trash2 size={14} />} onClick={() => void revokeInvite(invite)}>
                            Revoke
                          </Button>
                        </div>
                      ))}
                      {invites.data && !invites.loading && !invites.data.invites.length ? (
                        <div className="small muted" style={{ padding: "10px 0" }}>No pending invitations.</div>
                      ) : null}
                    </div>
                  </>
                ) : (
                  <div className="info-box">Only administrators can invite teammates.</div>
                )}
              </div>

              {isAdmin ? (
                <div className="settings-card">
                  <div className="row-between" style={{ marginBottom: 8 }}>
                    <h2 className="section-title" style={{ margin: 0 }}>Audit log</h2>
                    <Button size="sm" variant="outline" icon={<Download size={14} />} onClick={() => void exportAudit()}>
                      Export CSV
                    </Button>
                  </div>
                  <div className="inline" style={{ gap: 8, marginBottom: 10, flexWrap: "wrap" }}>
                    <TextInput
                      value={auditQuery}
                      placeholder="Search summary or actor"
                      aria-label="Search audit log"
                      style={{ maxWidth: 260 }}
                      onChange={(event) => {
                        setAuditQuery(event.target.value);
                        setAuditPage(1);
                      }}
                    />
                    <TextInput
                      value={auditAction}
                      placeholder="Action contains, e.g. user."
                      aria-label="Filter audit log by action"
                      style={{ maxWidth: 220 }}
                      onChange={(event) => {
                        setAuditAction(event.target.value);
                        setAuditPage(1);
                      }}
                    />
                  </div>
                  {audit.loading ? <LoadingState label="Loading audit log" /> : null}
                  {audit.error ? <div className="danger-box">{audit.error}</div> : null}
                  {audit.data?.rows.map((entry) => (
                    <div key={entry.id} className="recent-activity">
                      <Badge tone="outline">{entry.action}</Badge>
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div className="truncate">{entry.summary}</div>
                        <div className="tiny muted">
                          {entry.actor?.name ?? "System"} · {formatDateTime(entry.createdAt)}
                          {entry.metadata ? ` · ${Object.keys(entry.metadata).join(", ")}` : ""}
                        </div>
                      </div>
                    </div>
                  ))}
                  {audit.data && !audit.loading && !audit.data.rows.length ? (
                    <div className="small muted" style={{ padding: "10px 0" }}>
                      No audit entries match those filters.
                    </div>
                  ) : null}
                  {audit.data && audit.data.total > audit.data.pageSize ? (
                    <Pagination
                      page={audit.data.page}
                      pageSize={audit.data.pageSize}
                      total={audit.data.total}
                      onPage={(page) => setAuditPage(page)}
                    />
                  ) : null}
                </div>
              ) : null}
            </div>
          ) : null}
        </div>
      </div>

      <ConfirmDialog
        open={Boolean(deleteTeamTarget)}
        title={`Delete ${deleteTeamTarget?.name ?? "this team"}?`}
        message="Members will remain in the workspace but will no longer be assigned to a team. Records owned by members are unchanged."
        confirmLabel="Delete team"
        loading={deletingTeam}
        onCancel={() => setDeleteTeamTarget(null)}
        onConfirm={() => void deleteTeam()}
      />

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        title={`Delete ${deleteTarget?.name ?? "this member"}?`}
        message={
          <>
            This permanently deletes the account and revokes its sessions. Every record owned by this member — companies,
            contacts, deals, tickets, tasks, activities, sequences, conversations, templates, imports and saved views —
            is transferred to you before deletion.
          </>
        }
        confirmLabel="Delete member"
        loading={deleting}
        onCancel={() => setDeleteTarget(null)}
        onConfirm={() => void deleteUser()}
      />

      <Modal
        open={Boolean(resetLink)}
        title="Password reset link"
        subtitle="Copy the one-time link and share it with the member."
        returnFocus={resetLinkOpener}
        onClose={() => setResetLink(null)}
        footer={
          <>
            <Button variant="outline" onClick={() => setResetLink(null)}>
              Close
            </Button>
            <Button variant="primary" icon={<Copy size={14} />} onClick={() => void copyResetLink()}>
              Copy link
            </Button>
          </>
        }
      >
        {resetLink ? (
          <div className="stack gap-12">
            <div className="small muted">
              For <span className="strong">{resetLink.name}</span> ({resetLink.email}). The link expires after one use.
            </div>
            <TextInput readOnly value={resetLink.url} aria-label="Password reset link" onFocus={(event) => event.target.select()} />
          </div>
        ) : null}
      </Modal>
    </div>
  );
}

function PipelineEditor({
  pipeline,
  disabled,
  onSaved,
}: {
  pipeline: Pipeline;
  disabled: boolean;
  onSaved: () => void;
}) {
  const toast = useToast();
  const [stages, setStages] = useState<{ id?: string; name: string; probability: number; isClosedWon: boolean; isClosedLost: boolean }[]>(
    pipeline.stages.map((stage: Stage) => ({
      id: stage.id,
      name: stage.name,
      probability: stage.probability,
      isClosedWon: stage.isClosedWon,
      isClosedLost: stage.isClosedLost,
    })),
  );
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const save = async () => {
    setError(null);
    if (stages.some((stage) => !stage.name.trim())) {
      setError("Every stage needs a name.");
      return;
    }
    if (stages.some((stage) => stage.probability < 0 || stage.probability > 100)) {
      setError("Probabilities must be between 0 and 100.");
      return;
    }
    setSaving(true);
    try {
      const response = await api.patch<{ pipeline: Pipeline }>(`/settings/pipelines/${pipeline.id}`, {
        stages: stages.map((stage) => ({
          id: stage.id,
          name: stage.name.trim(),
          probability: Math.round(stage.probability),
          isClosedWon: stage.isClosedWon,
          isClosedLost: stage.isClosedLost,
        })),
      });
      setStages(
        response.pipeline.stages.map((stage) => ({
          id: stage.id,
          name: stage.name,
          probability: stage.probability,
          isClosedWon: stage.isClosedWon,
          isClosedLost: stage.isClosedLost,
        })),
      );
      toast.success(`${pipeline.name} updated.`);
      onSaved();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save the pipeline.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="settings-card">
      <div className="row-between" style={{ marginBottom: 12 }}>
        <div>
          <h2 className="section-title">{pipeline.name}</h2>
          <p className="small muted">
            {pipeline.objectType === "deal" ? "Deal stages and win probabilities" : "Support ticket stages"}
          </p>
        </div>
        <Badge tone="outline">{stages.length} stages</Badge>
      </div>

      <div className="pipeline-header">
        <span>Stage name</span>
        <span>Probability</span>
        <span />
      </div>
      {stages.map((stage, index) => (
        <div className="pipeline-editor-row" key={stage.id ?? `new-${index}`}>
          <TextInput
            value={stage.name}
            disabled={disabled}
            aria-label={`Stage ${index + 1} name`}
            onChange={(event) =>
              setStages((current) => current.map((item, itemIndex) => (itemIndex === index ? { ...item, name: event.target.value } : item)))
            }
          />
          <div className="inline" style={{ gap: 4 }}>
            <TextInput
              type="number"
              min={0}
              max={100}
              value={stage.probability}
              disabled={disabled}
              aria-label={`Stage ${index + 1} probability`}
              onChange={(event) =>
                setStages((current) =>
                  current.map((item, itemIndex) =>
                    itemIndex === index ? { ...item, probability: Number(event.target.value) } : item,
                  ),
                )
              }
            />
            <span className="small muted">%</span>
          </div>
          <span />
        </div>
      ))}

      {error ? <div className="danger-box" style={{ marginTop: 8 }}>{error}</div> : null}

      <div className="inline" style={{ gap: 8, marginTop: 14 }}>
        <Button
          variant="outline"
          size="sm"
          icon={<Plus size={14} />}
          disabled={disabled}
          onClick={() =>
            setStages((current) => [...current, { name: "New stage", probability: 0, isClosedWon: false, isClosedLost: false }])
          }
        >
          Add stage
        </Button>
        <span className="spacer" />
        <Button variant="primary" size="sm" icon={<Save size={14} />} loading={saving} disabled={disabled} onClick={() => void save()}>
          Save changes
        </Button>
      </div>
      <p className="tiny muted" style={{ marginTop: 8 }}>
        Probabilities drive weighted pipeline totals and deal forecasts. Existing stages cannot be removed while deals use
        them.
      </p>
    </div>
  );
}
