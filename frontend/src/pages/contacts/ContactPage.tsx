import { useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { Building2, CheckSquare, Handshake, Sparkles, Tags } from "lucide-react";
import { RecordShell, type ComposerKind } from "../../components/record/RecordShell";
import { PropertyList } from "../../components/record/Properties";
import { Timeline } from "../../components/record/Timeline";
import { ActivityComposer } from "../../components/record/Composer";
import { Badge, Button, ConfirmDialog, ErrorState, LoadingState, Avatar } from "../../components/ui";
import { api } from "../../lib/api";
import { useApi, useTitle } from "../../lib/hooks";
import { useMeta } from "../../lib/meta";
import { useToast } from "../../lib/toast";
import { formatDate, formatDateTime, formatMoney, formatRelativeActivity, fullName } from "../../lib/format";
import type { Activity, Contact, Deal, Stage, Task, Ticket } from "../../types";

type ContactDetail = {
  record: Contact & {
    owner?: { id: string; name: string; email: string };
    primaryCompany?: { id: string; name: string; city?: string; industry?: string } | null;
    companies: { company: { id: string; name: string; city: string; industry: string }; isPrimary: boolean }[];
    deals: { deal: Deal & { stage: Stage } }[];
    tickets: { ticket: Pick<Ticket, "id" | "name" | "status" | "priority"> }[];
    tasks: Task[];
  };
  activities: Activity[];
  summary: string;
  highlights: { label: string; value: string }[];
};

export default function ContactPage() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const toast = useToast();
  const { meta } = useMeta();
  const { data, loading, error, reload } = useApi<ContactDetail>(id ? `/contacts/${id}` : null);
  const metaData = useApi<{ meta: { tags: string[]; customFields: Record<string, unknown>; leadScore: number } }>(
    id ? `/records/contact/${id}/meta` : null,
  );
  const [tab, setTab] = useState<"overview" | "activities">("overview");
  const [tagDraft, setTagDraft] = useState("");
  const [scoreBusy, setScoreBusy] = useState(false);
  const [composer, setComposer] = useState<ComposerKind | null>(null);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);

  const record = data?.record;
  useTitle(record ? fullName(record) : "Contact");

  if (loading && !data) return <LoadingState label="Loading contact" />;
  if (error || !record) {
    return (
      <div className="page">
        <ErrorState message={error ?? "That contact could not be found."} onRetry={reload} />
        <div style={{ textAlign: "center" }}>
          <Link to="/contacts" className="btn btn-outline">
            Back to contacts
          </Link>
        </div>
      </div>
    );
  }

  const saveProperty = async (key: string, value: string | boolean | number | null) => {
    const payload: Record<string, unknown> = {};
    if (key === "companyId") payload.companyId = value || null;
    else payload[key] = value;
    await api.patch(`/contacts/${record.id}`, payload);
    toast.success("Contact updated.");
    reload();
  };

  const openTasks = record.tasks ?? [];
  const deals = record.deals ?? [];
  const tickets = record.tickets ?? [];
  const tags = metaData.data?.meta.tags ?? [];
  const customValues = metaData.data?.meta.customFields ?? {};
  const leadScore = metaData.data?.meta.leadScore ?? record.leadScore ?? 0;

  const addTag = async () => {
    const tag = tagDraft.trim();
    if (!tag) return;
    try {
      await api.patch(`/records/contact/${record.id}/meta`, { tags: [...new Set([...tags, tag])] });
      setTagDraft("");
      metaData.reload();
      toast.success("Tag added.");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not add the tag.");
    }
  };

  const removeTag = async (tag: string) => {
    try {
      await api.patch(`/records/contact/${record.id}/meta`, { tags: tags.filter((item) => item !== tag) });
      metaData.reload();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not remove the tag.");
    }
  };

  const recalculateScore = async () => {
    setScoreBusy(true);
    try {
      await api.post(`/contacts/${record.id}/score`, {});
      metaData.reload();
      toast.success("Lead score recalculated.");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not score this contact.");
    } finally {
      setScoreBusy(false);
    }
  };

  const overview = (
    <div className="record-tab-content">
      <div className="overview-section">
        <h3>Data highlights</h3>
        <div className="detail-grid">
          <div>
            <div className="detail-item-label">Lifecycle stage</div>
            <div className="detail-item-value">{record.lifecycleStage}</div>
          </div>
          <div>
            <div className="detail-item-label">Lead status</div>
            <div className="detail-item-value">{record.leadStatus}</div>
          </div>
          <div>
            <div className="detail-item-label">Lead score</div>
            <div className="detail-item-value">{leadScore} / 100</div>
          </div>
          <div>
            <div className="detail-item-label">Open pipeline</div>
            <div className="detail-item-value">
              {formatMoney(deals.reduce((sum, item) => (item.deal.closedAt ? sum : sum + item.deal.amount), 0))}
            </div>
          </div>
          <div>
            <div className="detail-item-label">Open tickets</div>
            <div className="detail-item-value">{tickets.filter((item) => item.ticket.status !== "Closed").length}</div>
          </div>
          <div>
            <div className="detail-item-label">Created</div>
            <div className="detail-item-value">{formatDate(record.createdAt)}</div>
          </div>
          <div>
            <div className="detail-item-label">Last activity</div>
            <div className="detail-item-value">{formatRelativeActivity(record.lastActivityAt)}</div>
          </div>
        </div>
      </div>

      <div className="overview-section">
        <h3>Recent activities</h3>
        {(data?.activities ?? []).slice(0, 5).map((activity) => (
          <div key={activity.id} className="recent-activity">
            <Badge tone="neutral">{activity.type}</Badge>
            <div style={{ minWidth: 0, flex: 1 }}>
              <div className="truncate">{activity.subject ?? activity.title}</div>
              <div className="tiny muted">{formatDateTime(activity.occurredAt)}</div>
            </div>
          </div>
        ))}
        {!data?.activities.length ? <p className="small muted">No activities yet.</p> : null}
        <Button variant="ghost" size="sm" onClick={() => setTab("activities")} style={{ marginTop: 8 }}>
          View full timeline
        </Button>
      </div>

      <div className="overview-section">
        <h3>Associated records</h3>
        <div className="assoc-list">
          {record.primaryCompany ? (
            <Link to={`/companies/${record.primaryCompany.id}`} className="assoc-item">
              <span className="assoc-icon">
                <Building2 size={14} />
              </span>
              <div style={{ flex: 1 }}>
                <div className="strong">{record.primaryCompany.name}</div>
                <div className="tiny muted">Company</div>
              </div>
            </Link>
          ) : null}
          {deals.map((item) => (
            <Link key={item.deal.id} to={`/deals/${item.deal.id}`} className="assoc-item">
              <span className="assoc-icon">
                <Handshake size={14} />
              </span>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div className="truncate">{item.deal.name}</div>
                <div className="tiny muted">
                  {item.deal.stage?.name} · {formatMoney(item.deal.amount)}
                </div>
              </div>
            </Link>
          ))}
          {tickets.map((item) => (
            <Link key={item.ticket.id} to={`/tickets/${item.ticket.id}`} className="assoc-item">
              <span className="assoc-icon">
                <Tags size={14} />
              </span>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div className="truncate">{item.ticket.name}</div>
                <div className="tiny muted">{item.ticket.status}</div>
              </div>
            </Link>
          ))}
          {openTasks.map((task) => (
            <div key={task.id} className="assoc-item">
              <span className="assoc-icon">
                <CheckSquare size={14} />
              </span>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div className="truncate">{task.title}</div>
                <div className="tiny muted">Task · due {formatDate(task.dueDate)}</div>
              </div>
            </div>
          ))}
          {!record.primaryCompany && !deals.length && !tickets.length && !openTasks.length ? (
            <p className="small muted">No associated records yet.</p>
          ) : null}
        </div>
      </div>
    </div>
  );

  const activitiesTab = (
    <Timeline
      activities={data?.activities ?? []}
      onChanged={reload}
      upcoming={openTasks.map((task) => ({
        id: task.id,
        title: task.title,
        date: task.dueDate,
        type: "task",
        href: "/tasks",
      }))}
    />
  );

  return (
    <>
      <RecordShell
        backTo="/contacts"
        backLabel="Contacts"
        share={{ type: "contact", id: record.id, name: fullName(record) }}
        avatarName={fullName(record)}
        name={fullName(record)}
        subtitle={record.title ?? (record.isHomeowner ? "Homeowner" : `${record.city}, ${record.state}`)}
        email={record.email}
        phone={record.phone}
        badges={
          <>
            <Badge tone="info">{record.lifecycleStage}</Badge>
            <Badge tone={record.leadStatus === "Open deal" ? "success" : "warning"}>{record.leadStatus}</Badge>
            {record.isHomeowner ? <Badge tone="outline">Homeowner</Badge> : null}
          </>
        }
        onCompose={(kind) => setComposer(kind)}
        moreMenu={(close) => (
          <button
            type="button"
            className="menu-item danger"
            onClick={() => {
              close();
              setDeleteOpen(true);
            }}
          >
            Delete contact
          </button>
        )}
        about={
          <PropertyList
            fields={[
              { key: "email", label: "Email", value: record.email, type: "email", editable: true, onSave: saveProperty },
              { key: "phone", label: "Phone number", value: record.phone, type: "phone", editable: true, onSave: saveProperty },
              { key: "title", label: "Job title", value: record.title, editable: true, onSave: saveProperty },
              {
                key: "companyId",
                label: "Primary company",
                value: record.companyId,
                display: record.primaryCompany?.name ?? "--",
                type: "select",
                options: meta.companies.map((company) => ({ value: company.id, label: company.name })),
                editable: true,
                onSave: saveProperty,
              },
              {
                key: "ownerId",
                label: "Contact owner",
                value: record.ownerId,
                display: record.owner?.name ?? "--",
                type: "select",
                options: meta.users.map((user) => ({ value: user.id, label: user.name })),
                editable: true,
                onSave: saveProperty,
              },
              {
                key: "lifecycleStage",
                label: "Lifecycle stage",
                value: record.lifecycleStage,
                type: "select",
                options: meta.lifecycleStages.map((stage) => ({ value: stage, label: stage })),
                editable: true,
                onSave: saveProperty,
              },
              {
                key: "leadStatus",
                label: "Lead status",
                value: record.leadStatus,
                type: "select",
                options: meta.leadStatuses.map((status) => ({ value: status, label: status })),
                editable: true,
                onSave: saveProperty,
              },
              { key: "isHomeowner", label: "Homeowner", value: record.isHomeowner, type: "boolean", editable: true, onSave: saveProperty },
              { key: "city", label: "City", value: record.city, editable: true, onSave: saveProperty },
              { key: "state", label: "State", value: record.state, editable: true, onSave: saveProperty },
              { key: "address", label: "Street address", value: record.address, editable: true, onSave: saveProperty },
              { key: "createdAt", label: "Create date", value: formatDate(record.createdAt) },
            ]}
          />
        }
        middle={
          <>
            <div className="tabs" style={{ padding: "0 16px" }}>
              <button type="button" className={`tab ${tab === "overview" ? "active" : ""}`} onClick={() => setTab("overview")}>
                Overview
              </button>
              <button type="button" className={`tab ${tab === "activities" ? "active" : ""}`} onClick={() => setTab("activities")}>
                Activities <span className="count">{data?.activities.length ?? 0}</span>
              </button>
            </div>
            <div className="record-tab-content" style={{ padding: 0 }}>
              {tab === "overview" ? overview : activitiesTab}
            </div>
          </>
        }
        right={
          <>
            <div className="summary-card">
              <div className="summary-title">
                <Sparkles size={15} strokeWidth={1.75} /> Lead score
              </div>
              <div className="row-between" style={{ marginTop: 8 }}>
                <div className="strong" style={{ fontSize: 24 }}>{leadScore}<span className="small muted"> / 100</span></div>
                <Button size="sm" variant="outline" loading={scoreBusy} onClick={() => void recalculateScore()}>
                  Recalculate
                </Button>
              </div>
              <div className="inline" style={{ gap: 6, flexWrap: "wrap", marginTop: 10 }}>
                {tags.map((tag) => (
                  <button key={tag} type="button" className="badge badge-outline" onClick={() => void removeTag(tag)} title="Remove tag">
                    <Tags size={12} /> {tag} ×
                  </button>
                ))}
                {!tags.length ? <span className="small muted">No tags yet.</span> : null}
              </div>
              <div className="inline" style={{ gap: 6, marginTop: 10 }}>
                <input
                  className="input"
                  value={tagDraft}
                  placeholder="Add a tag"
                  aria-label="Add a tag"
                  onChange={(event) => setTagDraft(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") {
                      event.preventDefault();
                      void addTag();
                    }
                  }}
                />
                <Button size="sm" variant="primary" onClick={() => void addTag()}>
                  Add
                </Button>
              </div>
              {Object.keys(customValues).length ? (
                <div className="stack gap-8" style={{ marginTop: 12 }}>
                  {Object.entries(customValues).map(([key, value]) => (
                    <div key={key} className="row-between">
                      <span className="small muted">{key.replace(/_/g, " ")}</span>
                      <span className="small">{String(value)}</span>
                    </div>
                  ))}
                </div>
              ) : null}
            </div>
            <div className="summary-card">
              <div className="summary-title">
                <Sparkles size={15} strokeWidth={1.75} /> Record summary
              </div>
              <div className="summary-text">{data?.summary}</div>
            </div>
            <div className="highlight-grid">
              {(data?.highlights ?? []).map((highlight) => (
                <div key={highlight.label}>
                  <div className="highlight-label">{highlight.label}</div>
                  <div className="highlight-value">
                    {highlight.label === "Created" || highlight.label === "Last activity"
                      ? highlight.value
                        ? formatDate(highlight.value)
                        : "--"
                      : highlight.value}
                  </div>
                </div>
              ))}
            </div>
            <div className="about-section">
              <div className="about-heading">Deals</div>
              {deals.length ? (
                <div className="assoc-list">
                  {deals.map((item) => (
                    <Link key={item.deal.id} to={`/deals/${item.deal.id}`} className="assoc-item">
                      <span className="assoc-icon">
                        <Handshake size={14} />
                      </span>
                      <span style={{ flex: 1, minWidth: 0 }}>
                        <span className="truncate" style={{ display: "block" }}>
                          {item.deal.name}
                        </span>
                        <span className="tiny muted">
                          {item.deal.stage?.name} · {formatMoney(item.deal.amount)}
                        </span>
                      </span>
                    </Link>
                  ))}
                </div>
              ) : (
                <p className="small muted">No deals associated.</p>
              )}
            </div>
            <div className="about-section">
              <div className="about-heading">Tickets</div>
              {tickets.length ? (
                <div className="assoc-list">
                  {tickets.map((item) => (
                    <Link key={item.ticket.id} to={`/tickets/${item.ticket.id}`} className="assoc-item">
                      <span className="assoc-icon">
                        <Tags size={14} />
                      </span>
                      <span style={{ flex: 1, minWidth: 0 }}>
                        <span className="truncate" style={{ display: "block" }}>
                          {item.ticket.name}
                        </span>
                        <span className="tiny muted">
                          {item.ticket.status} · {item.ticket.priority}
                        </span>
                      </span>
                    </Link>
                  ))}
                </div>
              ) : (
                <p className="small muted">No tickets associated.</p>
              )}
            </div>
            <div className="about-section">
              <div className="about-heading">Contacts</div>
              <div className="inline" style={{ gap: 8 }}>
                <Avatar name={fullName(record)} size={30} />
                <div>
                  <div className="strong">{fullName(record)}</div>
                  <div className="tiny muted">{record.email}</div>
                </div>
              </div>
            </div>
          </>
        }
      />

      {composer ? (
        <ActivityComposer
          kind={composer}
          recordType="contact"
          recordId={record.id}
          recordName={fullName(record)}
          contact={record}
          tokenValues={{ company: record.primaryCompany?.name }}
          onClose={() => setComposer(null)}
          onSaved={reload}
        />
      ) : null}

      <ConfirmDialog
        open={deleteOpen}
        title="Delete contact?"
        message={`${fullName(record)} will be removed from contacts, lists and reports.`}
        confirmLabel="Delete contact"
        loading={deleting}
        onCancel={() => setDeleteOpen(false)}
        onConfirm={async () => {
          setDeleting(true);
          try {
            await api.del(`/contacts/${record.id}`);
            toast.success("Contact deleted.");
            navigate("/contacts");
          } catch (err) {
            toast.error(err instanceof Error ? err.message : "Could not delete the contact.");
          } finally {
            setDeleting(false);
          }
        }}
      />
    </>
  );
}
