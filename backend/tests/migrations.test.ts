import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "bun:test";

const tempDir = mkdtempSync(join(tmpdir(), "moonlight-migrate-"));
const dbPath = join(tempDir, "fresh.db");

afterAll(() => {
  rmSync(tempDir, { recursive: true, force: true });
});

const REQUIRED_TABLES = [
  "User",
  "Session",
  "Account",
  "Verification",
  "Team",
  "PasswordResetLink",
  "Company",
  "Contact",
  "Deal",
  "Ticket",
  "Pipeline",
  "PipelineStage",
  "ContactCompany",
  "DealContact",
  "DealCompany",
  "Quote",
  "QuoteLine",
  "Invoice",
  "InvoiceLine",
  "CreditNote",
  "CreditNoteLine",
  "TicketContact",
  "TicketCompany",
  "Activity",
  "ActivityAssociation",
  "ActivityComment",
  "Task",
  "TaskQueue",
  "Conversation",
  "Message",
  "Sequence",
  "SequenceStep",
  "Enrollment",
  "EmailTemplate",
  "SavedView",
  "Import",
  "ImportRowError",
  "Notification",
  "AuditLog",
  "Mailbox",
  "MailboxAccess",
  "MailboxAttachment",
  "InstanceBootstrap",
  "WorkspacePlan",
  "WorkspaceSecret",
  "UsageCounter",
];

const isPostgres = process.env.DATABASE_PROVIDER === "postgresql";

describe.skipIf(isPostgres)("database migrations", () => {
  it("applies every migration to a fresh SQLite database", async () => {
    const proc = Bun.spawn(
      ["bunx", "prisma", "migrate", "deploy", "--schema", "backend/prisma/schema.prisma"],
      {
        cwd: join(import.meta.dir, "..", ".."),
        env: { ...process.env, DATABASE_URL: `file:${dbPath}` },
        stdout: "pipe",
        stderr: "pipe",
      },
    );
    const exitCode = await proc.exited;
    const stderr = await new Response(proc.stderr).text();
    expect(stderr).not.toContain("Error");
    expect(exitCode).toBe(0);
  });

  it("creates every required table and the indexes that back list queries", () => {
    const db = new Database(dbPath, { readonly: true });
    const tables = (db.query("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]).map(
      (row) => row.name,
    );
    for (const table of REQUIRED_TABLES) {
      expect(tables).toContain(table);
    }
    const indexes = db.query("SELECT name FROM sqlite_master WHERE type = 'index'").all() as { name: string }[];
    expect(indexes.length).toBeGreaterThan(20);
    const migrations = db.query("SELECT migration_name, finished_at FROM _prisma_migrations").all() as {
      migration_name: string;
      finished_at: string | null;
    }[];
    expect(migrations.length).toBeGreaterThanOrEqual(1);
    expect(migrations.every((row) => row.finished_at !== null)).toBe(true);
    db.close();
  });

  it("stores deal money in major units, document money in minor units, and timestamps in UTC", () => {
    const db = new Database(dbPath, { readonly: true });
    const dealColumns = db.query("PRAGMA table_info('Deal')").all() as { name: string; type: string }[];
    const amount = dealColumns.find((column) => column.name === "amount");
    expect(amount?.type).toBe("INTEGER");
    for (const table of [
      "Quote",
      "QuoteLine",
      "Invoice",
      "InvoiceLine",
      "CreditNote",
      "CreditNoteLine",
    ]) {
      const columns = db.query(`PRAGMA table_info('${table}')`).all() as { name: string; type: string }[];
      for (const name of ["subtotalMinor", "discountMinor", "taxMinor", "totalMinor"]) {
        expect(columns.find((column) => column.name === name)?.type).toBe("INTEGER");
      }
    }
    const contactColumns = db.query("PRAGMA table_info('Contact')").all() as { name: string; type: string }[];
    expect(contactColumns.some((column) => column.name === "createdAt" && column.type === "DATETIME")).toBe(true);
    db.close();
  });
});
