import { useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { Building2, Clock, Sparkles, Tags, UserRound } from "lucide-react";
import { RecordShell, type ComposerKind } from "../../components/record/RecordShell";
import { PropertyList } from "../../components/record/Properties";
import { Timeline } from "../../components/record/Timeline";
import { ActivityComposer } from "../../components/record/Composer";
import { Avatar, Badge, Button, ConfirmDialog, ErrorState, LoadingState, priorityTone, statusTone } from "../../components/ui";
import { api } from "../../lib/api";
import { useApi, useTitle } from "../../lib/hooks";
import { useMeta } from "../../lib/meta";
import { useToast } from "../../lib/toast";
import { formatDate, formatDateTime } from "../../lib/format";
import type { Activity, Contact, OwnerRef, Ticket } from "../../types";

const STATUSES = ["New", "Waiting on contact", "Waiting on us", "Closed"];
const PRIORITIES = ["High", "Medium", "Low"];
const SOURCES = ["Email", "Chat", "Phone", "Form"];
const CATEGORIES = ["Product issue", "Billing issue", "Feature request", "General inquiry"];

type TicketDetail = {
  record: Ticket & {
    owner?: OwnerRef | null;
    primaryContact?: { id: string; firstName: string; lastName: string; email: string; companyId?: string | null } | null;
    company?: { id: string; name: string } | null;
    contacts: { contact: { id: string; firstName: string; lastName: string; email: string; phone: string | null } }[];
    companies: { company: { id: string; name: string; city: string; industry: string } }[];
  };
  activities: Activity[];
  summary: string;
  highlights: { label: string; value: string }[];
};

export default function TicketPage() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const toast = useToast();
  const { meta } = useMeta();
  const { data, loading, error, reload } = useApi<TicketDetail>(id ? `/tickets/${id}` : null);
  const [tab, setTab] = useState<"overview" | "activities">("overview");
  const [composer, setComposer] = useState<ComposerKind | null>(null);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);

  const record = data?.record;
  useTitle(record ? record.name : "Ticket");

  if (loading && !data) return <LoadingState label="Loading ticket" />;
  if (error || !record) {
    return (
      <div className="page">
        <ErrorState message={error ?? "That ticket could not be found."} onRetry={reload} />
        <div style={{ textAlign: "center" }}>
          <Link to="/tickets" className="btn btn-outline">
            Back to tickets
          </Link>
        </div>
      </div>
    );
  }

  const saveProperty = async (key: string, value: string | boolean | number | null) => {
    await api.patch(`/tickets/${record.id}`, { [key]: value });
    toast.success(key === "status" ? `Ticket status changed to ${value}.` : "Ticket updated.");
    reload();
  };

  const contact = record.primaryContact;
  const company = record.company;
  const daysInStatus = record.daysInStatus ?? 0;
  const composerContact = contact
    ? ({
        ...contact,
        phone: null,
        title: null,
        city: "",
        state: "CA",
        address: null,
        isHomeowner: false,
        lifecycleStage: "",
        leadStatus: "",
        ownerId: record.ownerId,
        companyId: record.companyId,
        lastActivityAt: null,
        createdAt: record.createdAt,
      } as Contact)
    : null;

  const overview = (
    <div className="record-tab-content">
      <div className="overview-section">
        <h3>Data highlights</h3>
        <div className="detail-grid">
          <div>
            <div className="detail-item-label">Status</div>
            <div className="detail-item-value">{record.status}</div>
          </div>
          <div>
            <div className="detail-item-label">Priority</div>
            <div className="detail-item-value">{record.priority}</div>
          </div>
          <div>
            <div className="detail-item-label">Time in current status</div>
            <div className="detail-item-value">{daysInStatus} days</div>
          </div>
          <div>
            <div className="detail-item-label">Source</div>
            <div className="detail-item-value">{record.source}</div>
          </div>
          <div>
            <div className="detail-item-label">Created</div>
            <div className="detail-item-value">{formatDate(record.createdAt)}</div>
          </div>
          <div>
            <div className="detail-item-label">Closed</div>
            <div className="detail-item-value">{record.closedAt ? formatDate(record.closedAt) : "--"}</div>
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
          {contact ? (
            <Link to={`/contacts/${contact.id}`} className="assoc-item">
              <span className="assoc-icon">
                <UserRound size={14} />
              </span>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div className="truncate">
                  {contact.firstName} {contact.lastName}
                </div>
                <div className="tiny muted">{contact.email}</div>
              </div>
            </Link>
          ) : null}
          {company ? (
            <Link to={`/companies/${company.id}`} className="assoc-item">
              <span className="assoc-icon">
                <Building2 size={14} />
              </span>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div className="truncate">{company.name}</div>
                <div className="tiny muted">Company</div>
              </div>
            </Link>
          ) : null}
          {!contact && !company ? <p className="small muted">No associated records.</p> : null}
        </div>
      </div>
    </div>
  );

  return (
    <>
      <RecordShell
        backTo="/tickets"
        backLabel="Tickets"
        share={{ type: "ticket", id: record.id, name: record.name }}
        avatarName={record.name}
        name={record.name}
        subtitle={`${record.category} · ${record.source}`}
        badges={
          <>
            <Badge tone={statusTone(record.status)}>{record.status}</Badge>
            <Badge tone={priorityTone(record.priority)}>{record.priority} priority</Badge>
            <Badge tone="outline">
              <Clock size={11} /> {daysInStatus}d in status
            </Badge>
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
            Delete ticket
          </button>
        )}
        about={
          <PropertyList
            fields={[
              { key: "name", label: "Ticket name", value: record.name, editable: true, onSave: saveProperty },
              {
                key: "status",
                label: "Status",
                value: record.status,
                type: "select",
                options: STATUSES.map((status) => ({ value: status, label: status })),
                editable: true,
                onSave: saveProperty,
              },
              {
                key: "priority",
                label: "Priority",
                value: record.priority,
                type: "select",
                options: PRIORITIES.map((priority) => ({ value: priority, label: priority })),
                editable: true,
                onSave: saveProperty,
              },
              {
                key: "ownerId",
                label: "Ticket owner",
                value: record.ownerId,
                display: record.owner?.name ?? "--",
                type: "select",
                options: meta.users.map((user) => ({ value: user.id, label: user.name })),
                editable: true,
                onSave: saveProperty,
              },
              {
                key: "source",
                label: "Source",
                value: record.source,
                type: "select",
                options: SOURCES.map((source) => ({ value: source, label: source })),
                editable: true,
                onSave: saveProperty,
              },
              {
                key: "category",
                label: "Category",
                value: record.category,
                type: "select",
                options: CATEGORIES.map((category) => ({ value: category, label: category })),
                editable: true,
                onSave: saveProperty,
              },
              {
                key: "primaryContactId",
                label: "Primary contact",
                value: contact?.id ?? null,
                display: contact ? <Link to={`/contacts/${contact.id}`}>{`${contact.firstName} ${contact.lastName}`}</Link> : "--",
              },
              {
                key: "companyId",
                label: "Company",
                value: company?.id ?? null,
                display: company ? <Link to={`/companies/${company.id}`}>{company.name}</Link> : "--",
              },
              { key: "description", label: "Description", value: record.description, editable: true, onSave: saveProperty },
              { key: "createdAt", label: "Create date", value: formatDate(record.createdAt) },
            ]}
          >
            <div className="detail-item-label" style={{ marginTop: 10 }}>
              Time in current status
            </div>
            <div className="small">{daysInStatus} days</div>
          </PropertyList>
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
              {tab === "overview" ? (
                overview
              ) : (
                <Timeline activities={data?.activities ?? []} onChanged={reload} emptyMessage="Log a note, reply or call for this support ticket." />
              )}
            </div>
          </>
        }
        right={
          <>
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
                    {highlight.label === "Created" && highlight.value ? formatDate(highlight.value) : highlight.value || "--"}
                  </div>
                </div>
              ))}
            </div>
            <div className="about-section">
              <div className="about-heading">Contact</div>
              {contact ? (
                <Link to={`/contacts/${contact.id}`} className="assoc-item">
                  <Avatar name={`${contact.firstName} ${contact.lastName}`} size={34} />
                  <span style={{ flex: 1, minWidth: 0 }}>
                    <span className="strong" style={{ display: "block" }}>
                      {contact.firstName} {contact.lastName}
                    </span>
                    <span className="tiny muted">{contact.email}</span>
                  </span>
                </Link>
              ) : (
                <p className="small muted">No contact associated.</p>
              )}
            </div>
            <div className="about-section">
              <div className="about-heading">Company</div>
              {company ? (
                <Link to={`/companies/${company.id}`} className="assoc-item">
                  <span className="assoc-icon">
                    <Building2 size={14} />
                  </span>
                  <span className="strong">{company.name}</span>
                </Link>
              ) : (
                <p className="small muted">No company associated.</p>
              )}
            </div>
            <div className="about-section">
              <div className="about-heading">Ticket</div>
              <div className="stack gap-8">
                <div>
                  <div className="highlight-label">Status</div>
                  <Badge tone={statusTone(record.status)}>{record.status}</Badge>
                </div>
                <div>
                  <div className="highlight-label">Priority</div>
                  <Badge tone={priorityTone(record.priority)}>{record.priority}</Badge>
                </div>
                <div>
                  <div className="highlight-label">Category</div>
                  <div className="small">{record.category}</div>
                </div>
                <div>
                  <div className="highlight-label">Owner</div>
                  <div className="small">{record.owner?.name ?? "--"}</div>
                </div>
              </div>
            </div>
            <div className="about-section">
              <div className="about-heading">Associated contacts</div>
              {record.contacts?.length ? (
                <div className="assoc-list">
                  {record.contacts.map((item) => (
                    <Link key={item.contact.id} to={`/contacts/${item.contact.id}`} className="assoc-item">
                      <Avatar name={`${item.contact.firstName} ${item.contact.lastName}`} size={26} />
                      <span style={{ flex: 1, minWidth: 0 }}>
                        <span className="truncate" style={{ display: "block" }}>
                          {item.contact.firstName} {item.contact.lastName}
                        </span>
                        <span className="tiny muted">{item.contact.email}</span>
                      </span>
                    </Link>
                  ))}
                </div>
              ) : (
                <p className="small muted">No contacts associated.</p>
              )}
            </div>
          </>
        }
      />

      {composer ? (
        <ActivityComposer
          kind={composer}
          recordType="ticket"
          recordId={record.id}
          recordName={record.name}
          contact={composerContact}
          tokenValues={{ company: company?.name }}
          onClose={() => setComposer(null)}
          onSaved={reload}
        />
      ) : null}

      <ConfirmDialog
        open={deleteOpen}
        title="Delete ticket?"
        message={`${record.name} will be removed from tickets, lists and reports.`}
        confirmLabel="Delete ticket"
        loading={deleting}
        onCancel={() => setDeleteOpen(false)}
        onConfirm={async () => {
          setDeleting(true);
          try {
            await api.del(`/tickets/${record.id}`);
            toast.success("Ticket deleted.");
            navigate("/tickets");
          } catch (err) {
            toast.error(err instanceof Error ? err.message : "Could not delete the ticket.");
          } finally {
            setDeleting(false);
          }
        }}
      />
    </>
  );
}
