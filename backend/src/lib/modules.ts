/**
 * First-party capability modules. These are intentionally compile-time
 * manifests, not an in-process plugin runtime: a module cannot register code
 * or grant itself an entitlement from the database.
 */
export const MODULE_IDS = [
  "crm.core",
  "mail.core",
  "mail.operations",
  "ai.copilot",
  "automation.workflows",
  "revenue",
  "enterprise.security",
] as const;

export type ModuleId = (typeof MODULE_IDS)[number];

export type ModuleManifest = {
  id: ModuleId;
  name: string;
  description: string;
  kind: "core" | "addon";
  requires: readonly ModuleId[];
};

export const MODULES: readonly ModuleManifest[] = [
  {
    id: "crm.core",
    name: "CRM Core",
    description: "Contacts, companies, deals, tickets, tasks and reporting.",
    kind: "core",
    requires: [],
  },
  {
    id: "mail.core",
    name: "Mailbox Core",
    description: "Connect mailboxes, read conversations and send replies.",
    kind: "core",
    requires: ["crm.core"],
  },
  {
    id: "mail.operations",
    name: "Mail Operations",
    description: "Shared-inbox routing, SLA controls, sequences and deliverability tools.",
    kind: "addon",
    requires: ["mail.core"],
  },
  {
    id: "ai.copilot",
    name: "AI Copilot",
    description: "Workspace-scoped summaries, drafting and extraction with metered usage.",
    kind: "addon",
    requires: ["crm.core"],
  },
  {
    id: "automation.workflows",
    name: "Automation",
    description: "Durable workflows, customer webhooks and integration jobs.",
    kind: "addon",
    requires: ["crm.core"],
  },
  {
    id: "revenue",
    name: "Revenue",
    description: "Products, quotes, approvals, invoices, payments and customer portals.",
    kind: "addon",
    requires: ["crm.core"],
  },
  {
    id: "enterprise.security",
    name: "Enterprise Security",
    description: "SSO, SIEM export and advanced deployment controls.",
    kind: "addon",
    requires: ["crm.core"],
  },
];

export const MODULE_BY_ID = new Map<ModuleId, ModuleManifest>(MODULES.map((module) => [module.id, module]));

export function isModuleId(value: unknown): value is ModuleId {
  return typeof value === "string" && (MODULE_IDS as readonly string[]).includes(value);
}

export function moduleManifest(id: ModuleId): ModuleManifest {
  const module = MODULE_BY_ID.get(id);
  if (!module) throw new Error(`Unknown module: ${id}`);
  return module;
}

/**
 * Validates a module selection and returns it in catalog order. A malformed
 * manifest or a plan missing a dependency fails at module load rather than
 * producing a half-enabled workspace.
 */
export function resolveModuleIds(ids: readonly ModuleId[]): ModuleId[] {
  const selected = new Set<ModuleId>();
  for (const id of ids) {
    if (!MODULE_BY_ID.has(id)) throw new Error(`Unknown module: ${id}`);
    selected.add(id);
  }
  for (const id of selected) {
    const module = moduleManifest(id);
    for (const dependency of module.requires) {
      if (!selected.has(dependency)) {
        throw new Error(`Module ${id} requires ${dependency}.`);
      }
    }
  }
  return MODULE_IDS.filter((id) => selected.has(id));
}

export function enabledModules(ids: readonly ModuleId[]): ModuleManifest[] {
  return resolveModuleIds(ids).map(moduleManifest);
}
