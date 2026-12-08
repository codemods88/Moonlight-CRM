import { describe, expect, it } from "bun:test";
import { requiredPermission } from "../src/lib/permissions";

/**
 * The API authorises routes through a central method/path map. These cases lock
 * the intended mapping so a future edit cannot silently remove a permission
 * requirement and leave a route open to every signed-in member.
 */
const CASES: Array<[method: string, path: string, permission: ReturnType<typeof requiredPermission>]> = [
  // CRM records
  ["GET", "/api/contacts", "records.read"],
  ["POST", "/api/contacts", "records.write"],
  ["PATCH", "/api/contacts/abc", "records.write"],
  ["DELETE", "/api/contacts/abc", "records.delete"],
  ["GET", "/api/companies", "records.read"],
  ["GET", "/api/deals", "records.read"],
  ["POST", "/api/tasks", "records.write"],
  ["GET", "/api/activities", "records.read"],
  ["GET", "/api/search?q=acme", "records.read"],
  ["GET", "/api/views", "records.read"],
  ["POST", "/api/records/deal/abc/shares", "records.share"],
  ["POST", "/api/trash/restore", "records.write"],
  ["DELETE", "/api/trash/contacts/abc", "records.delete"],

  // Reports, imports and configuration
  ["GET", "/api/reports", "reports.read"],
  ["GET", "/api/reports/export.csv", "reports.read"],
  ["POST", "/api/imports", "imports.manage"],
  ["GET", "/api/sequences", "sequences.manage"],
  ["POST", "/api/templates", "templates.manage"],
  ["GET", "/api/settings/pipelines", "settings.manage"],
  ["POST", "/api/settings/custom-fields", "settings.manage"],
  ["GET", "/api/settings/audit", "audit.read"],
  ["GET", "/api/settings/audit/export.json", "audit.read"],
  ["GET", "/api/settings/users", "users.manage"],
  ["GET", "/api/settings/users/export", "users.manage"],
  ["POST", "/api/workspaces/invites", "users.invite"],
  ["DELETE", "/api/workspaces/invites/abc", "users.invite"],

  // API access and backups
  ["GET", "/api/api-keys", "api_keys.manage"],
  ["POST", "/api/service-accounts", "api_keys.manage"],
  ["GET", "/api/backups", "backups.manage"],

  // Commercial spine
  ["GET", "/api/entitlements", "records.read"],
  ["GET", "/api/settings/plan", "settings.manage"],
  ["PUT", "/api/settings/plan", "settings.manage"],
  ["GET", "/api/settings/secrets", "settings.manage"],
  ["PUT", "/api/settings/secrets/OPENAI_API_KEY", "settings.manage"],
  ["GET", "/api/settings/ai-provider", "settings.manage"],
  ["POST", "/api/settings/ai-provider/test", "settings.manage"],

  // Automation and integrations
  ["GET", "/api/automation", "automation.manage"],
  ["POST", "/api/automation/endpoints", "automation.manage"],
  ["PATCH", "/api/automation/endpoints/abc", "automation.manage"],
  ["DELETE", "/api/automation/endpoints/abc", "automation.manage"],
  ["POST", "/api/automation/deliveries/abc/retry", "automation.manage"],
  ["POST", "/api/automation/jobs/abc/retry", "automation.manage"],
  ["GET", "/api/calendar/feed/mcal_token.ics", null],

  // Mail surfaces
  ["GET", "/api/mailboxes", "mailboxes.read"],
  ["POST", "/api/mailboxes", "mailboxes.manage"],
  ["GET", "/api/conversations", "mailboxes.read"],
  ["POST", "/api/outbox", "mailboxes.reply"],
  // Quarantine routes enforce mailbox-level access inside the router, so they
  // intentionally have no central permission (a delegated mailbox manager may
  // not hold the workspace-wide mailboxes.manage permission).
  ["GET", "/api/attachment-quarantine", "mailboxes.read"],
  ["POST", "/api/attachment-quarantine/message/abc/release", "mailboxes.reply"],
  ["POST", "/api/attachment-quarantine/outbox/abc/reject", "mailboxes.reply"],
  ["GET", "/api/attachments/message/abc", "mailboxes.read"],

  // Desktop sync pulls records and pushes workspace rows.
  ["GET", "/api/sync/status", "records.read"],
  ["GET", "/api/sync/changes", "records.read"],
  ["POST", "/api/sync/push", "records.write"],

  // Notification stream
  ["GET", "/api/events", "records.read"],

  // Deliberately self-service or public: the route itself enforces ownership
  // or only requires an authenticated session.
  ["GET", "/api/account/sessions", null],
  ["POST", "/api/workspaces", null],
  ["POST", "/api/workspaces/accept", null],
  ["GET", "/api/workspaces/current", null],
  ["GET", "/api/health", null],
  ["GET", "/api/settings", null],
];

describe("route permission map", () => {
  for (const [method, path, permission] of CASES) {
    it(`${method} ${path} -> ${permission ?? "session only"}`, () => {
      expect(requiredPermission(method, path)).toBe(permission);
    });
  }
});
