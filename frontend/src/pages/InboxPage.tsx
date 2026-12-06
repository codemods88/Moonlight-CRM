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
  GitMerge,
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
  TextInput,
  statusTone,
} from "../components/ui";
import EmailHtml from "../components/email/EmailHtml";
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
  legalHold?: boolean;
};

/** Renders the plain-text reply formatting (bold and italic markers) safely. */
function parseAddresses(value?: string | null): string[] {
  if (!value) return [];
  try {
    const parsed = JSON.parse(value) as unknown;
    return Array.isArray(parsed) ? parsed.map((entry) => String(entry)).filter(Boolean) : [];
  } catch {
    return [];
  }
}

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

type PendingSend =
  | { mode: "comment"; conversationId: string; body: string }
  | {
      mode: "reply";
      conversationId: string;
      body: string;
      htmlBody?: string;
      cc?: string;
      bcc?: string;
      fromEmail?: string;
      scheduledAt?: string;
      attachmentIds: string[];
    }
  | {
      mode: "forward";
      conversationId: string;
      mailboxId: string;
      toEmail: string;
      subject: string;
      body: string;
      fromEmail?: string;
      scheduledAt?: string;
      attachmentIds: string[];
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
  const [replyHtml, setReplyHtml] = useState(false);
  const [replyFiles, setReplyFiles] = useState<{ id: string; filename: string; size: number }[]>([]);
  const [replyFrom, setReplyFrom] = useState("");
  const [replyCc, setReplyCc] = useState("");
  const [replyBcc, setReplyBcc] = useState("");
  const [showCcBcc, setShowCcBcc] = useState(false);
  const [forwardTo, setForwardTo] = useState("");
  const [replySubject, setReplySubject] = useState<string | null>(null);
  const [scheduledAt, setScheduledAt] = useState("");
  const [draftStatus, setDraftStatus] = useState<"idle" | "saving" | "saved" | "error">("idle");
  const [pendingSend, setPendingSend] = useState<PendingSend | null>(null);
  const [undoSeconds, setUndoSeconds] = useState(0);
  const [plainTextMessages, setPlainTextMessages] = useState<string[]>([]);
  const [uploading, setUploading] = useState(false);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const [availability, setAvailability] = useLocalStorage<"available" | "away">("moonlight.inbox.availability", "available");
  const [ticketOpen, setTicketOpen] = useState(false);
  const [ticketForm, setTicketForm] = useState({ name: "", priority: "Medium", category: "General inquiry" });
  const [ticketSaving, setTicketSaving] = useState(false);
  const [mergeOpen, setMergeOpen] = useState(false);
  const [mergeTargetId, setMergeTargetId] = useState("");
  const [merging, setMerging] = useState(false);
  const replyRef = useRef<HTMLTextAreaElement | null>(null);
  const draftIdRef = useRef<string | null>(null);
  const composerEpochRef = useRef(0);
  const pendingSendRef = useRef<PendingSend | null>(null);

  const availableMailboxes = useApi<{ mailboxes: MailboxOption[] }>("/mailboxes/available");
  const list = useApi<ConversationListResponse>(
    `/conversations${qs({ folder, q: search, sort, mailboxId: mailboxFilter || undefined })}`,
  );
  const detail = useApi<ConversationDetail>(selectedId ? `/conversations/${selectedId}` : null);
  const templates = useApi<{ templates: EmailTemplate[] }>("/templates");
  const mergeOptions = useApi<ConversationListResponse>(
    mergeOpen && detail.data?.conversation.mailbox
      ? `/conversations?mailboxId=${detail.data.conversation.mailbox.id}&sort=recent`
      : null,
  );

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
    // A pending undo send belongs to the thread it was started from.
    composerEpochRef.current += 1;
    draftIdRef.current = null;
    pendingSendRef.current = null;
    setPendingSend(null);
    setUndoSeconds(0);
    setDraftStatus("idle");
    setForwardTo("");
    setReplySubject(null);
    setScheduledAt("");
  }, [selectedId]);

  useEffect(
    () => () => {
      // Navigating away cancels the undo window without calling the API.
      pendingSendRef.current = null;
    },
    [],
  );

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
    setReplyFiles([]);
    setReplyHtml(false);
    setReplyCc("");
    setReplyBcc("");
    setForwardTo("");
    setReplySubject(null);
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

  const uploadFiles = async (files: FileList | null) => {
    if (!files?.length) return;
    setUploading(true);
    try {
      for (const file of Array.from(files)) {
        const form = new FormData();
        form.append("file", file);
        const response = await fetch("/api/outbox/attachments", {
          method: "POST",
          body: form,
          credentials: "same-origin",
          headers: { "X-Moonlight-CSRF": "1" },
        });
        const payload = (await response.json().catch(() => ({}))) as {
          attachment?: { id: string; filename: string; size: number };
          error?: string;
        };
        if (!response.ok || !payload.attachment) {
          throw new Error(payload.error ?? "Could not attach that file.");
        }
        setReplyFiles((current) => [...current, payload.attachment as { id: string; filename: string; size: number }].slice(0, 10));
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not attach that file.");
    } finally {
      setUploading(false);
      if (fileRef.current) fileRef.current.value = "";
    }
  };

  const openAttachment = async (attachmentId: string) => {
    try {
      const result = await api.get<{ url: string }>(`/mailboxes/attachments/${attachmentId}/link`);
      window.location.href = result.url;
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not open that attachment.");
    }
  };

  const startReply = () => {
    setReplyKind("email");
    setReplySubject(null);
    setForwardTo("");
    setScheduledAt("");
  };

  const startComment = () => {
    setReplyKind("comment");
    setReplySubject(null);
    setForwardTo("");
    setScheduledAt("");
  };

  const startForward = (message: Message) => {
    if (!conversation?.mailbox) return;
    setReplyKind("email");
    setReplySubject(`Fwd: ${message.subject || conversation.subject}`);
    setForwardTo("");
    setScheduledAt("");
    setReplyCc("");
    setReplyBcc("");
    setShowCcBcc(false);
    setReplyHtml(false);
    composerEpochRef.current += 1;
    draftIdRef.current = null;
    setDraftStatus("idle");
    const from = message.fromEmail ? `${message.authorName} <${message.fromEmail}>` : message.authorName;
    const quote = [
      "---------- Forwarded message ----------",
      `From: ${from}`,
      `Date: ${formatDateTime(message.createdAt)}`,
      `Subject: ${message.subject ?? conversation.subject}`,
      `To: ${message.toEmail ?? ""}`,
      "",
      message.body,
    ].join("\n");
    setReply(quote);
    window.setTimeout(() => replyRef.current?.focus(), 0);
  };

  const startReplyAll = () => {
    setReplyKind("email");
    setReplySubject(null);
    setForwardTo("");
    setScheduledAt("");
    const lastInbound = [...messages].reverse().find((message) => message.direction === "inbound");
    const own = new Set(
      [contact?.email, conversation?.mailbox?.email, currentUser?.email]
        .filter(Boolean)
        .map((value) => String(value).toLowerCase()),
    );
    const addresses = parseAddresses(lastInbound?.ccEmails);
    const sender = lastInbound?.fromEmail?.toLowerCase();
    if (sender && !own.has(sender)) addresses.push(sender);
    setReplyCc([...new Set(addresses)].filter((address) => !own.has(address.toLowerCase())).join(", "));
    setShowCcBcc(true);
  };

  const clearComposer = () => {
    setReply("");
    setReplyFiles([]);
    setReplyHtml(false);
    setReplyCc("");
    setReplyBcc("");
    setForwardTo("");
    setReplySubject(null);
    setScheduledAt("");
    setDraftStatus("idle");
  };

  const discardDraft = async () => {
    const id = draftIdRef.current;
    composerEpochRef.current += 1;
    draftIdRef.current = null;
    if (id) await api.patch(`/outbox/${id}`, { status: "discarded" }).catch(() => undefined);
  };

  /** Creates one draft, then keeps updating that row as the composer changes. */
  const persistDraft = async (): Promise<string | null> => {
    if (!selectedId || !conversation?.mailbox || !reply.trim()) return null;
    const forwarding = replySubject !== null;
    const payload = {
      mailboxId: conversation.mailbox.id,
      conversationId: selectedId,
      toEmail: forwarding ? forwardTo.trim() : contact?.email ?? "",
      subject: replySubject ?? (/^re:/i.test(conversation.subject) ? conversation.subject : `Re: ${conversation.subject}`),
      body: reply.trim(),
      htmlBody: replyHtml ? reply.trim() : null,
      ccEmails: replyCc.trim() || null,
      bccEmails: replyBcc.trim() || null,
      fromEmail: replyFrom || null,
      attachmentIds: replyFiles.map((file) => file.id),
    };
    const existingId = draftIdRef.current;
    if (existingId) {
      await api.patch(`/outbox/${existingId}`, payload);
      return existingId;
    }
    const result = await api.post<{ email: { id: string } }>("/outbox", {
      ...payload,
      status: "draft",
    });
    draftIdRef.current = result.email.id;
    return result.email.id;
  };

  const performSend = async (payload: PendingSend) => {
    setSending(true);
    try {
      if (payload.mode === "forward") {
        const result = await api.post<{ email?: { status?: string; error?: string }; scheduled?: boolean }>("/outbox", {
          mailboxId: payload.mailboxId,
          conversationId: payload.conversationId,
          toEmail: payload.toEmail,
          subject: payload.subject,
          body: payload.body,
          fromEmail: payload.fromEmail || null,
          attachmentIds: payload.attachmentIds,
          ...(payload.scheduledAt ? { scheduledAt: payload.scheduledAt } : {}),
        });
        if (result.email?.status === "failed") {
          throw new Error(result.email.error ?? "The message could not be forwarded.");
        }
        toast.success(
          result.scheduled
            ? "Forward scheduled in the Email outbox."
            : result.email?.status === "sent"
              ? "Message forwarded."
              : "Forward queued in the Email outbox.",
        );
      } else if (payload.mode === "reply" && payload.scheduledAt) {
        if (!conversation?.mailbox || !contact?.email) throw new Error("This thread has no mailbox recipient.");
        const result = await api.post<{ email?: { status?: string; error?: string }; scheduled?: boolean }>("/outbox", {
          mailboxId: conversation.mailbox.id,
          conversationId: payload.conversationId,
          toEmail: contact.email,
          subject: /^re:/i.test(conversation.subject) ? conversation.subject : `Re: ${conversation.subject}`,
          body: payload.body,
          htmlBody: payload.htmlBody ?? null,
          ccEmails: payload.cc ?? null,
          bccEmails: payload.bcc ?? null,
          fromEmail: payload.fromEmail || null,
          attachmentIds: payload.attachmentIds,
          scheduledAt: payload.scheduledAt,
        });
        if (result.email?.status === "failed") {
          throw new Error(result.email.error ?? "The reply could not be scheduled.");
        }
        toast.success("Reply scheduled in the Email outbox.");
      } else {
        const result = await api.post<{ queued?: boolean; email?: unknown }>(
          `/conversations/${payload.conversationId}/messages`,
          {
            body: payload.body,
            kind: payload.mode,
            ...(payload.mode === "reply" && payload.htmlBody ? { htmlBody: payload.htmlBody } : {}),
            ...(payload.mode === "reply" && payload.cc ? { cc: payload.cc } : {}),
            ...(payload.mode === "reply" && payload.bcc ? { bcc: payload.bcc } : {}),
            ...(payload.mode === "reply" && payload.attachmentIds.length
              ? { attachmentIds: payload.attachmentIds }
              : {}),
            ...(payload.mode === "reply" && payload.fromEmail ? { fromEmail: payload.fromEmail } : {}),
          },
        );
        toast.success(
          payload.mode === "comment"
            ? "Internal comment saved."
            : result.email
              ? result.queued
                ? "Reply queued in the Email outbox for approval."
                : "Reply sent through the mailbox."
              : "Reply logged to the timeline. No mailbox is configured.",
        );
      }
      if (payload.mode !== "comment") await discardDraft();
      clearComposer();
      detail.reload();
      list.reload();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not save the reply.");
    } finally {
      setSending(false);
    }
  };

  const startUndoSend = (payload: PendingSend) => {
    if (pendingSendRef.current) return;
    pendingSendRef.current = payload;
    setPendingSend(payload);
    setUndoSeconds(5);
  };

  const cancelUndoSend = () => {
    pendingSendRef.current = null;
    setPendingSend(null);
    setUndoSeconds(0);
  };

  const handleSend = () => {
    if (!selectedId || !reply.trim() || sending || pendingSend) return;
    if (replyKind === "comment") {
      void performSend({ mode: "comment", conversationId: selectedId, body: reply.trim() });
      return;
    }
    const scheduledIso = scheduledAt ? new Date(scheduledAt).toISOString() : undefined;
    if (scheduledIso && new Date(scheduledIso).getTime() <= Date.now()) {
      toast.error("Schedule a time in the future.");
      return;
    }
    if (replySubject !== null) {
      if (!conversation?.mailbox || !forwardTo.trim()) return;
      if (scheduledIso) {
        void performSend({
          mode: "forward",
          conversationId: selectedId,
          mailboxId: conversation.mailbox.id,
          toEmail: forwardTo.trim(),
          subject: replySubject,
          body: reply.trim(),
          fromEmail: replyFrom || undefined,
          scheduledAt: scheduledIso,
          attachmentIds: replyFiles.map((file) => file.id),
        });
        return;
      }
      startUndoSend({
        mode: "forward",
        conversationId: selectedId,
        mailboxId: conversation.mailbox.id,
        toEmail: forwardTo.trim(),
        subject: replySubject,
        body: reply.trim(),
        fromEmail: replyFrom || undefined,
        attachmentIds: replyFiles.map((file) => file.id),
      });
      return;
    }
    if (scheduledIso) {
      void performSend({
        mode: "reply",
        conversationId: selectedId,
        body: reply.trim(),
        htmlBody: replyHtml ? reply.trim() : undefined,
        cc: replyCc.trim() || undefined,
        bcc: replyBcc.trim() || undefined,
        fromEmail: replyFrom || undefined,
        scheduledAt: scheduledIso,
        attachmentIds: replyFiles.map((file) => file.id),
      });
      return;
    }
    startUndoSend({
      mode: "reply",
      conversationId: selectedId,
      body: reply.trim(),
      htmlBody: replyHtml ? reply.trim() : undefined,
      cc: replyCc.trim() || undefined,
      bcc: replyBcc.trim() || undefined,
      fromEmail: replyFrom || undefined,
      attachmentIds: replyFiles.map((file) => file.id),
    });
  };

  const saveDraft = async () => {
    if (!selectedId || !reply.trim() || !conversation?.mailbox) return;
    setSending(true);
    try {
      composerEpochRef.current += 1;
      const id = await persistDraft();
      if (!id) throw new Error("Could not save the draft.");
      draftIdRef.current = null;
      toast.success("Draft saved in the Email outbox.");
      clearComposer();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not save the draft.");
    } finally {
      setSending(false);
    }
  };

  useEffect(() => {
    if (!pendingSend) return;
    if (undoSeconds <= 0) {
      const payload = pendingSendRef.current;
      pendingSendRef.current = null;
      setPendingSend(null);
      if (payload) void performSend(payload);
      return;
    }
    const timer = window.setTimeout(() => setUndoSeconds((current) => current - 1), 1000);
    return () => window.clearTimeout(timer);
    // performSend is intentionally read at fire time so the latest mailbox state wins.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingSend, undoSeconds]);

  useEffect(() => {
    if (
      !selectedId ||
      !conversation?.mailbox ||
      !canReply ||
      replyKind !== "email" ||
      !reply.trim() ||
      (replySubject !== null && !forwardTo.trim()) ||
      pendingSend
    ) {
      return;
    }
    const timer = window.setTimeout(() => {
      const epoch = composerEpochRef.current;
      setDraftStatus("saving");
      void persistDraft()
        .then((id) => {
          if (epoch !== composerEpochRef.current) {
            if (id) void api.patch(`/outbox/${id}`, { status: "discarded" }).catch(() => undefined);
            return;
          }
          setDraftStatus(id ? "saved" : "idle");
        })
        .catch(() => setDraftStatus("error"));
    }, 2000);
    return () => window.clearTimeout(timer);
    // The draft row id lives in a ref so saving does not retrigger this effect.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    reply,
    replyCc,
    replyBcc,
    replyHtml,
    replyFiles,
    replyFrom,
    forwardTo,
    replySubject,
    replyKind,
    selectedId,
    conversation?.mailbox?.id,
    contact?.email,
    canReply,
    pendingSend,
  ]);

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

  const mergeConversation = async () => {
    if (!selectedId || !mergeTargetId) return;
    setMerging(true);
    try {
      const result = await api.post<{ conversationId: string; mergedMessages: number }>(
        `/conversations/${selectedId}/merge`,
        { targetId: mergeTargetId },
      );
      toast.success(`Merged ${result.mergedMessages} message${result.mergedMessages === 1 ? "" : "s"}.`);
      setMergeOpen(false);
      setSelectedId(result.conversationId);
      list.reload();
      detail.reload();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not merge the conversation.");
    } finally {
      setMerging(false);
    }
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
                disabled={!canManageConversation}
                title={canManageConversation ? undefined : "You need manage access to close or reopen this conversation."}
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
                    <a
                      className="menu-item"
                      href={`/api/conversations/${conversation.id}/export`}
                      download
                      onClick={close}
                    >
                      <FileText size={15} /> Export conversation
                    </a>
                    {canManageConversation ? (
                      <button
                        type="button"
                        className="menu-item"
                        onClick={() => {
                          void patchConversation(
                            { legalHold: !conversation.legalHold },
                            conversation.legalHold ? "Legal hold released." : "Legal hold placed. Retention will keep this thread.",
                          );
                          close();
                        }}
                      >
                        <Lock size={15} /> {conversation.legalHold ? "Release legal hold" : "Place legal hold"}
                      </button>
                    ) : null}
                    {canManageConversation && conversation.mailbox ? (
                      <button
                        type="button"
                        className="menu-item"
                        onClick={() => {
                          setMergeTargetId("");
                          setMergeOpen(true);
                          close();
                        }}
                      >
                        <GitMerge size={15} /> Merge into another thread
                      </button>
                    ) : null}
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
                        {message.spamStatus === "suspicious" ? (
                          <Badge tone="warning" title="Sender authentication is missing or failed; verify before replying.">
                            Suspicious
                          </Badge>
                        ) : null}
                        {message.kind !== "comment" && conversation.mailbox && canReply ? (
                          <button
                            type="button"
                            className="tiny muted"
                            style={{ border: 0, background: "transparent", cursor: "pointer", marginLeft: 8, padding: 0 }}
                            onClick={() => startForward(message)}
                          >
                            Forward
                          </button>
                        ) : null}
                      </div>
                      {parseAddresses(message.ccEmails).length ? (
                        <div className="tiny muted">Cc: {parseAddresses(message.ccEmails).join(", ")}</div>
                      ) : null}
                      {message.htmlBody && !plainTextMessages.includes(message.id) ? (
                        <>
                          <EmailHtml html={message.htmlBody} title={`Message from ${message.authorName}`} />
                          <button
                            type="button"
                            className="tiny muted"
                            style={{ alignSelf: "flex-start", border: 0, background: "transparent", cursor: "pointer", padding: 0 }}
                            onClick={() => setPlainTextMessages((current) => [...current, message.id])}
                          >
                            View plain text
                          </button>
                        </>
                      ) : (
                        <>
                          <div
                            className="message-body"
                            dangerouslySetInnerHTML={{ __html: messageHtml(message.body) }}
                          />
                          {message.htmlBody ? (
                            <button
                              type="button"
                              className="tiny muted"
                              style={{ alignSelf: "flex-start", border: 0, background: "transparent", cursor: "pointer", padding: 0 }}
                              onClick={() =>
                                setPlainTextMessages((current) => current.filter((id) => id !== message.id))
                              }
                            >
                              View HTML
                            </button>
                          ) : null}
                        </>
                      )}
                      {message.attachments?.length ? (
                        <div className="stack gap-4" style={{ marginTop: 6 }}>
                          {message.attachments.map((attachment) => (
                            <a
                              key={attachment.id}
                              href={`/api/mailboxes/attachments/${attachment.id}`}
                              className="tiny"
                              style={{ display: "inline-flex", alignItems: "center", gap: 4 }}
                              onClick={(event) => {
                                event.preventDefault();
                                void openAttachment(attachment.id);
                              }}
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
                  <Button size="sm" variant={replyKind === "email" ? "primary" : "ghost"} onClick={startReply}>
                    Email reply
                  </Button>
                  <Button size="sm" variant="ghost" onClick={startReplyAll} disabled={!contact}>
                    Reply all
                  </Button>
                  <Button size="sm" variant={replyKind === "comment" ? "primary" : "ghost"} onClick={startComment}>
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
                  {replyKind === "email" ? (
                    <>
                      <IconButton label="Attach files" onClick={() => fileRef.current?.click()}>
                        <Paperclip size={14} />
                      </IconButton>
                      <Button size="sm" variant="ghost" onClick={() => setShowCcBcc((current) => !current)}>
                        Cc/Bcc
                      </Button>
                      <label className="tiny inline" style={{ gap: 4, cursor: "pointer" }} title="Write HTML instead of plain text">
                        <input
                          type="checkbox"
                          className="checkbox"
                          checked={replyHtml}
                          onChange={(event) => setReplyHtml(event.target.checked)}
                        />
                        HTML
                      </label>
                      {(availableMailboxes.data?.mailboxes.length ?? 0) > 1 ? (
                        <Select
                          value={replyFrom || conversation?.mailbox?.email || ""}
                          onChange={(event) => setReplyFrom(event.target.value)}
                          style={{ width: 170, height: 30, fontSize: 12 }}
                          aria-label="Send from mailbox"
                        >
                          {availableMailboxes.data?.mailboxes.map((mailbox) => (
                            <option key={mailbox.id} value={mailbox.email}>
                              From {mailbox.email}
                            </option>
                          ))}
                        </Select>
                      ) : null}
                    </>
                  ) : null}
                </div>
              </div>
              <input
                ref={fileRef}
                type="file"
                multiple
                hidden
                onChange={(event) => void uploadFiles(event.target.files)}
              />
              {uploading ? <div className="tiny muted">Uploading attachment…</div> : null}
              {replyFiles.length ? (
                <div className="inline wrap" style={{ gap: 6 }}>
                  {replyFiles.map((file) => (
                    <Badge key={file.id} tone="outline">
                      {file.filename} ({Math.max(1, Math.round(file.size / 1024))} KB)
                      <button
                        type="button"
                        aria-label={`Remove ${file.filename}`}
                        onClick={() => setReplyFiles((current) => current.filter((entry) => entry.id !== file.id))}
                        style={{ border: 0, background: "transparent", cursor: "pointer", marginLeft: 4 }}
                      >
                        <X size={11} />
                      </button>
                    </Badge>
                  ))}
                </div>
              ) : null}
              {replyKind === "email" && replySubject !== null ? (
                <div className="inline wrap" style={{ gap: 6 }}>
                  <TextInput
                    value={forwardTo}
                    onChange={(event) => {
                      setForwardTo(event.target.value);
                      setDraftStatus("idle");
                    }}
                    placeholder="Forward to (email)"
                    aria-label="Forward recipient"
                    style={{ flex: 1, minWidth: 220 }}
                  />
                  <span className="tiny muted truncate" style={{ alignSelf: "center" }}>
                    Subject: {replySubject}
                  </span>
                </div>
              ) : null}
              {replyKind === "email" && conversation?.mailbox ? (
                <div className="inline wrap" style={{ gap: 8 }}>
                  <span className="tiny muted" style={{ alignSelf: "center" }}>Schedule send</span>
                  <input
                    type="datetime-local"
                    className="input"
                    value={scheduledAt}
                    min={new Date(Date.now() - new Date().getTimezoneOffset() * 60_000).toISOString().slice(0, 16)}
                    onChange={(event) => setScheduledAt(event.target.value)}
                    aria-label="Schedule send time"
                    style={{ maxWidth: 220, height: 32, fontSize: 12 }}
                  />
                  {scheduledAt ? (
                    <button type="button" className="tiny muted" onClick={() => setScheduledAt("")}>
                      Clear schedule
                    </button>
                  ) : null}
                </div>
              ) : null}
              {replyKind === "email" && showCcBcc ? (
                <div className="inline wrap" style={{ gap: 6 }}>
                  <TextInput
                    value={replyCc}
                    onChange={(event) => setReplyCc(event.target.value)}
                    placeholder="Cc (comma separated)"
                    aria-label="Cc recipients"
                    style={{ flex: 1, minWidth: 180 }}
                  />
                  <TextInput
                    value={replyBcc}
                    onChange={(event) => setReplyBcc(event.target.value)}
                    placeholder="Bcc (comma separated)"
                    aria-label="Bcc recipients"
                    style={{ flex: 1, minWidth: 180 }}
                  />
                </div>
              ) : null}
              <textarea
                ref={replyRef}
                className="textarea"
                value={reply}
                onChange={(event) => {
                  setReply(event.target.value);
                  setDraftStatus("idle");
                }}
                placeholder={
                  replyKind === "comment"
                    ? "Add an internal note for the team…"
                    : replySubject !== null
                      ? "Add a note and forward…"
                      : "Write a reply…"
                }
                style={{ minHeight: 70 }}
                aria-label="Reply body"
                readOnly={!canReply}
              />
              {pendingSend ? (
                <div
                  className="row-between wrap"
                  style={{ gap: 8, padding: "8px 10px", borderRadius: 8, background: "var(--surface-2, #f5f6f8)" }}
                >
                  <span className="small">
                    {pendingSend.mode === "forward" ? "Forwarding" : "Sending"} in {undoSeconds}s…
                  </span>
                  <Button size="sm" variant="ghost" onClick={cancelUndoSend}>
                    Undo
                  </Button>
                </div>
              ) : null}
              <div className="row-between wrap" style={{ gap: 8 }}>
                <span className="tiny muted">
                  <Lock size={11} style={{ display: "inline", marginRight: 4 }} />
                  {replyKind === "comment"
                    ? "Internal comments stay inside this workspace."
                    : conversation?.mailbox
                      ? `Replies send through ${conversation.mailbox.email} (or queue for approval).`
                      : "No mailbox is configured; replies are logged to the timeline only."}
                  {replyKind === "email" && conversation?.mailbox && draftStatus !== "idle" ? (
                    <span> · {draftStatus === "saving" ? "Saving draft…" : draftStatus === "saved" ? "Draft saved" : "Draft not saved"}</span>
                  ) : null}
                </span>
                <div className="inline" style={{ gap: 6 }}>
                  {replyKind === "email" && conversation?.mailbox ? (
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={!reply.trim() || !canReply || sending || Boolean(pendingSend)}
                      onClick={() => void saveDraft()}
                    >
                      Save draft
                    </Button>
                  ) : null}
                  <Button
                    variant="primary"
                    size="sm"
                    icon={<Send size={14} />}
                    loading={sending}
                    disabled={
                      !reply.trim() ||
                      !canReply ||
                      Boolean(pendingSend) ||
                      (replySubject !== null && !forwardTo.trim())
                    }
                    onClick={handleSend}
                  >
                    {replyKind === "comment"
                      ? "Save comment"
                      : replySubject !== null
                        ? "Forward"
                        : conversation?.mailbox
                          ? "Send reply"
                          : "Log reply"}
                  </Button>
                </div>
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
        open={mergeOpen}
        title="Merge conversation"
        onClose={() => setMergeOpen(false)}
        footer={
          <>
            <Button variant="outline" onClick={() => setMergeOpen(false)}>
              Cancel
            </Button>
            <Button
              variant="primary"
              loading={merging}
              disabled={!mergeTargetId}
              onClick={() => void mergeConversation()}
            >
              Merge
            </Button>
          </>
        }
      >
        <div className="form-stack">
          <p className="small muted">
            Messages from “{conversation?.subject}” move into the target thread and this conversation is
            removed. Both conversations must be in the same mailbox.
          </p>
          {mergeOptions.loading ? <LoadingState label="Loading conversations" /> : null}
          <Field label="Merge into" required>
            <Select value={mergeTargetId} onChange={(event) => setMergeTargetId(event.target.value)}>
              <option value="">Choose a conversation</option>
              {(mergeOptions.data?.conversations ?? [])
                .filter((row) => row.id !== conversation?.id)
                .map((row) => (
                  <option key={row.id} value={row.id}>
                    {row.subject} — {fullName(row.contact)}
                  </option>
                ))}
            </Select>
          </Field>
          {!mergeOptions.loading && !(mergeOptions.data?.conversations ?? []).some((row) => row.id !== conversation?.id) ? (
            <div className="info-box">No other conversation exists in this mailbox yet.</div>
          ) : null}
        </div>
      </Modal>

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
