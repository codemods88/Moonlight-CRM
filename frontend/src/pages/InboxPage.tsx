import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import {
  ArrowLeft,
  AtSign,
  Bold,
  Building2,
  CheckCircle2,
  Clock,
  FileText,
  Handshake,
  Inbox,
  Italic,
  Lock,
  Mail,
  MessageSquare,
  PanelRight,
  Paperclip,
  Plus,
  Search,
  Send,
  Tags,
  UserCog,
  X,
} from "lucide-react";
import {
  Avatar,
  Badge,
  Button,
  Dropdown,
  ErrorState,
  Field,
  IconButton,
  LoadingState,
  Modal,
  Select,
  TextArea,
  TextInput,
  statusTone,
} from "../components/ui";
import { api, qs } from "../lib/api";
import { useAuth } from "../lib/auth";
import { useApi, useLocalStorage, useTitle } from "../lib/hooks";
import { useMeta } from "../lib/meta";
import { useToast } from "../lib/toast";
import { formatDate, formatDateTime, formatMoney, formatTime, fullName } from "../lib/format";
import { applyTokens } from "../lib/richText";
import type { Contact, Conversation, EmailTemplate, Message, OwnerRef, Ticket } from "../types";

const FOLDERS = [
  { key: "all", label: "All conversations", icon: <Inbox size={16} strokeWidth={1.75} /> },
  { key: "unread", label: "Unread", icon: <Mail size={16} strokeWidth={1.75} /> },
  { key: "mine", label: "Assigned to me", icon: <UserCog size={16} strokeWidth={1.75} /> },
  { key: "unassigned", label: "Unassigned", icon: <Clock size={16} strokeWidth={1.75} /> },
  { key: "open", label: "Open", icon: <MessageSquare size={16} strokeWidth={1.75} /> },
  { key: "closed", label: "Closed", icon: <CheckCircle2 size={16} strokeWidth={1.75} /> },
];

const CHANNELS = [
  { key: "email", label: "Email", icon: <Mail size={15} strokeWidth={1.75} /> },
  { key: "chat", label: "Chat", icon: <MessageSquare size={15} strokeWidth={1.75} /> },
  { key: "form", label: "Forms", icon: <FileText size={15} strokeWidth={1.75} /> },
];

type ConversationRow = Conversation & {
  assignee?: OwnerRef | null;
};

/** Renders the plain-text reply formatting (bold and italic markers) safely. */
function messageHtml(body: string): string {
  return body
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
    .replace(/(^|\s)_([^_]+)_(?=\s|$)/g, "$1<em>$2</em>")
    .replace(/\n/g, "<br />");
}

type ConversationListResponse = { conversations: ConversationRow[]; counts: Record<string, number> };
type MailboxOption = {
  id: string;
  name: string;
  email: string;
  isDefault: boolean;
  accessLevel?: "view" | "reply" | "manage";
};

type ConversationDetail = {
  conversation: ConversationRow & {
    contact: Contact & {
      primaryCompany?: { id: string; name: string; city?: string } | null;
      primaryDeal: { id: string; name: string; amount: number; stage: { name: string } }[];
      tickets: { ticket: { id: string; name: string; status: string } }[];
    };
    messages: Message[];
  };
};

export default function InboxPage() {
  useTitle("Inbox");
  const toast = useToast();
  const { user: currentUser } = useAuth();
  const navigate = useNavigate();
  const { meta } = useMeta();
  const [params, setParams] = useSearchParams();
  const folder = params.get("folder") ?? "all";
  const [search, setSearch] = useState("");
  const [sort, setSort] = useState("recent");
  const [mailboxFilter, setMailboxFilter] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [mobileMode, setMobileMode] = useState<"list" | "thread" | "details">("list");
  const [replyKind, setReplyKind] = useState<"email" | "comment">("email");
  const [reply, setReply] = useState("");
  const [sending, setSending] = useState(false);
  const [availability, setAvailability] = useLocalStorage<"available" | "away">("moonlight.inbox.availability", "available");
  const [ticketOpen, setTicketOpen] = useState(false);
  const [ticketForm, setTicketForm] = useState({ name: "", priority: "Medium", category: "General inquiry" });
  const [ticketSaving, setTicketSaving] = useState(false);
  const replyRef = useRef<HTMLTextAreaElement | null>(null);

  const availableMailboxes = useApi<{ mailboxes: MailboxOption[] }>("/mailboxes/available");
  const list = useApi<ConversationListResponse>(
    `/conversations${qs({ folder, q: search, sort, mailboxId: mailboxFilter || undefined })}`,
  );
  const detail = useApi<ConversationDetail>(selectedId ? `/conversations/${selectedId}` : null);
  const templates = useApi<{ templates: EmailTemplate[] }>("/templates");

  useEffect(() => {
    const requested = params.get("conversation");
    if (requested) {
      setSelectedId(requested);
      setMobileMode("thread");
    }
  }, [params]);

  useEffect(() => {
    const rows = list.data?.conversations ?? [];
    if (!rows.length) return;
    if (!selectedId || !rows.some((item) => item.id === selectedId)) {
      setSelectedId(rows[0].id);
    }
  }, [list.data, selectedId]);

  const conversation = detail.data?.conversation;
  const contact = conversation?.contact;
  const messages = conversation?.messages ?? [];

  useEffect(() => {
    const source = new EventSource("/api/events");
    const refresh = () => {
      list.reload();
      if (selectedId) detail.reload();
    };
    source.addEventListener("message", refresh);
    source.addEventListener("notification", refresh);
    return () => source.close();
  }, [list.reload, detail.reload, selectedId]);

  const selectConversation = (id: string) => {
    setSelectedId(id);
    setMobileMode("thread");
    setReply("");
    if (params.get("conversation")) {
      const nextParams = new URLSearchParams(params);
      nextParams.delete("conversation");
      setParams(nextParams, { replace: true });
    }
    const target = list.data?.conversations.find((item) => item.id === id);
    if (target?.unread) {
      api.post(`/conversations/${id}/read`, {}).then(() => list.reload()).catch(() => undefined);
    }
  };

  const setFolder = (next: string) => {
    const nextParams = new URLSearchParams(params);
    nextParams.set("folder", next);
    setParams(nextParams, { replace: true });
    setMobileMode("list");
  };

  const grouped = useMemo(() => {
    const groups: { label: string; messages: Message[] }[] = [];
    for (const message of messages) {
      const label = formatDate(message.createdAt);
      const existing = groups.find((group) => group.label === label);
      if (existing) existing.messages.push(message);
      else groups.push({ label, messages: [message] });
    }
    return groups;
  }, [messages]);

  const currentMailboxAccess = conversation?.mailbox
    ? currentUser?.role === "super_admin"
      ? "manage"
      : (availableMailboxes.data?.mailboxes.find((mailbox) => mailbox.id === conversation.mailbox?.id)?.accessLevel ??
          "view")
    : "manage";
  const canReply = Boolean(conversation) && currentMailboxAccess !== "view";
  const canManageConversation = Boolean(conversation) && currentMailboxAccess === "manage";

  const sendReply = async () => {
    if (!selectedId || !reply.trim()) return;
    setSending(true);
    try {
      const result = await api.post<{ queued?: boolean; email?: unknown }>(
        `/conversations/${selectedId}/messages`,
        { body: reply.trim(), kind: replyKind },
      );
      toast.success(
        replyKind === "comment"
          ? "Internal comment saved."
          : result.email
            ? result.queued
              ? "Reply queued in the Email outbox for approval."
              : "Reply sent through the mailbox."
            : "Reply logged to the timeline. No mailbox is configured.",
      );
      setReply("");
      detail.reload();
      list.reload();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not save the reply.");
    } finally {
      setSending(false);
    }
  };

  const patchConversation = async (payload: Record<string, unknown>, message: string) => {
    if (!selectedId) return;
    try {
      await api.patch(`/conversations/${selectedId}`, payload);
      toast.success(message);
      detail.reload();
      list.reload();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not update the conversation.");
    }
  };

  const insertText = (text: string) => {
    const element = replyRef.current;
    if (!element) {
      setReply((current) => `${current}${text}`);
      return;
    }
    const start = element.selectionStart ?? reply.length;
    const end = element.selectionEnd ?? reply.length;
    const next = `${reply.slice(0, start)}${text}${reply.slice(end)}`;
    setReply(next);
    requestAnimationFrame(() => {
      element.focus();
      element.setSelectionRange(start + text.length, start + text.length);
    });
  };

  const wrapSelection = (marker: string) => {
    const element = replyRef.current;
    const start = element?.selectionStart ?? reply.length;
    const end = element?.selectionEnd ?? reply.length;
    const selected = reply.slice(start, end) || "text";
    const next = `${reply.slice(0, start)}${marker}${selected}${marker}${reply.slice(end)}`;
    setReply(next);
    requestAnimationFrame(() => {
      element?.focus();
      element?.setSelectionRange(start + marker.length, start + marker.length + selected.length);
    });
  };

  const applyTemplate = (templateId: string) => {
    const template = templates.data?.templates.find((item) => item.id === templateId);
    if (!template) return;
    const body = applyTokens(template.body, {
      firstName: contact?.firstName,
      lastName: contact?.lastName,
      city: contact?.city,
      company: contact?.primaryCompany?.name,
    });
    setReply((current) => (current ? `${current}\n\n${body}` : body));
    setReplyKind("email");
  };

  const createTicket = async () => {
    if (!contact) return;
    setTicketSaving(true);
    try {
      const data = await api.post<{ record: Ticket }>("/tickets", {
        name: ticketForm.name,
        priority: ticketForm.priority,
        category: ticketForm.category,
        source: conversation?.channel === "email" ? "Email" : conversation?.channel === "chat" ? "Chat" : "Form",
        primaryContactId: contact.id,
        companyId: contact.companyId ?? contact.primaryCompany?.id ?? null,
        description: `Created from inbox conversation “${conversation?.subject ?? ""}”.`,
      });
      toast.success("Ticket created.");
      setTicketOpen(false);
      navigate(`/tickets/${data.record.id}`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not create the ticket.");
    } finally {
      setTicketSaving(false);
    }
  };

  return (
    <div className={`inbox-shell mobile-${mobileMode}`}>
      <style>{`
        .inbox-mobile-back { display: none; }
        @media (max-width: 760px) {
          .inbox-col.folders { display: none; }
          .inbox-mobile-back { display: inline-flex !important; }
        }
      `}</style>

      <aside className="inbox-col folders">
        <div className="inbox-col-header">
          <span className="panel-title">Inbox</span>
          <Badge tone="outline">{list.data ? `${list.data.counts.all ?? 0} total` : "…"}</Badge>
        </div>
        <div className="inbox-scroll">
          <div className="folder-list">
            {FOLDERS.map((item) => (
              <button
                key={item.key}
                type="button"
                className={`folder-item ${folder === item.key ? "active" : ""}`}
                onClick={() => setFolder(item.key)}
                style={{ minHeight: 40 }}
              >
                {item.icon}
                <span style={{ flex: 1 }}>{item.label}</span>
                <span className="folder-count">{list.data?.counts[item.key] ?? ""}</span>
              </button>
            ))}
          </div>
          <div className="divider" />
          <div style={{ padding: "10px 14px" }}>
            <div className="field-label" style={{ marginBottom: 6 }}>
              Availability
            </div>
            <div className="inline" style={{ gap: 8 }}>
              <span className="availability-dot" style={{ background: availability === "available" ? "var(--success)" : "var(--warning)" }} />
              <Select
                value={availability}
                onChange={(event) => setAvailability(event.target.value as "available" | "away")}
                style={{ height: 32 }}
                aria-label="Availability"
              >
                <option value="available">Available</option>
                <option value="away">Away</option>
              </Select>
            </div>
          </div>
          <div className="divider" />
          <div style={{ padding: "10px 14px" }}>
            <div className="field-label" style={{ marginBottom: 6 }}>
              Channels
            </div>
            {CHANNELS.map((channel) => (
              <div key={channel.key} className="inline small" style={{ gap: 8, padding: "3px 0", color: "var(--body)" }}>
                {channel.icon}
                {channel.label}
              </div>
            ))}
          </div>
          <div className="divider" />
          <div style={{ padding: 10 }}>
            <Link to="/settings" className="btn btn-outline btn-sm btn-block">
              Inbox settings
            </Link>
          </div>
        </div>
      </aside>

      <section className="inbox-col list">
        <div className="inbox-col-header">
          <span className="panel-title">Conversations</span>
          <span className="tiny muted">{list.data ? `${list.data.conversations.length} shown` : ""}</span>
        </div>
        <div style={{ padding: "10px 12px", display: "flex", gap: 8, flexDirection: "column" }}>
          <div className="search-strip">
            <Search size={15} className="search-strip-icon" style={{ top: 10 }} strokeWidth={1.75} />
            <input
              className="input"
              placeholder="Search conversations"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              aria-label="Search conversations"
              style={{ height: 36, paddingLeft: 32 }}
            />
          </div>
          <div className="row-between" style={{ gap: 8 }}>
            <Button size="sm" variant="ghost" onClick={() => setFolder("all")} style={{ paddingLeft: 0 }}>
              All inboxes
            </Button>
            <Select value={sort} onChange={(event) => setSort(event.target.value)} style={{ width: 130, height: 30, fontSize: 12 }} aria-label="Sort conversations">
              <option value="recent">Newest first</option>
              <option value="oldest">Oldest first</option>
            </Select>
          </div>
          {availableMailboxes.data?.mailboxes.length ? (
            <Select
              value={mailboxFilter}
              onChange={(event) => {
                setMailboxFilter(event.target.value);
                setSelectedId(null);
              }}
              style={{ height: 30, fontSize: 12 }}
              aria-label="Filter by mailbox"
            >
              <option value="">All mailboxes</option>
              {availableMailboxes.data.mailboxes.map((mailbox) => (
                <option key={mailbox.id} value={mailbox.id}>
                  {mailbox.name} ({mailbox.email})
                </option>
              ))}
            </Select>
          ) : null}
        </div>
        <div className="inbox-scroll">
          {list.error ? (
            <ErrorState message={list.error} onRetry={list.reload} />
          ) : list.loading && !list.data ? (
            <LoadingState label="Loading conversations" />
          ) : !list.data?.conversations.length ? (
            <div className="empty-state" style={{ padding: 24 }}>
              <h3>No conversations</h3>
              <p>Try another folder or search term.</p>
            </div>
          ) : (
            list.data.conversations.map((item) => (
              <div
                key={item.id}
                className={`conversation-item ${item.id === selectedId ? "active" : ""} ${item.unread ? "unread" : ""}`}
                onClick={() => selectConversation(item.id)}
                role="button"
                tabIndex={0}
                onKeyDown={(event) => {
                  if (event.key === "Enter") selectConversation(item.id);
                }}
                style={{ minHeight: 56 }}
              >
                <Avatar name={fullName(item.contact)} size={32} />
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div className="row-between">
                    <span className="conversation-subject truncate">{item.subject}</span>
                    <span className="tiny muted nowrap">{formatTime(item.lastMessageAt)}</span>
                  </div>
                  <div className="tiny muted truncate">
                    {fullName(item.contact)} · {item.channel}
                  </div>
                  <div className="conversation-preview">{item.previewDirection === "outbound" ? "You: " : ""}{item.preview}</div>
                  <div className="conversation-meta">
                    {item.unread ? <Badge tone="info">Unread</Badge> : null}
                    <Badge tone={item.status === "closed" ? "neutral" : "success"}>{item.status === "closed" ? "Closed" : "Open"}</Badge>
                    {item.mailbox ? <Badge tone="outline">{item.mailbox.email}</Badge> : null}
                    {item.assignee ? <span className="truncate">{item.assignee.name}</span> : <span>Unassigned</span>}
                  </div>
                </div>
              </div>
            ))
          )}
        </div>
      </section>

      <section className="inbox-col thread">
        {!selectedId ? (
          <div className="inbox-empty">Select a conversation to view the thread.</div>
        ) : detail.error ? (
          <ErrorState message={detail.error} onRetry={detail.reload} />
        ) : detail.loading && !detail.data ? (
          <LoadingState label="Loading conversation" />
        ) : conversation ? (
          <div className="thread">
            <div className="thread-header">
              <button
                type="button"
                className="icon-btn inbox-mobile-back"
                onClick={() => setMobileMode("list")}
                aria-label="Back to conversations"
              >
                <ArrowLeft size={18} />
              </button>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div className="strong truncate">{conversation.subject}</div>
                <div className="tiny muted">
                  {fullName(conversation.contact)} · {conversation.channel} · {formatDateTime(conversation.lastMessageAt)}
                  {conversation.mailbox ? ` · ${conversation.mailbox.email}` : ""}
                </div>
              </div>
              <Badge tone={conversation.status === "closed" ? "neutral" : "success"}>
                {conversation.status === "closed" ? "Closed" : "Open"}
              </Badge>
              <Select
                value={conversation.assignee?.id ?? ""}
                onChange={(event) => void patchConversation({ assigneeId: event.target.value || null }, "Conversation assigned.")}
                style={{ width: 150, height: 32, fontSize: 12 }}
                aria-label="Assign conversation"
                disabled={!canManageConversation}
                title={canManageConversation ? undefined : "You need manage access to assign this conversation."}
              >
                <option value="">Unassigned</option>
                {meta.users.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.name}
                  </option>
                ))}
              </Select>
              <Button
                size="sm"
                variant="outline"
                onClick={() =>
                  void patchConversation(
                    { status: conversation.status === "closed" ? "open" : "closed" },
                    conversation.status === "closed" ? "Conversation reopened." : "Conversation closed.",
                  )
                }
              >
                {conversation.status === "closed" ? "Reopen" : "Close"}
              </Button>
              <Dropdown
                width={230}
                trigger={(_open, toggle) => (
                  <IconButton label="More conversation actions" onClick={toggle}>
                    <PanelRight size={17} strokeWidth={1.75} />
                  </IconButton>
                )}
              >
                {(close) => (
                  <>
                    <button
                      type="button"
                      className="menu-item"
                      onClick={() => {
                        void patchConversation({ unread: true }, "Marked as unread.");
                        close();
                      }}
                    >
                      <Mail size={15} /> Mark as unread
                    </button>
                    <button
                      type="button"
                      className="menu-item"
                      onClick={() => {
                        close();
                        setTicketOpen(true);
                      }}
                    >
                      <Tags size={15} /> Create ticket
                    </button>
                    <button
                      type="button"
                      className="menu-item"
                      onClick={() => {
                        setMobileMode("details");
                        close();
                      }}
                    >
                      <Building2 size={15} /> Contact details
                    </button>
                    {contact ? (
                      <Link to={`/contacts/${contact.id}`} className="menu-item" onClick={close}>
                        <UserCog size={15} /> Open contact record
                      </Link>
                    ) : null}
                  </>
                )}
              </Dropdown>
            </div>

            <div className="thread-messages">
              {grouped.map((group) => (
                <div key={group.label} className="stack gap-12">
                  <div className="date-divider">{group.label}</div>
                  {group.messages.map((message) => (
                    <div
                      key={message.id}
                      className={`message ${message.kind === "comment" ? "internal" : message.direction}`}
                    >
                      <div className="message-meta">
                        {message.kind === "comment" ? <Lock size={11} style={{ display: "inline", marginRight: 4 }} /> : null}
                        {message.authorName} · {formatDateTime(message.createdAt)}
                        {message.kind === "comment" ? " · Internal comment" : ""}
                      </div>
                      <div
                        className="message-body"
                        dangerouslySetInnerHTML={{ __html: messageHtml(message.body) }}
                      />
                      {message.attachments?.length ? (
                        <div className="stack gap-4" style={{ marginTop: 6 }}>
                          {message.attachments.map((attachment) => (
                            <a
                              key={attachment.id}
                              href={`/api/mailboxes/attachments/${attachment.id}`}
                              className="tiny"
                              style={{ display: "inline-flex", alignItems: "center", gap: 4 }}
                            >
                              <Paperclip size={12} /> {attachment.filename} ({Math.max(1, Math.round(attachment.size / 1024))} KB)
                            </a>
                          ))}
                        </div>
                      ) : null}
                    </div>
                  ))}
                </div>
              ))}
              {!messages.length ? <div className="small muted">No messages in this conversation yet.</div> : null}
            </div>

            {conversation.mailbox && currentMailboxAccess === "view" ? (
              <div className="danger-box" style={{ margin: 12 }}>
                You have view-only access to {conversation.mailbox.email}. Ask a Super Admin for reply access to respond.
              </div>
            ) : null}
            <div className="thread-composer">
              <div className="row-between wrap" style={{ gap: 8 }}>
                <div className="inline" style={{ gap: 4 }}>
                  <Button size="sm" variant={replyKind === "email" ? "primary" : "ghost"} onClick={() => setReplyKind("email")}>
                    Email reply
                  </Button>
                  <Button size="sm" variant={replyKind === "comment" ? "primary" : "ghost"} onClick={() => setReplyKind("comment")}>
                    Internal comment
                  </Button>
                </div>
                <div className="inline" style={{ gap: 2 }}>
                  <IconButton label="Bold" onClick={() => wrapSelection("**")}>
                    <Bold size={14} />
                  </IconButton>
                  <IconButton label="Italic" onClick={() => wrapSelection("_")}>
                    <Italic size={14} />
                  </IconButton>
                  <Dropdown
                    width={210}
                    trigger={(_open, toggle) => (
                      <IconButton label="Insert a mention" onClick={toggle}>
                        <AtSign size={14} />
                      </IconButton>
                    )}
                  >
                    {(close) => (
                      <>
                        <div className="menu-label">Mention a teammate</div>
                        {meta.users.map((teammate) => (
                          <button
                            key={teammate.id}
                            type="button"
                            className="menu-item"
                            onClick={() => {
                              insertText(`@${teammate.name} `);
                              close();
                            }}
                          >
                            <Avatar name={teammate.name} size={22} /> {teammate.name}
                          </button>
                        ))}
                      </>
                    )}
                  </Dropdown>
                  <Select
                    defaultValue=""
                    onChange={(event) => {
                      applyTemplate(event.target.value);
                      event.target.value = "";
                    }}
                    style={{ width: 150, height: 30, fontSize: 12 }}
                    aria-label="Insert template"
                  >
                    <option value="">Templates</option>
                    {(templates.data?.templates ?? []).map((template) => (
                      <option key={template.id} value={template.id}>
                        {template.name}
                      </option>
                    ))}
                  </Select>
                </div>
              </div>
              <textarea
                ref={replyRef}
                className="textarea"
                value={reply}
                onChange={(event) => setReply(event.target.value)}
                placeholder={replyKind === "comment" ? "Add an internal note for the team…" : "Write a reply…"}
                style={{ minHeight: 70 }}
                aria-label="Reply body"
                readOnly={!canReply}
              />
              <div className="row-between wrap" style={{ gap: 8 }}>
                <span className="tiny muted">
                  <Lock size={11} style={{ display: "inline", marginRight: 4 }} />
                  {replyKind === "comment"
                    ? "Internal comments stay inside this workspace."
                    : conversation?.mailbox
                      ? `Replies send through ${conversation.mailbox.email} (or queue for approval).`
                      : "No mailbox is configured; replies are logged to the timeline only."}
                </span>
                <Button
                  variant="primary"
                  size="sm"
                  icon={<Send size={14} />}
                  loading={sending}
                  disabled={!reply.trim() || !canReply}
                  onClick={() => void sendReply()}
                >
                  {replyKind === "comment" ? "Save comment" : conversation?.mailbox ? "Send reply" : "Log reply"}
                </Button>
              </div>
            </div>
          </div>
        ) : (
          <div className="inbox-empty">That conversation could not be loaded.</div>
        )}
      </section>

      <aside className="inbox-col details">
        <div className="inbox-col-header">
          <span className="panel-title">Contact details</span>
          <span className="inline" style={{ gap: 2 }}>
            <IconButton label="Open contact details full screen" onClick={() => setMobileMode("details")}>
              <PanelRight size={16} />
            </IconButton>
            <IconButton label="Back to conversation" onClick={() => setMobileMode("thread")}>
              <X size={16} />
            </IconButton>
          </span>
        </div>
        <div className="inbox-scroll">
          {contact ? (
            <div className="contact-card">
              <div className="contact-card-header">
                <Avatar name={fullName(contact)} size={40} />
                <div style={{ minWidth: 0 }}>
                  <div className="strong truncate">{fullName(contact)}</div>
                  <div className="tiny muted truncate">{contact.email}</div>
                </div>
              </div>
              <div className="inline wrap" style={{ gap: 4, marginBottom: 12 }}>
                <Badge tone="info">{contact.lifecycleStage}</Badge>
                <Badge tone={statusTone(contact.leadStatus)}>{contact.leadStatus}</Badge>
              </div>
              <Link to={`/contacts/${contact.id}`} className="btn btn-outline btn-sm btn-block" style={{ marginBottom: 14 }}>
                Open contact record
              </Link>
              <div className="contact-prop">
                <span className="contact-prop-label">Phone</span>
                <span className="contact-prop-value">{contact.phone ?? "--"}</span>
              </div>
              <div className="contact-prop">
                <span className="contact-prop-label">City</span>
                <span className="contact-prop-value">
                  {contact.city}, {contact.state}
                </span>
              </div>
              <div className="contact-prop">
                <span className="contact-prop-label">Job title</span>
                <span className="contact-prop-value">{contact.title ?? "--"}</span>
              </div>
              <div className="divider" style={{ margin: "12px 0" }} />
              <div className="about-heading" style={{ marginBottom: 6 }}>
                Company
              </div>
              {contact.primaryCompany ? (
                <Link to={`/companies/${contact.primaryCompany.id}`} className="assoc-item">
                  <span className="assoc-icon">
                    <Building2 size={14} />
                  </span>
                  <span>{contact.primaryCompany.name}</span>
                </Link>
              ) : (
                <p className="small muted">No company associated.</p>
              )}
              <div className="about-heading" style={{ margin: "14px 0 6px" }}>
                Deals
              </div>
              {contact.primaryDeal.length ? (
                <div className="assoc-list">
                  {contact.primaryDeal.map((deal) => (
                    <Link key={deal.id} to={`/deals/${deal.id}`} className="assoc-item">
                      <span className="assoc-icon">
                        <Handshake size={14} />
                      </span>
                      <span style={{ minWidth: 0 }}>
                        <span className="truncate" style={{ display: "block" }}>
                          {deal.name}
                        </span>
                        <span className="tiny muted">
                          {deal.stage.name} · {formatMoney(deal.amount)}
                        </span>
                      </span>
                    </Link>
                  ))}
                </div>
              ) : (
                <p className="small muted">No deals associated.</p>
              )}
              <div className="about-heading" style={{ margin: "14px 0 6px" }}>
                Tickets
              </div>
              {contact.tickets.length ? (
                <div className="assoc-list">
                  {contact.tickets.map((row) => (
                    <Link key={row.ticket.id} to={`/tickets/${row.ticket.id}`} className="assoc-item">
                      <span className="assoc-icon">
                        <Tags size={14} />
                      </span>
                      <span style={{ minWidth: 0 }}>
                        <span className="truncate" style={{ display: "block" }}>
                          {row.ticket.name}
                        </span>
                        <span className="tiny muted">{row.ticket.status}</span>
                      </span>
                    </Link>
                  ))}
                </div>
              ) : (
                <p className="small muted">No tickets associated.</p>
              )}
              <Button
                variant="primary"
                size="sm"
                icon={<Plus size={14} />}
                style={{ marginTop: 14, width: "100%" }}
                onClick={() => setTicketOpen(true)}
              >
                Create ticket
              </Button>
            </div>
          ) : (
            <div className="empty-state" style={{ padding: 24 }}>
              <h3>No contact selected</h3>
              <p>Choose a conversation to see the contact card.</p>
            </div>
          )}
        </div>
      </aside>

      <Modal
        open={ticketOpen}
        title="Create ticket"
        onClose={() => setTicketOpen(false)}
        footer={
          <>
            <Button variant="outline" onClick={() => setTicketOpen(false)}>
              Cancel
            </Button>
            <Button variant="primary" loading={ticketSaving} disabled={!ticketForm.name.trim()} onClick={() => void createTicket()}>
              Create ticket
            </Button>
          </>
        }
      >
        <div className="form-stack">
          <div className="small muted">
            {contact ? `For ${fullName(contact)}` : "Choose a conversation first."}
          </div>
          <Field label="Ticket name" required>
            <TextInput value={ticketForm.name} onChange={(event) => setTicketForm({ ...ticketForm, name: event.target.value })} autoFocus />
          </Field>
          <div className="form-grid">
            <Field label="Priority">
              <Select value={ticketForm.priority} onChange={(event) => setTicketForm({ ...ticketForm, priority: event.target.value })}>
                {meta.priorities.map((priority) => (
                  <option key={priority} value={priority}>
                    {priority}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Category">
              <Select value={ticketForm.category} onChange={(event) => setTicketForm({ ...ticketForm, category: event.target.value })}>
                {["Product issue", "Billing issue", "Feature request", "General inquiry"].map((category) => (
                  <option key={category} value={category}>
                    {category}
                  </option>
                ))}
              </Select>
            </Field>
          </div>
          <div className="info-box">The ticket is saved to the support pipeline with this contact and company attached.</div>
    </div>
      </Modal>
    </div>
  );
}
