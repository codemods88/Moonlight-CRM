import { useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { Building2, Handshake, Sparkles, UserRound } from "lucide-react";
import { RecordShell, type ComposerKind } from "../../components/record/RecordShell";
import { PropertyList } from "../../components/record/Properties";
import { Timeline } from "../../components/record/Timeline";
import { ActivityComposer } from "../../components/record/Composer";
import { Avatar, Badge, Button, ConfirmDialog, ErrorState, Field, LoadingState, Modal, Select, statusTone } from "../../components/ui";
import { api } from "../../lib/api";
import { useApi, useTitle } from "../../lib/hooks";
import { useMeta } from "../../lib/meta";
import { useToast } from "../../lib/toast";
import {
  formatDate,
  formatDateTime,
  formatMoney,
  formatRelativeActivity,
  localDateInput,
  toIsoFromDateInput,
} from "../../lib/format";
import type { Activity, Contact, Deal, OwnerRef, Stage } from "../../types";

type DealRecord = Deal & {
  stage: Stage;
  pipeline: { id: string; name: string; stages: Stage[] };
  owner?: OwnerRef;
  primaryContact?: { id: string; firstName: string; lastName: string; email: string; city?: string };
  company?: { id: string; name: string; city?: string; industry?: string } | null;
  contacts: { contact: { id: string; firstName: string; lastName: string; email: string; phone: string | null; title: string | null } }[];
  companies: { company: { id: string; name: string; city: string; industry: string } }[];
  updatedAt?: string;
};

type DealDetail = {
  record: DealRecord;
  activities: Activity[];
  summary: string;
  highlights: { label: string; value: string }[];
};

export default function DealPage() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const toast = useToast();
  const { meta } = useMeta();
  const { data, loading, error, reload } = useApi<DealDetail>(id ? `/deals/${id}` : null);
  const [tab, setTab] = useState<"overview" | "activities">("overview");
  const [composer, setComposer] = useState<ComposerKind | null>(null);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [stageOpen, setStageOpen] = useState(false);
  const [targetStageId, setTargetStageId] = useState("");
  const [lostReason, setLostReason] = useState("");
  const [savingStage, setSavingStage] = useState(false);

  const record = data?.record;
  useTitle(record?.name ?? "Deals");

  if (loading && !data) return <LoadingState label="Loading deal" />;
  if (error || !record) {
    return (
      <div className="page">
        <ErrorState message={error ?? "That deal could not be found."} onRetry={reload} />
        <div style={{ textAlign: "center" }}>
          <Link to="/deals" className="btn btn-outline">
            Back to deals
          </Link>
        </div>
      </div>
    );
  }

  const weighted = Math.round((record.amount * record.stage.probability) / 100);
  const stageList = record.pipeline?.stages ?? meta.pipelines.find((pipeline) => pipeline.objectType === "deal")?.stages ?? [];
  const targetStage = stageList.find((stage) => stage.id === targetStageId);
  const requiresReason = Boolean(targetStage?.isClosedLost);

  const saveProperty = async (key: string, value: string | boolean | number | null) => {
    const payload: Record<string, unknown> = {};
    if (key === "amount") payload.amount = value === null || value === "" ? 0 : Number(value);
    else if (key === "closeDate") payload.closeDate = toIsoFromDateInput(String(value ?? ""));
    else if (key === "companyId") payload.companyId = value || null;
    else payload[key] = value;
    await api.patch(`/deals/${record.id}`, payload);
    toast.success("Deal updated.");
    reload();
  };

  const changeStage = async () => {
    if (!targetStageId) return;
    if (requiresReason && !lostReason) return;
    setSavingStage(true);
    try {
      await api.patch(`/deals/${record.id}/stage`, {
        stageId: targetStageId,
        lostReason: requiresReason ? lostReason : null,
      });
      toast.success(`Deal moved to ${targetStage?.name ?? "the new stage"}.`);
      setStageOpen(false);
      setTargetStageId("");
      setLostReason("");
      reload();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not change the deal stage.");
    } finally {
      setSavingStage(false);
    }
  };

  const composerContact: Contact | null = record.primaryContact
    ? ({
        id: record.primaryContact.id,
        firstName: record.primaryContact.firstName,
        lastName: record.primaryContact.lastName,
        email: record.primaryContact.email,
        phone: null,
        title: null,
        city: record.primaryContact.city ?? "",
        state: "CA",
        address: null,
        isHomeowner: false,
        lifecycleStage: "",
        leadStatus: "",
        ownerId: record.ownerId,
        companyId: record.companyId,
        lastActivityAt: null,
        createdAt: record.createdAt,
      } satisfies Contact)
    : null;

  const overview = (
    <div className="record-tab-content">
      <div className="overview-section">
        <h3>Data highlights</h3>
        <div className="detail-grid">
          <div>
            <div className="detail-item-label">Amount</div>
            <div className="detail-item-value">{formatMoney(record.amount)}</div>
          </div>
          <div>
            <div className="detail-item-label">Weighted value</div>
            <div className="detail-item-value">
              {formatMoney(weighted)} ({record.stage.probability}%)
            </div>
          </div>
          <div>
            <div className="detail-item-label">Stage</div>
            <div className="detail-item-value">{record.stage.name}</div>
          </div>
          <div>
            <div className="detail-item-label">Close date</div>
            <div className="detail-item-value">{formatDate(record.closeDate)}</div>
          </div>
          <div>
            <div className="detail-item-label">Deal owner</div>
            <div className="detail-item-value">{record.owner?.name ?? "--"}</div>
          </div>
          <div>
            <div className="detail-item-label">Last activity</div>
            <div className="detail-item-value">{formatRelativeActivity(record.updatedAt ?? record.createdAt)}</div>
          </div>
        </div>
      </div>

      <div className="overview-section">
        <h3>Deal journey</h3>
        <div className="stack gap-8">
          {stageList.map((stage) => {
            const current = stage.id === record.stageId;
            const passed = stage.order < record.stage.order;
            return (
              <div key={stage.id} className="row-between" style={{ padding: "6px 0", borderBottom: "1px solid #edf1f5" }}>
                <span className="inline" style={{ gap: 8 }}>
                  <span
                    style={{
                      width: 8,
                      height: 8,
                      borderRadius: "50%",
                      background: current ? "var(--orange)" : passed ? "var(--success)" : "var(--border)",
                    }}
                  />
                  <span className={current ? "strong" : ""}>{stage.name}</span>
                </span>
                <span className="tiny muted">{stage.probability}%</span>
              </div>
            );
          })}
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
        {!data?.activities.length ? <p className="small muted">No activity yet.</p> : null}
        <Button variant="ghost" size="sm" style={{ marginTop: 8 }} onClick={() => setTab("activities")}>
          View full timeline
        </Button>
      </div>

      <div className="overview-section">
        <h3>Associated records</h3>
        <div className="assoc-list">
          {record.primaryContact ? (
            <Link to={`/contacts/${record.primaryContact.id}`} className="assoc-item">
              <span className="assoc-icon">
                <UserRound size={14} />
              </span>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div className="strong">
                  {record.primaryContact.firstName} {record.primaryContact.lastName}
                </div>
                <div className="tiny muted">Primary contact</div>
              </div>
            </Link>
          ) : null}
          {record.company ? (
            <Link to={`/companies/${record.company.id}`} className="assoc-item">
              <span className="assoc-icon">
                <Building2 size={14} />
              </span>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div className="strong">{record.company.name}</div>
                <div className="tiny muted">Company</div>
              </div>
            </Link>
          ) : null}
          {record.contacts
            .filter((item) => item.contact.id !== record.primaryContactId)
            .map((item) => (
              <Link key={item.contact.id} to={`/contacts/${item.contact.id}`} className="assoc-item">
                <span className="assoc-icon">
                  <UserRound size={14} />
                </span>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div className="truncate">
                    {item.contact.firstName} {item.contact.lastName}
                  </div>
                  <div className="tiny muted">{item.contact.email}</div>
                </div>
              </Link>
            ))}
        </div>
      </div>
    </div>
  );

  return (
    <>
      <RecordShell
        backTo="/deals"
        backLabel="Deals"
        share={{ type: "deal", id: record.id, name: record.name }}
        avatarName={record.name}
        name={record.name}
        subtitle={
          <span className="inline" style={{ gap: 6 }}>
            <Handshake size={13} strokeWidth={1.75} /> {record.stage.name}
            {record.company ? ` · ${record.company.name}` : ""}
          </span>
        }
        badges={
          <>
            <Badge tone={statusTone(record.stage.name)}>{record.stage.name}</Badge>
            <Badge tone="info">{record.priority} priority</Badge>
            {record.closedAt ? <Badge tone="outline">Closed {formatDate(record.closedAt)}</Badge> : null}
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
            Delete deal
          </button>
        )}
        about={
          <PropertyList
            title="About this deal"
            fields={[
              { key: "name", label: "Deal name", value: record.name, editable: true, onSave: saveProperty },
              {
                key: "amount",
                label: "Amount",
                value: record.amount,
                display: formatMoney(record.amount),
                type: "number",
                editable: true,
                onSave: saveProperty,
              },
              {
                key: "closeDate",
                label: "Close date",
                value: localDateInput(record.closeDate),
                display: formatDate(record.closeDate),
                type: "date",
                editable: true,
                onSave: saveProperty,
              },
              {
                key: "stage",
                label: "Deal stage",
                value: record.stage.name,
                display: <Badge tone={statusTone(record.stage.name)}>{record.stage.name}</Badge>,
              },
              {
                key: "ownerId",
                label: "Deal owner",
                value: record.ownerId,
                display: record.owner?.name ?? "--",
                type: "select",
                options: meta.users.map((user) => ({ value: user.id, label: user.name })),
                editable: true,
                onSave: saveProperty,
              },
              {
                key: "priority",
                label: "Priority",
                value: record.priority,
                type: "select",
                options: meta.priorities.map((priority) => ({ value: priority, label: priority })),
                editable: true,
                onSave: saveProperty,
              },
              {
                key: "companyId",
                label: "Associated company",
                value: record.companyId,
                display: record.company?.name ?? "--",
                type: "select",
                options: meta.companies.map((company) => ({ value: company.id, label: company.name })),
                editable: true,
                onSave: saveProperty,
              },
              {
                key: "primaryContact",
                label: "Primary contact",
                value: record.primaryContact ? `${record.primaryContact.firstName} ${record.primaryContact.lastName}` : null,
                display: record.primaryContact ? (
                  <Link to={`/contacts/${record.primaryContact.id}`}>
                    {record.primaryContact.firstName} {record.primaryContact.lastName}
                  </Link>
                ) : (
                  "--"
                ),
              },
              { key: "lostReason", label: "Lost reason", value: record.lostReason },
              { key: "createdAt", label: "Create date", value: formatDate(record.createdAt) },
            ]}
          >
            <div style={{ marginTop: 8 }}>
              <Button
                variant="outline"
                size="sm"
                onClick={() => {
                  setTargetStageId(record.stageId);
                  setLostReason(record.lostReason ?? "");
                  setStageOpen(true);
                }}
              >
                Change stage
              </Button>
            </div>
            {record.description ? (
              <div style={{ marginTop: 14 }}>
                <div className="about-heading">Description</div>
                <p className="small" style={{ whiteSpace: "pre-wrap" }}>
                  {record.description}
                </p>
              </div>
            ) : null}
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
                <Timeline
                  activities={data?.activities ?? []}
                  onChanged={reload}
                  upcoming={record.closedAt ? [] : undefined}
                />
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
                  <div className="highlight-value">{highlight.value || "--"}</div>
                </div>
              ))}
            </div>

            <div className="about-section">
              <div className="about-heading">Primary contact</div>
              {record.primaryContact ? (
                <Link to={`/contacts/${record.primaryContact.id}`} className="inline" style={{ gap: 8 }}>
                  <Avatar name={`${record.primaryContact.firstName} ${record.primaryContact.lastName}`} size={32} />
                  <span>
                    <span className="strong" style={{ display: "block" }}>
                      {record.primaryContact.firstName} {record.primaryContact.lastName}
                    </span>
                    <span className="tiny muted">{record.primaryContact.email}</span>
                  </span>
                </Link>
              ) : (
                <p className="small muted">No primary contact.</p>
              )}
            </div>

            <div className="about-section">
              <div className="about-heading">Company</div>
              {record.company ? (
                <Link to={`/companies/${record.company.id}`} className="assoc-item">
                  <span className="assoc-icon">
                    <Building2 size={14} />
                  </span>
                  <span>
                    <span className="strong" style={{ display: "block" }}>
                      {record.company.name}
                    </span>
                    <span className="tiny muted">
                      {[record.company.city, record.company.industry].filter(Boolean).join(" · ") || "Company"}
                    </span>
                  </span>
                </Link>
              ) : (
                <p className="small muted">No company associated.</p>
              )}
            </div>

            <div className="about-section">
              <div className="about-heading">Deal value</div>
              <div className="prop">
                <div className="prop-label">Amount</div>
                <div className="prop-value">{formatMoney(record.amount)}</div>
              </div>
              <div className="prop">
                <div className="prop-label">Probability</div>
                <div className="prop-value">{record.stage.probability}%</div>
              </div>
              <div className="prop">
                <div className="prop-label">Weighted</div>
                <div className="prop-value">{formatMoney(weighted)}</div>
              </div>
            </div>
          </>
        }
      />

      {composer ? (
        <ActivityComposer
          kind={composer}
          recordType="deal"
          recordId={record.id}
          recordName={record.name}
          contact={composerContact}
          tokenValues={{
            company: record.company?.name,
            amount: record.amount,
            closeDate: formatDate(record.closeDate),
          }}
          onClose={() => setComposer(null)}
          onSaved={reload}
        />
      ) : null}

      <Modal
        open={stageOpen}
        title="Change deal stage"
        subtitle={`${record.name} · currently ${record.stage.name}`}
        onClose={() => setStageOpen(false)}
        footer={
          <>
            <Button variant="outline" onClick={() => setStageOpen(false)}>
              Cancel
            </Button>
            <Button
              variant="primary"
              loading={savingStage}
              disabled={!targetStageId || (requiresReason && !lostReason)}
              onClick={() => void changeStage()}
            >
              Save stage
            </Button>
          </>
        }
      >
        <div className="form-stack">
          <Field label="Stage">
            <Select value={targetStageId} onChange={(event) => setTargetStageId(event.target.value)}>
              {stageList.map((stage) => (
                <option key={stage.id} value={stage.id}>
                  {stage.name} ({stage.probability}%)
                </option>
              ))}
            </Select>
          </Field>
          {requiresReason ? (
            <Field label="Lost reason" required>
              <Select value={lostReason} onChange={(event) => setLostReason(event.target.value)}>
                <option value="">Choose a reason</option>
                {meta.lostReasons.map((reason) => (
                  <option key={reason} value={reason}>
                    {reason}
                  </option>
                ))}
              </Select>
            </Field>
          ) : null}
          {targetStage?.isClosedWon ? (
            <div className="info-box">Closing a deal as won sets its close date to today and logs a stage change.</div>
          ) : null}
        </div>
      </Modal>

      <ConfirmDialog
        open={deleteOpen}
        title="Delete deal?"
        message={`${record.name} will be removed from the pipeline, lists and reports.`}
        confirmLabel="Delete deal"
        loading={deleting}
        onCancel={() => setDeleteOpen(false)}
        onConfirm={async () => {
          setDeleting(true);
          try {
            await api.del(`/deals/${record.id}`);
            toast.success("Deal deleted.");
            navigate("/deals");
          } catch (err) {
            toast.error(err instanceof Error ? err.message : "Could not delete the deal.");
          } finally {
            setDeleting(false);
          }
        }}
      />
    </>
  );
}
