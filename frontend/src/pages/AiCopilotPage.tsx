import { useState, type ReactNode } from "react";
import { Link, useNavigate } from "react-router-dom";
import {
  ArrowRight,
  Building2,
  CheckCircle2,
  Clock,
  Copy,
  FileText,
  Handshake,
  KeyRound,
  ListChecks,
  RefreshCw,
  Search,
  Sparkles,
  Tags,
  Users,
  Wand2,
  XCircle,
  Zap,
} from "lucide-react";
import {
  Badge,
  Button,
  ConfirmDialog,
  ErrorState,
  Field,
  LoadingState,
  Modal,
  TextArea,
  TextInput,
  priorityTone,
} from "../components/ui";
import { ApiError, api } from "../lib/api";
import { useAuth } from "../lib/auth";
import { useApi, useClickOutside, useDebounced, useTitle } from "../lib/hooks";
import { dueLabel, formatDate, formatDateTime, formatNumber } from "../lib/format";
import { useToast } from "../lib/toast";
import type { AiConnectionTest, AiEntityType, AiProposal, AiStatus, AiTaskProposal, AiUsage } from "../types";

type CopilotTab = "summary" | "draft" | "task";
type DraftKind = "email" | "note";

type SelectedRecord = {
  type: AiEntityType;
  id: string;
  title: string;
  subtitle: string;
};

type SearchItem = {
  id: string;
  title: string;
  subtitle: string;
  href: string;
  meta?: string;
};

type SearchGroupKey = "contacts" | "companies" | "deals" | "tickets";

type SearchResponse = Record<SearchGroupKey, SearchItem[]> & { total: number };

type GenerationResponse = {
  summary?: string;
  draft?: string;
  model: string;
  usage: AiUsage;
};

const SEARCH_GROUPS: {
  key: SearchGroupKey;
  type: AiEntityType;
  label: string;
  icon: ReactNode;
}[] = [
  { key: "contacts", type: "contact", label: "Contacts", icon: <Users size={15} strokeWidth={1.75} /> },
  { key: "companies", type: "company", label: "Companies", icon: <Building2 size={15} strokeWidth={1.75} /> },
  { key: "deals", type: "deal", label: "Deals", icon: <Handshake size={15} strokeWidth={1.75} /> },
  { key: "tickets", type: "ticket", label: "Tickets", icon: <Tags size={15} strokeWidth={1.75} /> },
];

function entityIcon(type: AiEntityType, size = 16) {
  if (type === "company") return <Building2 size={size} strokeWidth={1.75} />;
  if (type === "deal") return <Handshake size={size} strokeWidth={1.75} />;
  if (type === "ticket") return <Tags size={size} strokeWidth={1.75} />;
  if (type === "conversation") return <FileText size={size} strokeWidth={1.75} />;
  return <Users size={size} strokeWidth={1.75} />;
}

function recordTypeLabel(type: AiEntityType) {
  if (type === "company") return "Company";
  if (type === "deal") return "Deal";
  if (type === "ticket") return "Ticket";
  if (type === "conversation") return "Conversation";
  return "Contact";
}

function RecordPicker({
  value,
  onChange,
  allowedTypes = ["contact", "company", "deal", "ticket"],
  label,
  hint,
}: {
  value: SelectedRecord | null;
  onChange: (value: SelectedRecord | null) => void;
  allowedTypes?: AiEntityType[];
  label: string;
  hint?: string;
}) {
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const debounced = useDebounced(query, 220);
  const search = useApi<SearchResponse>(
    open && debounced.trim().length >= 2
      ? `/search?q=${encodeURIComponent(debounced.trim())}`
      : null,
  );
  const pickerRef = useClickOutside<HTMLDivElement>(() => setOpen(false), open);
  const groups = SEARCH_GROUPS.filter((group) => allowedTypes.includes(group.type));
  const resultCount = search.data
    ? groups.reduce((sum, group) => sum + (search.data?.[group.key].length ?? 0), 0)
    : 0;

  if (value) {
    return (
      <Field label={label} hint={hint}>
        <div className="copilot-selected-record">
          <span className="copilot-record-icon">{entityIcon(value.type, 18)}</span>
          <div style={{ flex: 1, minWidth: 0 }}>
            <div className="strong truncate">{value.title}</div>
            <div className="tiny muted truncate">
              {recordTypeLabel(value.type)}
              {value.subtitle ? ` · ${value.subtitle}` : ""}
            </div>
          </div>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              onChange(null);
              setQuery("");
              setOpen(true);
            }}
          >
            Change
          </Button>
        </div>
      </Field>
    );
  }

  return (
    <Field label={label} hint={hint}>
      <div className="copilot-record-picker" ref={pickerRef}>
        <Search size={15} className="copilot-record-search-icon" />
        <TextInput
          className="copilot-record-input"
          value={query}
          placeholder={
            allowedTypes.length === 2 ? "Search contacts or companies" : "Search contacts, companies, deals or tickets"
          }
          aria-label="Search records for Copilot"
          onFocus={() => setOpen(true)}
          onChange={(event) => {
            setQuery(event.target.value);
            setOpen(true);
          }}
        />
        {open ? (
          <div className="copilot-search-menu">
            {debounced.trim().length < 2 ? (
              <div className="copilot-search-empty">Type at least two characters to search records.</div>
            ) : search.loading ? (
              <div className="copilot-search-empty">Searching…</div>
            ) : search.error ? (
              <div className="copilot-search-empty error-text">{search.error}</div>
            ) : resultCount === 0 ? (
              <div className="copilot-search-empty">No matching records.</div>
            ) : (
              groups.map((group) => {
                const items = search.data?.[group.key] ?? [];
                if (!items.length) return null;
                return (
                  <div key={group.key} className="copilot-search-group">
                    <div className="copilot-search-group-label">
                      {group.icon}
                      {group.label}
                    </div>
                    {items.slice(0, 5).map((item) => (
                      <button
                        key={item.id}
                        type="button"
                        className="copilot-search-item"
                        onClick={() => {
                          onChange({
                            type: group.type,
                            id: item.id,
                            title: item.title,
                            subtitle: item.subtitle,
                          });
                          setQuery("");
                          setOpen(false);
                        }}
                      >
                        <span className="assoc-icon">{group.icon}</span>
                        <span style={{ minWidth: 0 }}>
                          <span className="copilot-search-item-title">{item.title}</span>
                          <span className="copilot-search-item-sub">
                            {item.subtitle}
                            {item.meta ? ` · ${item.meta}` : ""}
                          </span>
                        </span>
                      </button>
                    ))}
                  </div>
                );
              })
            )}
          </div>
        ) : null}
      </div>
    </Field>
  );
}

function TokenBudget({ status }: { status: AiStatus }) {
  const { budget } = status;
  const percent = budget.limit > 0 ? Math.min(100, (budget.used / budget.limit) * 100) : 0;
  const tone = percent >= 90 ? "danger" : percent >= 70 ? "warning" : "success";
  return (
    <div className="copilot-budget-card">
      <div className="row-between" style={{ gap: 10 }}>
        <span className="copilot-budget-label">Monthly AI tokens</span>
        <Badge tone={tone}>{status.plan.name} plan</Badge>
      </div>
      <div className="copilot-budget-value">
        {formatNumber(budget.used)} <span>of {formatNumber(budget.limit)} used</span>
      </div>
      <div
        className={`copilot-progress ${percent >= 90 ? "danger" : percent >= 70 ? "warning" : ""}`}
        role="progressbar"
        aria-label="Monthly AI token budget"
        aria-valuemin={0}
        aria-valuemax={budget.limit}
        aria-valuenow={budget.used}
      >
        <span style={{ width: `${percent}%` }} />
      </div>
      <div className="copilot-budget-foot">
        <span>{formatNumber(budget.remaining)} tokens remaining</span>
        <span>{percent >= 90 ? "Budget almost used" : "Resets monthly"}</span>
      </div>
    </div>
  );
}

function OutputCard({
  title,
  icon,
  text,
  model,
  usage,
  onCopy,
  editable,
  onChange,
}: {
  title: string;
  icon: ReactNode;
  text: string;
  model: string;
  usage: AiUsage;
  onCopy: () => void;
  editable?: boolean;
  onChange?: (value: string) => void;
}) {
  return (
    <div className="copilot-output-card">
      <div className="row-between" style={{ gap: 10, alignItems: "flex-start" }}>
        <div className="copilot-output-title">
          <span className="copilot-output-icon">{icon}</span>
          <div>
            <div className="strong">{title}</div>
            <div className="tiny muted">
              {formatNumber(usage.totalTokens)} tokens · {model}
            </div>
          </div>
        </div>
        <Button
          size="sm"
          variant="outline"
          icon={<Copy size={14} />}
          onClick={() => void onCopy()}
          aria-label={`Copy ${title.toLowerCase()}`}
        >
          Copy
        </Button>
      </div>
      {editable ? (
        <TextArea
          className="copilot-output-editor"
          value={text}
          rows={10}
          aria-label={`${title} draft`}
          onChange={(event) => onChange?.(event.target.value)}
        />
      ) : (
        <div className="copilot-output-text">{text}</div>
      )}
    </div>
  );
}

function ProposalCard({
  proposal,
  onConfirm,
  onReject,
  busy,
}: {
  proposal: AiProposal;
  onConfirm: () => void;
  onReject: () => void;
  busy: boolean;
}) {
  const payload: AiTaskProposal = proposal.payload;
  const context = payload.context;
  const due = dueLabel(payload.dueDate);
  return (
    <article className="copilot-proposal">
      <div className="row-between wrap" style={{ gap: 8, alignItems: "flex-start" }}>
        <div className="copilot-proposal-title">{payload.title}</div>
        <Badge tone={priorityTone(payload.priority)}>{payload.priority}</Badge>
      </div>
      <div className="inline wrap" style={{ gap: 6, marginTop: 7 }}>
        <Badge tone="outline">{payload.type}</Badge>
        <Badge tone={due.overdue ? "danger" : "neutral"}>
          <Clock size={12} />
          {due.text}
          {payload.dueTime ? ` at ${payload.dueTime}` : ""}
        </Badge>
      </div>
      {payload.notes ? <div className="copilot-proposal-notes">{payload.notes}</div> : null}
      {proposal.rationale ? (
        <div className="copilot-rationale">
          <strong>Why: </strong>
          {proposal.rationale}
        </div>
      ) : null}
      <div className="copilot-proposal-context">
        {payload.contactId ? (
          <Link to={`/contacts/${payload.contactId}`}>{context?.contactName ?? "Contact"}</Link>
        ) : null}
        {payload.contactId && payload.companyId ? <span>·</span> : null}
        {payload.companyId ? (
          <Link to={`/companies/${payload.companyId}`}>{context?.companyName ?? "Company"}</Link>
        ) : null}
        {!payload.contactId && !payload.companyId ? <span>No linked record</span> : null}
        <span>·</span>
        <span>{context?.assigneeName ? `Assigned to ${context.assigneeName}` : "Assigned to you"}</span>
        {context?.queueName ? (
          <>
            <span>·</span>
            <span>{context.queueName}</span>
          </>
        ) : null}
      </div>
      <div className="copilot-proposal-expiry">Review before {formatDate(proposal.expiresAt)}.</div>
      <div className="copilot-actions">
        <Button
          size="sm"
          variant="primary"
          icon={<CheckCircle2 size={14} />}
          loading={busy}
          onClick={onConfirm}
        >
          Confirm &amp; create task
        </Button>
        <Button size="sm" variant="ghost" icon={<XCircle size={14} />} disabled={busy} onClick={onReject}>
          Reject
        </Button>
      </div>
    </article>
  );
}

export default function AiCopilotPage() {
  useTitle("AI Copilot");
  const navigate = useNavigate();
  const toast = useToast();
  const { user } = useAuth();
  const status = useApi<AiStatus>("/ai/status");
  const proposals = useApi<{ proposals: AiProposal[] }>(status.data ? "/ai/proposals?status=pending" : null);
  const [tab, setTab] = useState<CopilotTab>("summary");
  const [record, setRecord] = useState<SelectedRecord | null>(null);
  const [draftKind, setDraftKind] = useState<DraftKind>("email");
  const [draftInstructions, setDraftInstructions] = useState("");
  const [taskInstructions, setTaskInstructions] = useState("");
  const [summary, setSummary] = useState<{ text: string; model: string; usage: AiUsage } | null>(null);
  const [draft, setDraft] = useState<{ text: string; model: string; usage: AiUsage } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [deciding, setDeciding] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<AiProposal | null>(null);
  const [rejecting, setRejecting] = useState<AiProposal | null>(null);
  const [lastTask, setLastTask] = useState<{ id: string; title: string } | null>(null);
  const [connectionOpen, setConnectionOpen] = useState(false);
  const [replacingKey, setReplacingKey] = useState(false);
  const [removeKeyOpen, setRemoveKeyOpen] = useState(false);
  const [removingKey, setRemovingKey] = useState(false);
  const [apiKey, setApiKey] = useState("");
  const [savingKey, setSavingKey] = useState(false);
  const [testingConnection, setTestingConnection] = useState(false);

  const configured = Boolean(status.data?.provider.configured);
  const pending = proposals.data?.proposals ?? [];

  const selectRecord = (next: SelectedRecord | null) => {
    setRecord(next);
    setSummary(null);
    setDraft(null);
  };

  const selectTab = (next: CopilotTab) => {
    setTab(next);
    if (next === "task" && record && record.type !== "contact" && record.type !== "company") {
      selectRecord(null);
    }
  };

  const copy = async (text: string, label: string) => {
    try {
      await navigator.clipboard.writeText(text);
      toast.success(`${label} copied.`);
    } catch {
      toast.error("Copy failed. Select the text and copy it manually.");
    }
  };

  const runSummary = async () => {
    if (!record || !configured) return;
    setBusy("summary");
    try {
      const result = await api.post<GenerationResponse>("/ai/summarize", {
        entityType: record.type,
        entityId: record.id,
      });
      setSummary({ text: result.summary ?? "", model: result.model, usage: result.usage });
      status.reload();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Copilot could not summarize that record.");
      status.reload();
    } finally {
      setBusy(null);
    }
  };

  const runDraft = async () => {
    if (!draftInstructions.trim() || !configured) return;
    setBusy("draft");
    try {
      const result = await api.post<GenerationResponse>("/ai/draft", {
        kind: draftKind,
        instructions: draftInstructions.trim(),
        ...(record ? { entityType: record.type, entityId: record.id } : {}),
      });
      setDraft({ text: result.draft ?? "", model: result.model, usage: result.usage });
      status.reload();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Copilot could not write that draft.");
      status.reload();
    } finally {
      setBusy(null);
    }
  };

  const proposeTask = async () => {
    if (!taskInstructions.trim() || !configured) return;
    setBusy("task");
    try {
      await api.post<{ proposal: AiProposal }>("/ai/proposals/task", {
        instructions: taskInstructions.trim(),
        ...(record?.type === "contact" ? { contactId: record.id } : {}),
        ...(record?.type === "company" ? { companyId: record.id } : {}),
      });
      setTaskInstructions("");
      toast.success("Proposal ready for review. Nothing is created until you confirm it.");
      proposals.reload();
      status.reload();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Copilot could not prepare that task.");
      status.reload();
    } finally {
      setBusy(null);
    }
  };

  const confirmProposal = async () => {
    if (!confirming) return;
    setDeciding(confirming.id);
    try {
      const result = await api.post<{ task: { id: string; title: string } }>(
        `/ai/proposals/${confirming.id}/confirm`,
        {},
      );
      setLastTask(result.task);
      setConfirming(null);
      toast.success("Task created from the proposal.");
      proposals.reload();
      status.reload();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not confirm that proposal.");
    } finally {
      setDeciding(null);
    }
  };

  const rejectProposal = async () => {
    if (!rejecting) return;
    setDeciding(rejecting.id);
    try {
      await api.post(`/ai/proposals/${rejecting.id}/reject`, {});
      setRejecting(null);
      toast.success("Proposal rejected. No task was created.");
      proposals.reload();
      status.reload();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not reject that proposal.");
    } finally {
      setDeciding(null);
    }
  };

  const saveKey = async () => {
    if (!apiKey.trim()) {
      toast.error("Enter the provider API key.");
      return;
    }
    setSavingKey(true);
    try {
      await api.put("/settings/secrets/AI_API_KEY", {
        value: apiKey.trim(),
        description: "AI Copilot provider key",
      });
      setApiKey("");
      setConnectionOpen(false);
      toast.success(replacingKey ? "AI provider key replaced." : "AI provider connected.");
      status.reload();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not save the provider key.");
    } finally {
      setSavingKey(false);
    }
  };

  const removeStoredKey = async () => {
    setRemovingKey(true);
    try {
      // Clear either name the server may read as a workspace AI key so a stale
      // secret cannot keep shadowing the deployment's OPENAI_API_KEY.
      for (const name of ["AI_API_KEY", "OPENAI_API_KEY"]) {
        await api.del(`/settings/secrets/${name}`).catch((err) => {
          if (!(err instanceof ApiError) || err.status !== 404) throw err;
        });
      }
      setRemoveKeyOpen(false);
      setConnectionOpen(false);
      toast.success("Workspace key removed. Copilot uses the server key if one is configured.");
      status.reload();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not remove the provider key.");
    } finally {
      setRemovingKey(false);
    }
  };

  const testConnection = async () => {
    setTestingConnection(true);
    try {
      const result = await api.post<AiConnectionTest>("/ai/test");
      const outcome = result.httpStatus === null ? "no HTTP response" : `HTTP ${result.httpStatus}`;
      if (result.ok) {
        toast.success(`Provider answered ${outcome} at ${result.host} for ${result.model}.`);
      } else {
        const detail = result.error ? ` ${result.error}` : "";
        toast.error(`Connection test failed: ${outcome} at ${result.host}.${detail}`);
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not test the AI provider.");
    } finally {
      setTestingConnection(false);
      status.reload();
    }
  };

  if (status.loading && !status.data) {
    return (
      <div className="page">
        <LoadingState label="Checking AI Copilot access" />
      </div>
    );
  }

  if (status.error) {
    const planBlocked = status.error.includes("does not include AI Copilot");
    if (!planBlocked) {
      return (
        <div className="page">
          <ErrorState message={status.error} onRetry={status.reload} />
        </div>
      );
    }
    return (
      <div className="page">
        <div className="copilot-locked-card">
          <span className="copilot-locked-icon">
            <Sparkles size={24} strokeWidth={1.75} />
          </span>
          <h1 className="page-title">AI Copilot is not on this plan</h1>
          <p className="page-subtitle" style={{ maxWidth: 560, margin: "6px auto 0" }}>
            {status.error} A Super Admin can assign the Scale plan when it is enabled for this workspace.
          </p>
          <div className="inline" style={{ justifyContent: "center", gap: 8, marginTop: 18, flexWrap: "wrap" }}>
            <Button variant="primary" onClick={() => navigate("/settings")}>
              Open workspace settings
            </Button>
            <Button variant="outline" onClick={status.reload}>
              Try again
            </Button>
          </div>
        </div>
      </div>
    );
  }

  if (!status.data) {
    return (
      <div className="page">
        <ErrorState message="We couldn't load AI Copilot." onRetry={status.reload} />
      </div>
    );
  }

  const current = status.data;
  const recordHint =
    tab === "summary"
      ? "Copilot reads only the fields already on this record."
      : tab === "task"
        ? "Tasks link to a contact or company. You can also propose a task without a record."
        : "Optional. Adding a record gives the draft more context.";

  const diagnostics: string[] = [];
  if (current.provider.lastCheck) {
    const check = current.provider.lastCheck;
    const outcome = check.status === null ? "no HTTP response" : `HTTP ${check.status}`;
    const detail = check.error ? `: ${check.error}` : "";
    diagnostics.push(
      `Last check ${check.ok ? "passed" : "failed"} (${outcome} at ${check.host}, ${formatDateTime(check.at)})${detail}`,
    );
  }
  if (current.provider.lastFailure) {
    const failure = current.provider.lastFailure;
    const outcome = failure.status === null ? "no HTTP response" : `HTTP ${failure.status}`;
    diagnostics.push(
      `Last failure ${outcome} at ${failure.host} (${formatDateTime(failure.at)}): ${failure.error}`,
    );
  }

  return (
    <div className="page copilot-page">
      <section className="copilot-hero">
        <div className="copilot-hero-copy">
          <div className="inline" style={{ gap: 8 }}>
            <span className="copilot-hero-mark">
              <Sparkles size={22} strokeWidth={1.8} />
            </span>
            <h1 className="page-title">AI Copilot</h1>
          </div>
          <p className="page-subtitle">
            Summarize a record, draft a follow-up, or turn a request into a task you explicitly approve.
          </p>
          <div className="copilot-hero-meta">
            <Badge tone={configured ? "success" : "warning"} dot>
              {configured ? "Provider connected" : "Provider not connected"}
            </Badge>
            <span>{current.provider.model}</span>
            <span>·</span>
            <span className="mono">{current.provider.host}</span>
            <span>·</span>
            {current.provider.keySource ? (
              <>
                <span>{current.provider.keySource === "environment" ? "Server key" : "Workspace key"}</span>
                <span>·</span>
              </>
            ) : null}
            {current.provider.fingerprint ? (
              <>
                <span className="mono" title="Masked tail of the resolved key">
                  {current.provider.fingerprint}
                </span>
                <span>·</span>
              </>
            ) : null}
            <span>{current.pendingProposals} pending review</span>
          </div>
          {configured && diagnostics.length ? (
            <p className="copilot-diagnostics">{diagnostics.join(" · ")}</p>
          ) : null}
          {configured && user?.role === "super_admin" ? (
            <Button
              size="sm"
              variant="ghost"
              icon={<KeyRound size={14} />}
              onClick={() => {
                setApiKey("");
                setReplacingKey(true);
                setConnectionOpen(true);
              }}
            >
              Replace key
            </Button>
          ) : null}
          {configured && user?.role === "super_admin" ? (
            <Button
              size="sm"
              variant="ghost"
              loading={testingConnection}
              icon={<Zap size={14} />}
              onClick={() => void testConnection()}
            >
              Test connection
            </Button>
          ) : null}
          <Button
            size="sm"
            variant="ghost"
            className="copilot-refresh"
            icon={<RefreshCw size={14} />}
            onClick={() => {
              status.reload();
              proposals.reload();
            }}
          >
            Refresh status
          </Button>
        </div>
        <TokenBudget status={current} />
      </section>

      {!configured ? (
        <div className="copilot-setup">
          <span className="copilot-setup-icon">
            <KeyRound size={18} strokeWidth={1.75} />
          </span>
          <div style={{ flex: 1, minWidth: 220 }}>
            <div className="strong">Connect an AI provider to use Copilot</div>
            <div className="small">
              Store an OpenAI-compatible API key as the <span className="mono">AI_API_KEY</span> workspace secret.
              The key is encrypted and never returned to the browser.
            </div>
          </div>
          {user?.role === "super_admin" ? (
            <Button
              variant="primary"
              icon={<KeyRound size={14} />}
              onClick={() => {
                setApiKey("");
                setReplacingKey(false);
                setConnectionOpen(true);
              }}
            >
              Connect provider
            </Button>
          ) : (
            <Badge tone="warning">Ask a Super Admin to connect it</Badge>
          )}
        </div>
      ) : null}

      <div className="copilot-layout">
        <div className="copilot-main">
          <div className="copilot-panel">
            <div className="copilot-panel-head">
              <div>
                <div className="panel-title">Ask Copilot</div>
                <div className="tiny muted">Every answer uses only the CRM data you can already see.</div>
              </div>
              <Badge tone="purple">
                <Sparkles size={12} /> AI
              </Badge>
            </div>
            <div className="tabs copilot-tabs" role="tablist" aria-label="Copilot actions">
              <button
                type="button"
                role="tab"
                aria-selected={tab === "summary"}
                className={`tab ${tab === "summary" ? "active" : ""}`}
                onClick={() => selectTab("summary")}
              >
                <FileText size={14} /> Summarize
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={tab === "draft"}
                className={`tab ${tab === "draft" ? "active" : ""}`}
                onClick={() => selectTab("draft")}
              >
                <Wand2 size={14} /> Draft
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={tab === "task"}
                className={`tab ${tab === "task" ? "active" : ""}`}
                onClick={() => selectTab("task")}
              >
                <ListChecks size={14} /> Create task
              </button>
            </div>

            <div className="copilot-panel-body">
              {tab === "summary" ? (
                <>
                  <RecordPicker
                    value={record}
                    onChange={selectRecord}
                    label="Record to summarize"
                    hint={recordHint}
                  />
                  <div className="row-between wrap" style={{ gap: 10 }}>
                    <div className="tiny muted">
                      {record ? `Ready to read ${record.title}.` : "Choose a record to get started."}
                    </div>
                    <Button
                      variant="primary"
                      icon={<Sparkles size={15} />}
                      loading={busy === "summary"}
                      disabled={!record || !configured || Boolean(busy)}
                      onClick={() => void runSummary()}
                    >
                      Summarize record
                    </Button>
                  </div>
                  {summary ? (
                    <OutputCard
                      title="Copilot summary"
                      icon={<FileText size={16} />}
                      text={summary.text}
                      model={summary.model}
                      usage={summary.usage}
                      onCopy={() => void copy(summary.text, "Summary")}
                    />
                  ) : (
                    <div className="copilot-empty">
                      <Sparkles size={20} strokeWidth={1.75} />
                      <div>
                        <div className="strong">A short briefing, not a data dump</div>
                        <div className="small muted">
                          Copilot highlights the situation, risks, and one recommended next action.
                        </div>
                      </div>
                    </div>
                  )}
                </>
              ) : null}

              {tab === "draft" ? (
                <>
                  <Field label="Draft type">
                    <div className="view-toggle" role="group" aria-label="Draft type">
                      <button
                        type="button"
                        className={draftKind === "email" ? "active" : ""}
                        onClick={() => {
                          setDraftKind("email");
                          setDraft(null);
                        }}
                      >
                        Email
                      </button>
                      <button
                        type="button"
                        className={draftKind === "note" ? "active" : ""}
                        onClick={() => {
                          setDraftKind("note");
                          setDraft(null);
                        }}
                      >
                        CRM note
                      </button>
                    </div>
                  </Field>
                  <Field label="What should Copilot write?" required>
                    <TextArea
                      value={draftInstructions}
                      rows={4}
                      placeholder="Follow up after the site survey and ask for a decision by Friday."
                      onChange={(event) => setDraftInstructions(event.target.value)}
                    />
                  </Field>
                  <RecordPicker
                    value={record}
                    onChange={selectRecord}
                    label="Use record context (optional)"
                    hint={recordHint}
                  />
                  <div className="row-between wrap" style={{ gap: 10 }}>
                    <div className="tiny muted">Drafts are returned here and are never sent automatically.</div>
                    <Button
                      variant="primary"
                      icon={<Wand2 size={15} />}
                      loading={busy === "draft"}
                      disabled={!draftInstructions.trim() || !configured || Boolean(busy)}
                      onClick={() => void runDraft()}
                    >
                      Draft {draftKind === "email" ? "email" : "note"}
                    </Button>
                  </div>
                  {draft ? (
                    <OutputCard
                      title={draftKind === "email" ? "Email draft" : "CRM note draft"}
                      icon={<Wand2 size={16} />}
                      text={draft.text}
                      model={draft.model}
                      usage={draft.usage}
                      editable
                      onChange={(value) => setDraft((currentDraft) => (currentDraft ? { ...currentDraft, text: value } : currentDraft))}
                      onCopy={() => void copy(draft.text, "Draft")}
                    />
                  ) : (
                    <div className="copilot-empty">
                      <Wand2 size={20} strokeWidth={1.75} />
                      <div>
                        <div className="strong">Write with your CRM context</div>
                        <div className="small muted">
                          Pick a record, add an instruction, and edit the result before you use it.
                        </div>
                      </div>
                    </div>
                  )}
                </>
              ) : null}

              {tab === "task" ? (
                <>
                  <Field
                    label="What should happen next?"
                    required
                    hint="Copilot proposes one task. Nothing is created until you confirm it."
                  >
                    <TextArea
                      value={taskInstructions}
                      rows={4}
                      placeholder="Call the customer tomorrow to confirm the survey window and note access details."
                      onChange={(event) => setTaskInstructions(event.target.value)}
                    />
                  </Field>
                  <RecordPicker
                    value={record}
                    onChange={selectRecord}
                    allowedTypes={["contact", "company"]}
                    label="Related contact or company (optional)"
                    hint={recordHint}
                  />
                  <div className="row-between wrap" style={{ gap: 10 }}>
                    <div className="inline" style={{ gap: 6 }}>
                      <Badge tone="warning">Confirmation required</Badge>
                      <span className="tiny muted">You review the due date, priority and notes first.</span>
                    </div>
                    <Button
                      variant="primary"
                      icon={<ListChecks size={15} />}
                      loading={busy === "task"}
                      disabled={!taskInstructions.trim() || !configured || Boolean(busy)}
                      onClick={() => void proposeTask()}
                    >
                      Propose task
                    </Button>
                  </div>
                  <div className="copilot-empty">
                    <ListChecks size={20} strokeWidth={1.75} />
                    <div>
                      <div className="strong">Proposals wait for a person</div>
                      <div className="small muted">
                        Copilot can prepare the work, but it cannot create a CRM record on its own.
                      </div>
                    </div>
                  </div>
                </>
              ) : null}
            </div>
          </div>
        </div>

        <aside className="copilot-side">
          {lastTask ? (
            <div className="success-box row-between wrap" style={{ gap: 10 }}>
              <span>
                <strong>Task created.</strong> {lastTask.title}
              </span>
              <Link to={`/tasks?task=${lastTask.id}`} className="btn-link small">
                Open task <ArrowRight size={13} />
              </Link>
            </div>
          ) : null}

          <div className="copilot-panel">
            <div className="copilot-panel-head">
              <div>
                <div className="panel-title">Pending proposals</div>
                <div className="tiny muted">Confirm to create the task, or reject to discard it.</div>
              </div>
              <Badge tone={pending.length ? "warning" : "neutral"}>{pending.length} waiting</Badge>
            </div>
            <div className="copilot-proposals">
              {proposals.loading && !proposals.data ? (
                <LoadingState label="Loading proposals" />
              ) : proposals.error ? (
                <ErrorState message={proposals.error} onRetry={proposals.reload} />
              ) : pending.length === 0 ? (
                <div className="copilot-empty" style={{ margin: 14 }}>
                  <CheckCircle2 size={20} strokeWidth={1.75} />
                  <div>
                    <div className="strong">Nothing waiting for review</div>
                    <div className="small muted">New task proposals will appear here.</div>
                  </div>
                </div>
              ) : (
                pending.map((proposal) => (
                  <ProposalCard
                    key={proposal.id}
                    proposal={proposal}
                    busy={deciding === proposal.id}
                    onConfirm={() => setConfirming(proposal)}
                    onReject={() => setRejecting(proposal)}
                  />
                ))
              )}
            </div>
          </div>

          <div className="copilot-side-note">
            <Sparkles size={16} strokeWidth={1.75} />
            <div>
              <div className="strong">How billing works</div>
              <div className="small muted">
                Tokens are reserved before each call and settled to the provider's reported usage. Failed calls return
                their reservation.
              </div>
            </div>
          </div>
        </aside>
      </div>

      <Modal
        open={connectionOpen}
        title={replacingKey ? "Replace the AI provider key" : "Connect an AI provider"}
        subtitle={
          replacingKey
            ? "Saving a new key replaces the stored workspace key. The key never comes back to the browser."
            : "This stores an encrypted workspace secret. The key never comes back to the browser."
        }
        onClose={() => setConnectionOpen(false)}
        footer={
          <>
            {replacingKey && current.provider.keySource === "workspace" ? (
              <Button
                variant="danger"
                onClick={() => {
                  setConnectionOpen(false);
                  setRemoveKeyOpen(true);
                }}
              >
                Remove workspace key
              </Button>
            ) : null}
            <Button variant="outline" onClick={() => setConnectionOpen(false)}>
              Cancel
            </Button>
            <Button variant="primary" loading={savingKey} onClick={() => void saveKey()}>
              {replacingKey ? "Replace key" : "Save provider key"}
            </Button>
          </>
        }
      >
        <div className="stack gap-12">
          {replacingKey && current.provider.keySource === "environment" ? (
            <div className="info-box">
              Copilot is currently using this server's <span className="mono">OPENAI_API_KEY</span>. Saving a key
              here stores a workspace key that takes precedence over it.
            </div>
          ) : replacingKey ? (
            <div className="info-box">
              Copilot is currently using this workspace's <span className="mono">AI_API_KEY</span>. Saving a new key
              replaces it immediately.
            </div>
          ) : null}
          <div className="info-box">
            Use an OpenAI-compatible API key. Your server operator controls the endpoint and model through{" "}
            <span className="mono">AI_BASE_URL</span> and <span className="mono">AI_MODEL</span>.
          </div>
          <Field
            label="Provider API key"
            required
            hint="Stored as the AI_API_KEY workspace secret and encrypted at rest."
          >
            <TextInput
              type="password"
              value={apiKey}
              autoComplete="new-password"
              placeholder="sk-..."
              onChange={(event) => setApiKey(event.target.value)}
            />
          </Field>
        </div>
      </Modal>

      <ConfirmDialog
        open={removeKeyOpen}
        title="Remove the workspace key?"
        message="Copilot will fall back to the server's OPENAI_API_KEY. If the server has no key, Copilot stops until a key is stored again."
        confirmLabel="Remove key"
        loading={removingKey}
        onCancel={() => setRemoveKeyOpen(false)}
        onConfirm={() => void removeStoredKey()}
      />

      <ConfirmDialog
        open={Boolean(confirming)}
        title="Create this task?"
        message={
          confirming ? (
            <div className="stack gap-8">
              <div className="strong">{confirming.payload.title}</div>
              <div className="small">
                {confirming.payload.type} · {confirming.payload.priority} priority · due{" "}
                {formatDate(confirming.payload.dueDate)} at {confirming.payload.dueTime}
              </div>
              <div className="small muted">
                {confirming.payload.contactId || confirming.payload.companyId
                  ? "This creates the task in your workspace and links it to the record Copilot used."
                  : "This creates the task in your workspace with no linked contact or company."}
              </div>
            </div>
          ) : null
        }
        confirmLabel="Create task"
        destructive={false}
        loading={Boolean(deciding)}
        onCancel={() => setConfirming(null)}
        onConfirm={() => void confirmProposal()}
      />

      <ConfirmDialog
        open={Boolean(rejecting)}
        title="Reject this proposal?"
        message="The proposal is discarded and no task is created. You can ask Copilot for a new one at any time."
        confirmLabel="Reject proposal"
        loading={Boolean(deciding)}
        onCancel={() => setRejecting(null)}
        onConfirm={() => void rejectProposal()}
      />
    </div>
  );
}
