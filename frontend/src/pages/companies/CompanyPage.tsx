import { useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { Building2, Handshake, Sparkles, Tags, UserRound } from "lucide-react";
import { RecordShell, type ComposerKind } from "../../components/record/RecordShell";
import { PropertyList } from "../../components/record/Properties";
import { Timeline } from "../../components/record/Timeline";
import { ActivityComposer } from "../../components/record/Composer";
import { Avatar, Badge, Button, ConfirmDialog, ErrorState, LoadingState } from "../../components/ui";
import { api } from "../../lib/api";
import { useApi, useTitle } from "../../lib/hooks";
import { useMeta } from "../../lib/meta";
import { useToast } from "../../lib/toast";
import { formatDate, formatDateTime, formatMoney, formatRelativeActivity } from "../../lib/format";
import type { Activity, Company, Deal, OwnerRef, Stage, Ticket } from "../../types";

type CompanyDetail = {
  record: Company & {
    owner?: OwnerRef & { email?: string };
    _count: { contacts: number; deals: number; tickets: number };
    contacts: {
      contact: {
        id: string;
        firstName: string;
        lastName: string;
        email: string;
        phone: string | null;
        title: string | null;
        lifecycleStage: string;
        leadStatus: string;
      };
    }[];
    deals: { deal: Deal & { stage?: Stage; owner?: OwnerRef } }[];
    tickets: { ticket: Pick<Ticket, "id" | "name" | "status" | "priority"> }[];
  };
  activities: Activity[];
  summary: string;
  highlights: { label: string; value: string }[];
};

export default function CompanyPage() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const toast = useToast();
  const { meta } = useMeta();
  const { data, loading, error, reload } = useApi<CompanyDetail>(id ? `/companies/${id}` : null);
  const [tab, setTab] = useState<"overview" | "activities">("overview");
  const [composer, setComposer] = useState<ComposerKind | null>(null);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);

  const record = data?.record;
  useTitle(record ? record.name : "Company");

  if (loading && !data) return <LoadingState label="Loading company" />;
  if (error || !record) {
    return (
      <div className="page">
        <ErrorState message={error ?? "That company could not be found."} onRetry={reload} />
        <div style={{ textAlign: "center" }}>
          <Link to="/companies" className="btn btn-outline">
            Back to companies
          </Link>
        </div>
      </div>
    );
  }

  const saveProperty = async (key: string, value: string | boolean | number | null) => {
    const payload: Record<string, unknown> = {};
    payload[key] = value;
    await api.patch(`/companies/${record.id}`, payload);
    toast.success("Company updated.");
    reload();
  };

  const contacts = record.contacts ?? [];
  const deals = record.deals ?? [];
  const tickets = record.tickets ?? [];
  const openDeals = deals.filter((item) => !item.deal.closedAt);

  const overview = (
    <div className="record-tab-content">
      <div className="overview-section">
        <h3>Data highlights</h3>
        <div className="detail-grid">
          <div>
            <div className="detail-item-label">Industry</div>
            <div className="detail-item-value">{record.industry}</div>
          </div>
          <div>
            <div className="detail-item-label">Location</div>
            <div className="detail-item-value">
              {record.city}, {record.state}
            </div>
          </div>
          <div>
            <div className="detail-item-label">Open pipeline</div>
            <div className="detail-item-value">{formatMoney(openDeals.reduce((sum, item) => sum + item.deal.amount, 0))}</div>
          </div>
          <div>
            <div className="detail-item-label">Open tickets</div>
            <div className="detail-item-value">{tickets.filter((item) => item.ticket.status !== "Closed").length}</div>
          </div>
          <div>
            <div className="detail-item-label">Employees</div>
            <div className="detail-item-value">{record.employeeCount ?? "--"}</div>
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
          {contacts.slice(0, 6).map((item) => (
            <Link key={item.contact.id} to={`/contacts/${item.contact.id}`} className="assoc-item">
              <span className="assoc-icon">
                <UserRound size={14} />
              </span>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div className="truncate">
                  {item.contact.firstName} {item.contact.lastName}
                </div>
                <div className="tiny muted">{item.contact.title ?? item.contact.email}</div>
              </div>
            </Link>
          ))}
          {deals.map((item) => (
            <Link key={item.deal.id} to={`/deals/${item.deal.id}`} className="assoc-item">
              <span className="assoc-icon">
                <Handshake size={14} />
              </span>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div className="truncate">{item.deal.name}</div>
                <div className="tiny muted">
                  {item.deal.stage?.name ?? "--"} · {formatMoney(item.deal.amount)}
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
          {!contacts.length && !deals.length && !tickets.length ? <p className="small muted">No associated records yet.</p> : null}
        </div>
      </div>
    </div>
  );

  return (
    <>
      <RecordShell
        backTo="/companies"
        backLabel="Companies"
        share={{ type: "company", id: record.id, name: record.name }}
        avatarName={record.name}
        name={record.name}
        subtitle={`${record.city}, ${record.state} · ${record.industry}`}
        phone={record.phone}
        badges={
          <>
            <Badge tone="outline">{record.industry}</Badge>
            <Badge tone="neutral">{record._count?.contacts ?? contacts.length} contacts</Badge>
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
            Delete company
          </button>
        )}
        about={
          <PropertyList
            fields={[
              { key: "name", label: "Company name", value: record.name, editable: true, onSave: saveProperty },
              { key: "domain", label: "Website", value: record.domain, type: "url", editable: true, onSave: saveProperty },
              { key: "phone", label: "Phone number", value: record.phone, type: "phone", editable: true, onSave: saveProperty },
              { key: "industry", label: "Industry", value: record.industry, editable: true, onSave: saveProperty },
              { key: "city", label: "City", value: record.city, editable: true, onSave: saveProperty },
              { key: "state", label: "State", value: record.state, editable: true, onSave: saveProperty },
              { key: "employeeCount", label: "Employees", value: record.employeeCount, type: "number", editable: true, onSave: saveProperty },
              {
                key: "ownerId",
                label: "Company owner",
                value: record.ownerId,
                display: record.owner?.name ?? "--",
                type: "select",
                options: meta.users.map((user) => ({ value: user.id, label: user.name })),
                editable: true,
                onSave: saveProperty,
              },
              { key: "description", label: "Description", value: record.description, editable: true, onSave: saveProperty },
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
              {tab === "overview" ? (
                overview
              ) : (
                <Timeline activities={data?.activities ?? []} onChanged={reload} emptyMessage="Log a note, email, call or meeting for this company." />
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
              <div className="about-heading">Contacts</div>
              {contacts.length ? (
                <div className="assoc-list">
                  {contacts.map((item) => (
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
                          {item.deal.stage?.name ?? "--"} · {formatMoney(item.deal.amount)}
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
              <div className="about-heading">Company details</div>
              <div className="inline" style={{ gap: 8 }}>
                <span className="assoc-icon">
                  <Building2 size={14} />
                </span>
                <div>
                  <div className="strong">{record.name}</div>
                  <div className="tiny muted">{record.domain}</div>
                </div>
              </div>
            </div>
          </>
        }
      />

      {composer ? (
        <ActivityComposer
          kind={composer}
          recordType="company"
          recordId={record.id}
          recordName={record.name}
          tokenValues={{ company: record.name }}
          onClose={() => setComposer(null)}
          onSaved={reload}
        />
      ) : null}

      <ConfirmDialog
        open={deleteOpen}
        title="Delete company?"
        message={`${record.name} will be removed from companies, lists and reports. Associated contacts are unlinked but kept.`}
        confirmLabel="Delete company"
        loading={deleting}
        onCancel={() => setDeleteOpen(false)}
        onConfirm={async () => {
          setDeleting(true);
          try {
            await api.del(`/companies/${record.id}`);
            toast.success("Company deleted.");
            navigate("/companies");
          } catch (err) {
            toast.error(err instanceof Error ? err.message : "Could not delete the company.");
          } finally {
            setDeleting(false);
          }
        }}
      />
    </>
  );
}
