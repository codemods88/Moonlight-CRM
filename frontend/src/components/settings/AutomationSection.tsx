import { useCallback, useEffect, useState } from "react";
import {
  CalendarDays,
  Copy,
  Plus,
  RefreshCw,
  Send,
  Trash2,
  Webhook,
  Zap,
} from "lucide-react";
import { Badge, Button, ConfirmDialog, Select, TextInput } from "../ui";
import { api } from "../../lib/api";
import { useToast } from "../../lib/toast";
import { useAuth } from "../../lib/auth";
import { formatDateTime } from "../../lib/format";

type Endpoint = {
  id: string;
  name: string;
  kind: "webhook" | "slack" | "teams";
  host: string;
  eventTypes: string[];
  enabled: boolean;
  hasSecret: boolean;
  lastDeliveryAt: string | null;
  createdAt: string;
};

type Delivery = {
  id: string;
  endpointId: string;
  endpointName: string | null;
  eventId: string | null;
  eventType: string;
  status: string;
  attempts: number;
  responseStatus: number | null;
  lastError: string | null;
  deliveredAt: string | null;
  createdAt: string;
};

type CalendarFeed = {
  id: string;
  name: string;
  tokenPrefix: string;
  lastAccessedAt: string | null;
  createdAt: string;
};

type Overview = {
  endpoints: Endpoint[];
  deliveries: Delivery[];
  jobs: { status: string; count: number }[];
  stuckDispatches: {
    id: string;
    eventId: string | null;
    attempts: number;
    maxAttempts: number;
    lastError: string | null;
    finishedAt: string | null;
  }[];
  calendarFeed: CalendarFeed | null;
  usage: { used: number; limit: number; remaining: number } | null;
  eventTypes: { type: string; label: string }[];
  recentEvents: {
    id: string;
    type: string;
    aggregateType: string;
    aggregateId: string;
    publishedAt: string | null;
    createdAt: string;
  }[];
};

const KIND_LABELS: Record<Endpoint["kind"], string> = {
  webhook: "Signed webhook",
  slack: "Slack",
  teams: "Microsoft Teams",
};

const KIND_HINTS: Record<Endpoint["kind"], string> = {
  webhook: "https://example.com/hooks/moonlight",
  slack: "https://hooks.slack.com/services/…",
  teams: "https://outlook.office.com/webhook/…",
};

function statusTone(status: string): "success" | "danger" | "warning" | "neutral" {
  if (status === "succeeded") return "success";
  if (status === "dead") return "danger";
  if (status === "failed") return "warning";
  return "neutral";
}

export function AutomationSection() {
  const toast = useToast();
  const { entitlements } = useAuth();
  const included = entitlements.includes("automation.workflows");
  const [data, setData] = useState<Overview | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [kind, setKind] = useState<Endpoint["kind"]>("webhook");
  const [url, setUrl] = useState("");
  const [selectedEvents, setSelectedEvents] = useState<string[]>([]);
  const [creating, setCreating] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<Endpoint | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [newSecret, setNewSecret] = useState<{ name: string; secret: string } | null>(null);
  const [calendarUrl, setCalendarUrl] = useState<string | null>(null);
  const [calendarBusy, setCalendarBusy] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setData(await api.get<Overview>("/automation"));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load automation settings.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (included) void load();
    else setLoading(false);
  }, [included, load]);

  const toggleEvent = (type: string) => {
    setSelectedEvents((current) =>
      current.includes(type) ? current.filter((item) => item !== type) : [...current, type],
    );
  };

  const createEndpoint = async () => {
    if (!name.trim() || !url.trim()) {
      toast.error("Name the destination and enter its URL.");
      return;
    }
    setCreating(true);
    try {
      const result = await api.post<{ endpoint: Endpoint; secret: string | null }>(
        "/automation/endpoints",
        {
          name: name.trim(),
          kind,
          url: url.trim(),
          eventTypes: selectedEvents.length ? selectedEvents : ["*"],
        },
      );
      if (result.secret) setNewSecret({ name: result.endpoint.name, secret: result.secret });
      setName("");
      setUrl("");
      setSelectedEvents([]);
      toast.success("Destination added.");
      await load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not add the destination.");
    } finally {
      setCreating(false);
    }
  };

  const toggleEndpoint = async (endpoint: Endpoint) => {
    setBusyId(endpoint.id);
    try {
      await api.patch(`/automation/endpoints/${endpoint.id}`, { enabled: !endpoint.enabled });
      toast.success(endpoint.enabled ? "Destination paused." : "Destination enabled.");
      await load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not update the destination.");
    } finally {
      setBusyId(null);
    }
  };

  const rotateSecret = async (endpoint: Endpoint) => {
    setBusyId(endpoint.id);
    try {
      const result = await api.post<{ secret: string }>(
        `/automation/endpoints/${endpoint.id}/rotate-secret`,
        {},
      );
      setNewSecret({ name: endpoint.name, secret: result.secret });
      toast.success("Signing secret rotated. Update the receiver before the next event.");
      await load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not rotate the secret.");
    } finally {
      setBusyId(null);
    }
  };

  const sendTest = async (endpoint: Endpoint) => {
    setBusyId(endpoint.id);
    try {
      const result = await api.post<{ delivered: boolean; error: string | null }>(
        `/automation/endpoints/${endpoint.id}/test`,
        {},
      );
      if (result.delivered) toast.success("Test delivery accepted.");
      else toast.error(result.error ?? "The destination rejected the test delivery.");
      await load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not send the test delivery.");
    } finally {
      setBusyId(null);
    }
  };

  const removeEndpoint = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      await api.del(`/automation/endpoints/${deleteTarget.id}`);
      toast.success("Destination deleted.");
      setDeleteTarget(null);
      await load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not delete the destination.");
    } finally {
      setDeleting(false);
    }
  };

  const retryDelivery = async (delivery: Delivery) => {
    setBusyId(delivery.id);
    try {
      await api.post(`/automation/deliveries/${delivery.id}/retry`, {});
      toast.success("Delivery re-queued.");
      await load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not retry the delivery.");
    } finally {
      setBusyId(null);
    }
  };

  const retryStuckDispatch = async (job: Overview["stuckDispatches"][number]) => {
    setBusyId(job.id);
    try {
      await api.post(`/automation/jobs/${job.id}/retry`, {});
      toast.success("Event dispatch re-queued.");
      await load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not retry the event dispatch.");
    } finally {
      setBusyId(null);
    }
  };

  const issueCalendar = async () => {
    setCalendarBusy(true);
    try {
      const result = await api.post<{ url: string }>("/automation/calendar", {});
      setCalendarUrl(`${window.location.origin}${result.url}`);
      toast.success("Calendar feed ready. Copy the URL into your calendar app.");
      await load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not create the calendar feed.");
    } finally {
      setCalendarBusy(false);
    }
  };

  const revokeCalendar = async () => {
    setCalendarBusy(true);
    try {
      await api.del("/automation/calendar");
      setCalendarUrl(null);
      toast.success("Calendar subscription revoked.");
      await load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not revoke the calendar feed.");
    } finally {
      setCalendarBusy(false);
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

  if (!included) {
    return (
      <div className="settings-card">
        <h2 className="section-title">
          <Zap size={16} /> Automation &amp; integrations
        </h2>
        <p className="small muted">
          Durable workflows, signed customer webhooks, Slack and Teams destinations, and calendar feeds are
          included with the Growth and Scale plans.
        </p>
        <div className="info-box" style={{ marginTop: 12 }}>
          Ask a Super Admin to move this workspace to Growth or Scale to enable automation.
        </div>
      </div>
    );
  }

  if (loading && !data) {
    return <div className="settings-card small muted">Loading automation…</div>;
  }
  if (error || !data) {
    return (
      <div className="settings-card">
        <div className="danger-box">{error ?? "Could not load automation settings."}</div>
        <Button variant="outline" style={{ marginTop: 12 }} onClick={() => void load()}>
          Try again
        </Button>
      </div>
    );
  }

  const jobCount = (status: string) => data.jobs.find((row) => row.status === status)?.count ?? 0;

  return (
    <div className="stack gap-16">
      <div className="settings-card">
        <div className="row-between" style={{ gap: 12, flexWrap: "wrap" }}>
          <div>
            <h2 className="section-title">
              <Webhook size={16} /> Event destinations
            </h2>
            <p className="small muted">
              Every matching event is stored in the outbox first, then delivered with retries. Signed webhooks
              include an HMAC-SHA256 signature over the timestamp and raw body.
            </p>
          </div>
          <Badge tone="neutral">{data.endpoints.filter((endpoint) => endpoint.enabled).length} active</Badge>
        </div>

        <div className="stack gap-10" style={{ marginTop: 16 }}>
          <div className="inline" style={{ gap: 8, flexWrap: "wrap" }}>
            <TextInput
              value={name}
              placeholder="e.g. Production CRM sync"
              aria-label="Destination name"
              style={{ minWidth: 220, flex: 1 }}
              onChange={(event) => setName(event.target.value)}
            />
            <Select
              aria-label="Destination type"
              value={kind}
              style={{ width: 180 }}
              onChange={(event) => setKind(event.target.value as Endpoint["kind"])}
            >
              <option value="webhook">Signed webhook</option>
              <option value="slack">Slack</option>
              <option value="teams">Microsoft Teams</option>
            </Select>
            <TextInput
              value={url}
              placeholder={KIND_HINTS[kind]}
              aria-label="Destination URL"
              style={{ minWidth: 260, flex: 2 }}
              onChange={(event) => setUrl(event.target.value)}
            />
          </div>

          <div>
            <div className="strong" style={{ marginBottom: 8 }}>
              Events {selectedEvents.length ? `(${selectedEvents.length} selected)` : "(all events)"}
            </div>
            <div
              className="small"
              style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(260px, 1fr))", gap: 10 }}
            >
              {data.eventTypes.map((event) => (
                <label key={event.type} className="inline" style={{ gap: 7, cursor: "pointer" }}>
                  <input
                    type="checkbox"
                    className="checkbox"
                    checked={selectedEvents.includes(event.type)}
                    onChange={() => toggleEvent(event.type)}
                  />
                  <span style={{ display: "grid", gap: 2 }}>
                    <span className="strong">{event.label}</span>
                    <span className="tiny muted">{event.type}</span>
                  </span>
                </label>
              ))}
            </div>
          </div>

          <div>
            <Button
              variant="primary"
              icon={<Plus size={14} />}
              loading={creating}
              onClick={() => void createEndpoint()}
            >
              Add destination
            </Button>
          </div>
        </div>

        <div style={{ marginTop: 20 }}>
          {data.endpoints.map((endpoint) => (
            <div className="recent-activity" key={endpoint.id} style={{ alignItems: "flex-start" }}>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div className="inline" style={{ gap: 8, flexWrap: "wrap" }}>
                  <span className="strong">{endpoint.name}</span>
                  <Badge tone={endpoint.enabled ? "success" : "neutral"}>
                    {endpoint.enabled ? "Active" : "Paused"}
                  </Badge>
                  <Badge tone="outline">{KIND_LABELS[endpoint.kind]}</Badge>
                </div>
                <div className="tiny muted" style={{ marginTop: 4 }}>
                  {endpoint.host} · {endpoint.eventTypes.includes("*") ? "all events" : endpoint.eventTypes.join(", ")}{" "}
                  · {endpoint.lastDeliveryAt ? `last delivery ${formatDateTime(endpoint.lastDeliveryAt)}` : "no deliveries yet"}
                </div>
              </div>
              <div className="inline" style={{ gap: 4, flexWrap: "wrap", justifyContent: "flex-end" }}>
                <Button
                  size="sm"
                  variant="ghost"
                  icon={<Send size={14} />}
                  loading={busyId === endpoint.id}
                  onClick={() => void sendTest(endpoint)}
                >
                  Test
                </Button>
                {endpoint.kind === "webhook" ? (
                  <Button
                    size="sm"
                    variant="ghost"
                    icon={<RefreshCw size={14} />}
                    loading={busyId === endpoint.id}
                    onClick={() => void rotateSecret(endpoint)}
                  >
                    Secret
                  </Button>
                ) : null}
                <Button
                  size="sm"
                  variant="ghost"
                  loading={busyId === endpoint.id}
                  onClick={() => void toggleEndpoint(endpoint)}
                >
                  {endpoint.enabled ? "Pause" : "Enable"}
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  icon={<Trash2 size={14} />}
                  aria-label={`Delete ${endpoint.name}`}
                  onClick={() => setDeleteTarget(endpoint)}
                >
                  Delete
                </Button>
              </div>
            </div>
          ))}
          {!data.endpoints.length ? <div className="small muted">No destinations yet.</div> : null}
        </div>
      </div>

      {newSecret ? (
        <div className="settings-card" role="alert">
          <h2 className="section-title">Copy this signing secret now</h2>
          <p className="small muted">
            {newSecret.name} uses this secret to sign every delivery. It is shown once; verify requests with{" "}
            <code>HMAC-SHA256(secret, timestamp + &quot;.&quot; + rawBody)</code> and the{" "}
            <code>X-Moonlight-Signature</code> header.
          </p>
          <div className="inline" style={{ gap: 8, marginTop: 10, flexWrap: "wrap" }}>
            <TextInput
              readOnly
              value={newSecret.secret}
              aria-label="Webhook signing secret"
              style={{ flex: 1, minWidth: 260 }}
              onFocus={(event) => event.target.select()}
            />
            <Button variant="primary" icon={<Copy size={14} />} onClick={() => void copy(newSecret.secret, "Secret")}>
              Copy
            </Button>
            <Button variant="outline" onClick={() => setNewSecret(null)}>
              Done
            </Button>
          </div>
        </div>
      ) : null}

      <div className="settings-card">
        <div className="row-between" style={{ gap: 12, flexWrap: "wrap" }}>
          <div>
            <h2 className="section-title">
              <Zap size={16} /> Durable job queue
            </h2>
            <p className="small muted">
              Jobs are claimed atomically and retried with exponential backoff before they are parked as dead.
            </p>
          </div>
          <Badge tone={jobCount("dead") ? "danger" : "info"}>
            {jobCount("pending")} pending · {jobCount("running")} running · {jobCount("dead")} dead
          </Badge>
        </div>
        <div className="tiny muted" style={{ marginTop: 8 }}>
          {data.usage
            ? `${data.usage.used} of ${data.usage.limit} automation runs used this month.`
            : "Automation usage is not metered on this plan."}
        </div>
        {data.recentEvents.length ? (
          <div style={{ marginTop: 12 }}>
            {data.recentEvents.slice(0, 5).map((event) => (
              <div className="recent-activity" key={event.id}>
                <Badge tone="outline">{event.type}</Badge>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div className="tiny muted truncate">
                    {event.aggregateType} {event.aggregateId} · {formatDateTime(event.createdAt)}
                  </div>
                </div>
                <Badge tone={event.publishedAt ? "success" : "warning"}>
                  {event.publishedAt ? "dispatched" : "queued"}
                </Badge>
              </div>
            ))}
          </div>
        ) : null}
        {data.stuckDispatches.length ? (
          <div style={{ marginTop: 16 }}>
            <div className="strong">Stuck event dispatch</div>
            <p className="tiny muted">
              These fan-out jobs exhausted their retries, leaving their events unpublished. Retry to dispatch the
              stored event without touching the database.
            </p>
            {data.stuckDispatches.map((job) => (
              <div className="recent-activity" key={job.id} style={{ alignItems: "flex-start" }}>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div className="inline" style={{ gap: 8, flexWrap: "wrap" }}>
                    <Badge tone="danger">dead</Badge>
                    <span className="strong">Event dispatch</span>
                    <span className="tiny muted">{job.eventId ?? job.id}</span>
                  </div>
                  <div className="tiny muted" style={{ marginTop: 4 }}>
                    {job.attempts} of {job.maxAttempts} attempts
                    {job.lastError ? ` · ${job.lastError}` : ""}
                    {job.finishedAt ? ` · ${formatDateTime(job.finishedAt)}` : ""}
                  </div>
                </div>
                <Button
                  size="sm"
                  variant="ghost"
                  icon={<RefreshCw size={14} />}
                  loading={busyId === job.id}
                  aria-label={`Retry event dispatch ${job.eventId ?? job.id}`}
                  onClick={() => void retryStuckDispatch(job)}
                >
                  Retry
                </Button>
              </div>
            ))}
          </div>
        ) : null}
      </div>

      <div className="settings-card">
        <h2 className="section-title">Recent deliveries</h2>
        <p className="small muted">
          Every attempt is recorded. A failed delivery can be retried without duplicating the event.
        </p>
        <div style={{ marginTop: 12 }}>
          {data.deliveries.map((delivery) => (
            <div className="recent-activity" key={delivery.id} style={{ alignItems: "flex-start" }}>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div className="inline" style={{ gap: 8, flexWrap: "wrap" }}>
                  <Badge tone={statusTone(delivery.status)}>{delivery.status}</Badge>
                  <span className="strong">{delivery.eventType}</span>
                  <span className="tiny muted">{delivery.endpointName ?? "Deleted destination"}</span>
                </div>
                <div className="tiny muted" style={{ marginTop: 4 }}>
                  {delivery.attempts} attempt{delivery.attempts === 1 ? "" : "s"} ·{" "}
                  {delivery.responseStatus ? `HTTP ${delivery.responseStatus}` : "no response"} ·{" "}
                  {formatDateTime(delivery.deliveredAt ?? delivery.createdAt)}
                  {delivery.lastError ? ` · ${delivery.lastError}` : ""}
                </div>
              </div>
              {delivery.status !== "succeeded" ? (
                <Button
                  size="sm"
                  variant="ghost"
                  icon={<RefreshCw size={14} />}
                  loading={busyId === delivery.id}
                  onClick={() => void retryDelivery(delivery)}
                >
                  Retry
                </Button>
              ) : null}
            </div>
          ))}
          {!data.deliveries.length ? <div className="small muted">No deliveries yet.</div> : null}
        </div>
      </div>

      <div className="settings-card">
        <div className="row-between" style={{ gap: 12, flexWrap: "wrap" }}>
          <div>
            <h2 className="section-title">
              <CalendarDays size={16} /> Calendar feed
            </h2>
            <p className="small muted">
              Subscribe from Google Calendar, Outlook or Apple Calendar to see open tasks and upcoming deal close
              dates. The feed is read-only and revocable.
            </p>
          </div>
          {data.calendarFeed ? <Badge tone="success">Active</Badge> : <Badge tone="neutral">Not set up</Badge>}
        </div>
        {data.calendarFeed ? (
          <div className="tiny muted" style={{ marginTop: 8 }}>
            Token {data.calendarFeed.tokenPrefix}… · issued {formatDateTime(data.calendarFeed.createdAt)}
            {data.calendarFeed.lastAccessedAt
              ? ` · last read ${formatDateTime(data.calendarFeed.lastAccessedAt)}`
              : " · not read yet"}
          </div>
        ) : null}
        {calendarUrl ? (
          <div className="inline" style={{ gap: 8, marginTop: 10, flexWrap: "wrap" }}>
            <TextInput
              readOnly
              value={calendarUrl}
              aria-label="Calendar feed URL"
              style={{ flex: 1, minWidth: 260 }}
              onFocus={(event) => event.target.select()}
            />
            <Button variant="primary" icon={<Copy size={14} />} onClick={() => void copy(calendarUrl, "Feed URL")}>
              Copy
            </Button>
          </div>
        ) : null}
        <div className="inline" style={{ gap: 8, marginTop: 12, flexWrap: "wrap" }}>
          <Button
            variant={data.calendarFeed ? "outline" : "primary"}
            icon={<CalendarDays size={14} />}
            loading={calendarBusy}
            onClick={() => void issueCalendar()}
          >
            {data.calendarFeed ? "Rotate feed URL" : "Create feed URL"}
          </Button>
          {data.calendarFeed ? (
            <Button variant="ghost" icon={<Trash2 size={14} />} loading={calendarBusy} onClick={() => void revokeCalendar()}>
              Revoke
            </Button>
          ) : null}
        </div>
      </div>

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        title={`Delete ${deleteTarget?.name ?? "this destination"}?`}
        message="Pending and failed deliveries for this destination are removed. Other automation keeps running."
        confirmLabel="Delete destination"
        loading={deleting}
        onCancel={() => setDeleteTarget(null)}
        onConfirm={() => void removeEndpoint()}
      />
    </div>
  );
}
