import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import {
  ArrowRightLeft,
  CalendarDays,
  CheckCircle2,
  CircleDot,
  Clock,
  Mail,
  MessageSquare,
  Phone,
  Send,
  StickyNote,
  UserCheck,
} from "lucide-react";
import { api } from "../../lib/api";
import { formatDateTime, formatDate } from "../../lib/format";
import { isRichText, sanitizeHtml } from "../../lib/richText";
import { useToast } from "../../lib/toast";
import type { Activity } from "../../types";
import { Badge, Button, LoadingState } from "../ui";

const FILTERS = [
  { key: "all", label: "Activity" },
  { key: "note", label: "Notes" },
  { key: "email", label: "Emails" },
  { key: "call", label: "Calls" },
  { key: "task", label: "Tasks" },
  { key: "meeting", label: "Meetings" },
];

function iconFor(type: string) {
  switch (type) {
    case "email":
      return <Mail size={15} strokeWidth={1.75} />;
    case "call":
      return <Phone size={15} strokeWidth={1.75} />;
    case "meeting":
      return <CalendarDays size={15} strokeWidth={1.75} />;
    case "task":
    case "task_completion":
      return <CheckCircle2 size={15} strokeWidth={1.75} />;
    case "stage_change":
      return <ArrowRightLeft size={15} strokeWidth={1.75} />;
    case "lifecycle_change":
      return <UserCheck size={15} strokeWidth={1.75} />;
    default:
      return <StickyNote size={15} strokeWidth={1.75} />;
  }
}

function groupLabel(value: string): string {
  return new Intl.DateTimeFormat("en-US", { month: "long", year: "numeric", timeZone: "America/Los_Angeles" }).format(new Date(value));
}

function associationHref(type: string, id: string) {
  if (type === "contact") return `/contacts/${id}`;
  if (type === "company") return `/companies/${id}`;
  if (type === "deal") return `/deals/${id}`;
  if (type === "ticket") return `/tickets/${id}`;
  return "#";
}

export type UpcomingItem = { id: string; title: string; date: string; type: string; href?: string };

export function Timeline({
  activities,
  upcoming = [],
  loading,
  onChanged,
  emptyMessage = "No activity yet. Log a note, email, call, task or meeting to start the timeline.",
}: {
  activities: Activity[];
  upcoming?: UpcomingItem[];
  loading?: boolean;
  onChanged: () => void;
  emptyMessage?: string;
}) {
  const [filter, setFilter] = useState("all");
  const [search, setSearch] = useState("");
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [commenting, setCommenting] = useState<string | null>(null);
  const [comment, setComment] = useState("");
  const [sending, setSending] = useState(false);
  const toast = useToast();

  const filtered = useMemo(() => {
    const term = search.trim().toLowerCase();
    return activities.filter((activity) => {
      if (filter === "note" && activity.type !== "note") return false;
      if (filter === "email" && activity.type !== "email") return false;
      if (filter === "call" && activity.type !== "call") return false;
      if (filter === "meeting" && activity.type !== "meeting") return false;
      if (filter === "task" && !["task", "task_completion"].includes(activity.type)) return false;
      if (term) {
        const haystack = `${activity.title} ${activity.body ?? ""} ${activity.subject ?? ""}`.toLowerCase();
        if (!haystack.includes(term)) return false;
      }
      return true;
    });
  }, [activities, filter, search]);

  const now = Date.now();
  const futureActivities = activities.filter((activity) => new Date(activity.occurredAt).getTime() > now);
  const past = filtered.filter((activity) => new Date(activity.occurredAt).getTime() <= now).sort(
    (a, b) => new Date(b.occurredAt).getTime() - new Date(a.occurredAt).getTime(),
  );

  const groups = useMemo(() => {
    const map = new Map<string, Activity[]>();
    for (const activity of past) {
      const label = groupLabel(activity.occurredAt);
      const list = map.get(label) ?? [];
      list.push(activity);
      map.set(label, list);
    }
    return [...map.entries()];
  }, [past]);

  const addComment = async (activityId: string) => {
    if (!comment.trim()) return;
    setSending(true);
    try {
      await api.post(`/activities/${activityId}/comments`, { body: comment });
      setComment("");
      setCommenting(null);
      onChanged();
      toast.success("Comment added.");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not add the comment.");
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="timeline">
      <div className="timeline-toolbar">
        <div className="tabs" style={{ borderBottom: 0, flex: 1, overflowX: "auto" }}>
          {FILTERS.map((item) => (
            <button
              key={item.key}
              type="button"
              className={`tab ${filter === item.key ? "active" : ""}`}
              onClick={() => setFilter(item.key)}
              style={{ padding: "6px 8px", fontSize: 13 }}
            >
              {item.label}
            </button>
          ))}
        </div>
        <div className="search-strip" style={{ width: 220 }}>
          <input
            className="input"
            placeholder="Search timeline"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            aria-label="Search timeline"
            style={{ height: 32 }}
          />
        </div>
      </div>

      {loading ? (
        <LoadingState label="Loading activities" />
      ) : (
        <>
          {upcoming.length || futureActivities.length ? (
            <>
              <div className="timeline-group-label">Upcoming</div>
              {upcoming.map((item) => (
                <div key={item.id} className="timeline-item">
                  <div className="timeline-rail">
                    <span className="timeline-dot meeting">
                      <Clock size={15} strokeWidth={1.75} />
                    </span>
                  </div>
                  <div className="timeline-body">
                    <div className="row-between">
                      <div className="timeline-title">
                        {item.href ? <Link to={item.href}>{item.title}</Link> : item.title}
                      </div>
                      <span className="tiny muted">{formatDate(item.date)}</span>
                    </div>
                    <div className="timeline-meta">
                      {item.type === "task" ? "Upcoming task" : "Upcoming meeting"} · {formatDateTime(item.date)}
                    </div>
                  </div>
                </div>
              ))}
              {futureActivities.map((activity) => (
                <div key={activity.id} className="timeline-item">
                  <div className="timeline-rail">
                    <span className={`timeline-dot ${activity.type}`}>{iconFor(activity.type)}</span>
                  </div>
                  <div className="timeline-body">
                    <div className="row-between">
                      <div className="timeline-title">{activity.title}</div>
                      <span className="tiny muted">{formatDate(activity.occurredAt)}</span>
                    </div>
                    <div className="timeline-meta">
                      {activity.type} · {formatDateTime(activity.occurredAt)}
                    </div>
                  </div>
                </div>
              ))}
            </>
          ) : null}

          {groups.length === 0 && !upcoming.length ? (
            <div className="empty-state" style={{ padding: "40px 12px" }}>
              <h3>No activities yet</h3>
              <p>{emptyMessage}</p>
            </div>
          ) : null}

          {groups.map(([label, items]) => (
            <div key={label}>
              <div className="timeline-group-label">{label}</div>
              {items.map((activity) => {
                const isOpen = expanded.has(activity.id);
                const long = (activity.body ?? "").length > 260;
                const body = activity.body ?? "";
                return (
                  <div key={activity.id} className="timeline-item">
                    <div className="timeline-rail">
                      <span className={`timeline-dot ${activity.type}`}>{iconFor(activity.type)}</span>
                    </div>
                    <div className="timeline-body">
                      <div className="row-between" style={{ alignItems: "flex-start" }}>
                        <div className="timeline-title">
                          {activity.type === "email" && activity.direction ? (
                            <span className="inline" style={{ gap: 5 }}>
                              <Send size={12} style={{ color: "var(--muted)" }} />
                              {activity.title}
                            </span>
                          ) : (
                            activity.title
                          )}
                        </div>
                        <span className="tiny muted nowrap">{formatDateTime(activity.occurredAt)}</span>
                      </div>
                      <div className="timeline-meta">
                        {activity.ownerName ?? "Moonlight CRM"}
                        {activity.outcome ? ` · ${activity.outcome}` : ""}
                        {activity.duration ? ` · ${activity.duration} min` : ""}
                        {activity.type === "email" ? " · Logged, not delivered" : ""}
                      </div>
                      {body ? (
                        isRichText(body) ? (
                          <div
                            className={`timeline-text ${long && !isOpen ? "clamped" : ""}`}
                            dangerouslySetInnerHTML={{ __html: sanitizeHtml(body) }}
                          />
                        ) : (
                          <div className={`timeline-text ${long && !isOpen ? "clamped" : ""}`}>{body}</div>
                        )
                      ) : null}
                      {long ? (
                        <button
                          type="button"
                          className="timeline-expand"
                          onClick={() =>
                            setExpanded((current) => {
                              const next = new Set(current);
                              if (next.has(activity.id)) next.delete(activity.id);
                              else next.add(activity.id);
                              return next;
                            })
                          }
                        >
                          {isOpen ? "Show less" : "Show more"}
                        </button>
                      ) : null}
                      {activity.associationLabels?.length ? (
                        <div className="timeline-tags">
                          {activity.associationLabels.slice(0, 4).map((association) => (
                            <Link
                              key={`${association.recordType}-${association.recordId}`}
                              to={associationHref(association.recordType, association.recordId)}
                              className="badge badge-outline"
                              style={{ textDecoration: "none" }}
                            >
                              {association.recordType}: {association.label || association.recordId}
                            </Link>
                          ))}
                        </div>
                      ) : null}
                      {activity.comments?.length ? (
                        <div className="comment-list">
                          {activity.comments.map((item) => (
                            <div key={item.id} className="comment">
                              <span className="comment-author">{item.authorName}</span> · {formatDateTime(item.createdAt)}
                              <div>{item.body}</div>
                            </div>
                          ))}
                        </div>
                      ) : null}
                      {commenting === activity.id ? (
                        <div className="inline" style={{ gap: 6, marginTop: 8 }}>
                          <input
                            className="input"
                            style={{ height: 32 }}
                            value={comment}
                            autoFocus
                            placeholder="Add a comment"
                            onChange={(event) => setComment(event.target.value)}
                            onKeyDown={(event) => {
                              if (event.key === "Enter") void addComment(activity.id);
                            }}
                          />
                          <Button size="sm" variant="primary" loading={sending} onClick={() => void addComment(activity.id)}>
                            Post
                          </Button>
                          <Button size="sm" variant="ghost" onClick={() => setCommenting(null)}>
                            Cancel
                          </Button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          className="timeline-expand"
                          style={{ display: "inline-flex", alignItems: "center", gap: 4 }}
                          onClick={() => {
                            setCommenting(activity.id);
                            setComment("");
                          }}
                        >
                          <MessageSquare size={12} /> Comment
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          ))}
        </>
      )}
    </div>
  );
}

export function ActivityLegend() {
  return (
    <div className="inline wrap" style={{ gap: 6 }}>
      <Badge tone="outline">
        <CircleDot size={11} /> Emails are logged, never delivered
      </Badge>
    </div>
  );
}
