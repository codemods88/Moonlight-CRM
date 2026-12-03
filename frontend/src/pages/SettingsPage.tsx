import { useEffect, useState } from "react";
import {
  Building2,
  Database,
  GitBranch,
  Plus,
  Save,
  Settings,
  ShieldAlert,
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
  Select,
  TextInput,
} from "../components/ui";
import { api } from "../lib/api";
import { useApi, useTitle } from "../lib/hooks";
import { useAuth } from "../lib/auth";
import { useToast } from "../lib/toast";
import { formatDate, formatDateTime } from "../lib/format";
import type { Pipeline, Stage } from "../types";

type SettingsUser = {
  id: string;
  name: string;
  email: string;
  image: string | null;
  role: string;
  jobTitle: string | null;
  team: { id: string; name: string } | null;
  lastActiveAt: string | null;
};

type SettingsData = {
  users: SettingsUser[];
  teams: { id: string; name: string; description: string | null }[];
  pipelines: Pipeline[];
  counts: { contacts: number; companies: number; deals: number; tickets: number };
  auditLogs: { id: string; action: string; summary: string; createdAt: string; actor: { name: string } | null }[];
  demo: { description: string; seedDate: string | null; seedVersion: string | null };
};

const SECTIONS = [
  { key: "users", label: "Users & Teams", icon: <Users size={15} strokeWidth={1.75} /> },
  { key: "teams", label: "Teams", icon: <Building2 size={15} strokeWidth={1.75} /> },
  { key: "pipelines", label: "Deal pipelines", icon: <GitBranch size={15} strokeWidth={1.75} /> },
  { key: "demo", label: "Demo data", icon: <Database size={15} strokeWidth={1.75} /> },
];

function roleLabel(role: string) {
  if (role === "super_admin") return "Super Admin";
  if (role === "admin") return "Admin";
  return "Member";
}

export default function SettingsPage() {
  useTitle("Settings");
  const { data, loading, error, reload } = useApi<SettingsData>("/settings");
  const { user: currentUser } = useAuth();
  const toast = useToast();
  const [section, setSection] = useState("users");
  const [savingUserId, setSavingUserId] = useState<string | null>(null);
  const [resetOpen, setResetOpen] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [resetResult, setResetResult] = useState<{ counts: Record<string, number>; seedDate: string } | null>(null);
  const isAdmin = currentUser?.role === "super_admin" || currentUser?.role === "admin";

  useEffect(() => {
    const hash = window.location.hash.replace("#", "");
    if (SECTIONS.some((item) => item.key === hash)) setSection(hash);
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

  const resetDemo = async () => {
    setResetting(true);
    try {
      const result = await api.post<{ counts: Record<string, number>; seedDate: string }>("/settings/reset-demo", {});
      setResetResult({ counts: result.counts, seedDate: result.seedDate });
      setResetOpen(false);
      toast.success("Demo data recreated. Reloading the portal…");
      window.setTimeout(() => window.location.reload(), 1800);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not reset the demo data.");
    } finally {
      setResetting(false);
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
          {SECTIONS.map((item) => (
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
                  <p className="small muted">Roles and team membership for the Brightwave Solar portal.</p>
                </div>
                <Badge tone="neutral">{data.users.length} users</Badge>
              </div>
              {data.users.map((user) => (
                <div className="user-row" key={user.id}>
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
                  </div>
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
              <div className="report-grid">
                {data.teams.map((team) => {
                  const members = data.users.filter((user) => user.team?.id === team.id);
                  return (
                    <div key={team.id} className="card card-pad">
                      <div className="row-between">
                        <div className="strong">{team.name}</div>
                        <Badge tone="info">{members.length} members</Badge>
                      </div>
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

          {section === "demo" ? (
            <div className="settings-card">
              <h2 className="section-title">Demo data</h2>
              <div className="info-box" style={{ marginTop: 10 }}>
                This portal is filled with fictional sample data for Brightwave Solar.
              </div>
              <p className="small muted" style={{ marginTop: 12 }}>
                Resetting removes the current demo records and recreates the deterministic seed. The authenticated
                administrator is preserved. Emails and sequences are simulation-only.
              </p>
              <div className="detail-grid" style={{ marginTop: 16 }}>
                <div>
                  <div className="detail-item-label">Seed date</div>
                  <div className="detail-item-value">{data.demo.seedDate ? formatDate(data.demo.seedDate) : "--"}</div>
                </div>
                <div>
                  <div className="detail-item-label">Seed version</div>
                  <div className="detail-item-value">{data.demo.seedVersion ?? "--"}</div>
                </div>
                <div>
                  <div className="detail-item-label">Contacts</div>
                  <div className="detail-item-value">{data.counts.contacts.toLocaleString("en-US")}</div>
                </div>
                <div>
                  <div className="detail-item-label">Deals</div>
                  <div className="detail-item-value">{data.counts.deals.toLocaleString("en-US")}</div>
                </div>
              </div>
              {resetResult ? (
                <div className="success-box" style={{ marginTop: 14 }}>
                  Recreated {resetResult.counts.contacts ?? 0} contacts, {resetResult.counts.companies ?? 0} companies,{" "}
                  {resetResult.counts.deals ?? 0} deals, {resetResult.counts.tickets ?? 0} tickets and{" "}
                  {resetResult.counts.activities ?? 0} activities. Reloading…
                </div>
              ) : null}
              <div className="inline" style={{ gap: 8, marginTop: 16 }}>
                <Button
                  variant="danger"
                  icon={<Trash2 size={15} strokeWidth={1.75} />}
                  disabled={!isAdmin}
                  onClick={() => setResetOpen(true)}
                >
                  Reset demo data
                </Button>
                {!isAdmin ? <span className="small muted">Only administrators can reset the demo portal.</span> : null}
              </div>

              {data.auditLogs.length ? (
                <div style={{ marginTop: 24 }}>
                  <h3 className="section-title" style={{ fontSize: 14, marginBottom: 8 }}>
                    Recent audit log
                  </h3>
                  {data.auditLogs.slice(0, 6).map((entry) => (
                    <div key={entry.id} className="recent-activity">
                      <Badge tone="outline">{entry.action}</Badge>
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div className="truncate">{entry.summary}</div>
                        <div className="tiny muted">
                          {entry.actor?.name ?? "System"} · {formatDateTime(entry.createdAt)}
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              ) : null}
            </div>
          ) : null}
        </div>
      </div>

      <ConfirmDialog
        open={resetOpen}
        title="Reset demo data?"
        message="This deletes the current demo records and recreates the deterministic Brightwave Solar seed. The authenticated administrator is preserved. This cannot be undone."
        confirmLabel="Reset demo data"
        loading={resetting}
        onCancel={() => setResetOpen(false)}
        onConfirm={() => void resetDemo()}
      />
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
