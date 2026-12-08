export type WorkspacePreferences = {
  currency: string;
  timezone: string;
  dateFormat: string;
  timeFormat: "12h" | "24h";
  weekStartsOn: number;
  currencyDecimals: number;
  thousandsSeparator: string;
  decimalSeparator: string;
  currencyPosition: "before" | "after";
  fiscalYearStartMonth: number;
  brandColor: string;
  logoDataUrl: string | null;
  notifyDealAssigned: boolean;
  notifyTaskDue: boolean;
  notifyInbox: boolean;
  mailboxSendMode: "approval" | "automatic";
  requireMfaForAdmins?: boolean;
};

export type AuthUser = {
  id: string;
  name: string;
  email: string;
  image: string | null;
  role: string;
  jobTitle: string | null;
  teamId: string | null;
  permissions?: string[];
  dataScope?: string;
  twoFactorEnabled?: boolean;
  emailVerified?: boolean;
  mfaRequired?: boolean;
  bootstrapSetupRequired?: boolean;
  bootstrapSetupCompletedAt?: string | null;
  team?: { id: string; name: string } | null;
  workspace?: ({ id: string; name: string; slug: string } & WorkspacePreferences) | null;
};

export type MetaUser = {
  id: string;
  name: string;
  email: string;
  image: string | null;
  role: string;
  jobTitle: string | null;
  teamId: string | null;
};

export type Stage = {
  id: string;
  pipelineId: string;
  name: string;
  probability: number;
  order: number;
  isClosedWon: boolean;
  isClosedLost: boolean;
};

export type Pipeline = {
  id: string;
  name: string;
  objectType: string;
  isDefault: boolean;
  stages: Stage[];
};

export type Meta = {
  users: MetaUser[];
  teams: { id: string; name: string; description: string | null }[];
  pipelines: Pipeline[];
  queues: { id: string; name: string; description: string | null }[];
  companies: { id: string; name: string; city: string }[];
  lifecycleStages: string[];
  leadStatuses: string[];
  priorities: string[];
  lostReasons: string[];
};

export type OwnerRef = { id: string; name: string; image?: string | null; email?: string };

export type Contact = {
  id: string;
  firstName: string;
  lastName: string;
  email: string;
  phone: string | null;
  title: string | null;
  city: string;
  state: string;
  address: string | null;
  isHomeowner: boolean;
  lifecycleStage: string;
  leadStatus: string;
  ownerId: string;
  companyId: string | null;
  lastActivityAt: string | null;
  createdAt: string;
  tags?: string | null;
  customFields?: string | null;
  leadScore?: number;
  owner?: OwnerRef;
  primaryCompany?: { id: string; name: string; city?: string } | null;
};

export type Company = {
  id: string;
  name: string;
  domain: string;
  phone: string | null;
  industry: string;
  city: string;
  state: string;
  description: string | null;
  employeeCount: number | null;
  ownerId: string;
  lastActivityAt: string | null;
  createdAt: string;
  owner?: OwnerRef;
  _count?: { contacts: number; deals: number; tickets: number };
};

export type Deal = {
  id: string;
  name: string;
  amount: number;
  stageId: string;
  pipelineId: string;
  closeDate: string;
  closedAt: string | null;
  lostReason: string | null;
  priority: string;
  ownerId: string;
  primaryContactId: string;
  companyId: string | null;
  description: string | null;
  createdAt: string;
  owner?: OwnerRef;
  stage?: Stage;
  company?: { id: string; name: string } | null;
  primaryContact?: { id: string; firstName: string; lastName: string; email?: string; city?: string };
};

export type Ticket = {
  id: string;
  name: string;
  description: string | null;
  status: string;
  priority: string;
  ownerId: string;
  source: string;
  category: string;
  primaryContactId: string | null;
  companyId: string | null;
  closedAt: string | null;
  createdAt: string;
  daysInStatus?: number;
  owner?: OwnerRef | null;
  primaryContact?: { id: string; firstName: string; lastName: string; email?: string; companyId?: string | null } | null;
  company?: { id: string; name: string } | null;
};

export type AiEntityType = "contact" | "company" | "deal" | "ticket" | "conversation";

export type AiUsage = {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
};

export type AiBudget = {
  metric: "ai.tokens";
  label: string;
  unit: string;
  used: number;
  limit: number;
  remaining: number;
};

export type AiProviderCheck = {
  at: string;
  ok: boolean;
  status: number | null;
  host: string;
  model: string;
  error: string | null;
};

export type AiProviderFailure = {
  at: string;
  status: number | null;
  host: string;
  model: string;
  error: string;
};

export type AiStatus = {
  plan: { id: string; name: string; description: string };
  provider: {
    configured: boolean;
    model: string;
    host: string;
    keySource: "workspace" | "environment" | null;
    fingerprint: string | null;
    lastCheck: AiProviderCheck | null;
    lastFailure: AiProviderFailure | null;
  };
  budget: AiBudget;
  pendingProposals: number;
};

export type AiConnectionTest = {
  ok: boolean;
  httpStatus: number | null;
  host: string;
  model: string;
  error: string | null;
};

export type AiTaskProposal = {
  title: string;
  dueDate: string;
  dueTime: string;
  type: "Call" | "Email" | "To-do";
  priority: "High" | "Medium" | "Low";
  notes: string | null;
  contactId: string | null;
  companyId: string | null;
  queueId: string | null;
  assigneeId: string;
  context?: {
    contactName: string | null;
    companyName: string | null;
    queueName: string | null;
    assigneeName: string | null;
  };
};

export type AiProposal = {
  id: string;
  type: string;
  status: "pending" | "confirmed" | "rejected";
  payload: AiTaskProposal;
  rationale: string | null;
  model: string;
  usage: AiUsage;
  createdById: string;
  confirmedById: string | null;
  resultType: string | null;
  resultId: string | null;
  expiresAt: string;
  confirmedAt: string | null;
  rejectedAt: string | null;
  createdAt: string;
};

export type Task = {
  id: string;
  title: string;
  status: string;
  dueDate: string;
  dueTime: string | null;
  type: string;
  priority: string;
  queueId: string | null;
  assigneeId: string | null;
  contactId: string | null;
  companyId: string | null;
  notes: string | null;
  completedAt: string | null;
  createdAt: string;
  assignee?: OwnerRef | null;
  contact?: { id: string; firstName: string; lastName: string; email?: string } | null;
  company?: { id: string; name: string } | null;
  queue?: { id: string; name: string } | null;
};

export type ActivityAssociation = { recordType: string; recordId: string; label: string };

export type Activity = {
  id: string;
  type: string;
  title: string;
  body: string | null;
  subject: string | null;
  direction: string | null;
  outcome: string | null;
  duration: number | null;
  occurredAt: string;
  ownerId: string | null;
  ownerName: string | null;
  meta: string | null;
  associationLabels: ActivityAssociation[];
  comments: { id: string; authorName: string; body: string; createdAt: string }[];
};

export type SavedView = {
  id: string;
  objectType: string;
  name: string;
  filters: string;
  sort: string | null;
  dir: string | null;
  columns: string[] | null;
  columnOrder: string[] | null;
  isDefault: boolean;
  ownerId: string | null;
};

export type StoredFilter = { field: string; op: string; value: string };

export type Conversation = {
  id: string;
  subject: string;
  channel: string;
  status: string;
  unread: boolean;
  lastMessageAt: string;
  contact: { id: string; firstName: string; lastName: string; email: string };
  assignee: OwnerRef | null;
  mailbox?: { id: string; name: string; email: string } | null;
  preview: string;
  previewDirection: string;
};

export type ConversationLifecycle = {
  legalHold?: boolean;
  firstResponseAt?: string | null;
  lastInboundAt?: string | null;
  slaDueAt?: string | null;
  slaBreachedAt?: string | null;
};

export type MessageAttachment = {
  id: string;
  filename: string;
  contentType: string;
  size: number;
};

export type Message = {
  id: string;
  conversationId: string;
  direction: string;
  kind: string;
  body: string;
  authorName: string;
  subject?: string | null;
  fromEmail?: string | null;
  toEmail?: string | null;
  ccEmails?: string | null;
  bccEmails?: string | null;
  htmlBody?: string | null;
  inboundAuth?: string | null;
  spamScore?: number;
  spamStatus?: string;
  spamDetail?: string | null;
  status?: string;
  attachments?: MessageAttachment[];
  createdAt: string;
};

export type Sequence = {
  id: string;
  name: string;
  description: string | null;
  status: string;
  ownerId: string | null;
  settings: string | null;
  stepCount?: number;
  steps?: SequenceStep[];
  performance?: {
    total: number;
    active: number;
    completed: number;
    paused: number;
    unenrolled: number;
    completionRate: number;
  };
};

export type SequenceStep = {
  id: string;
  sequenceId: string;
  order: number;
  type: string;
  subject: string | null;
  body: string | null;
  delayDays: number;
  taskTitle: string | null;
  taskType: string | null;
  notes: string | null;
};

export type Enrollment = {
  id: string;
  sequenceId: string;
  contactId: string;
  status: string;
  currentStep: number;
  enrolledAt: string;
  lastActivityAt: string | null;
  contact?: { id: string; firstName: string; lastName: string; email: string; lifecycleStage?: string };
};

export type EmailTemplate = {
  id: string;
  name: string;
  subject: string;
  body: string;
  category: string;
  isSeed: boolean;
  owner?: { id: string; name: string } | null;
};
