/**
 * Inspects and repairs the one-shot first-workspace bootstrap state.
 *
 * Run these commands against the application database, preferably while the
 * API is stopped:
 *
 *   bun run bootstrap:status
 *   bun run bootstrap:reset-claim
 *   bun run bootstrap:repair --workspace <id> --email <owner@example.com>
 *   bun run bootstrap:provision --name "Acme Ltd" --email <owner@example.com>
 *   bun run bootstrap:recover --email <owner@example.com> [--origin <url>]
 */
import { randomUUID } from "node:crypto";
import { loadBackendEnv } from "./load-env";

loadBackendEnv();

const { appendAuditEntry } = await import("../backend/src/services/auditChain");
const { prismaUnscoped } = await import("../backend/src/lib/prisma");
const { createDefaultPipeline, NEW_WORKSPACE_DEFAULTS } = await import(
  "../backend/src/lib/workspaceDefaults"
);
const { claimWorkspaceBootstrap, failWorkspaceBootstrap, finalizeWorkspaceBootstrap } = await import(
  "../backend/src/lib/workspaceBootstrap"
);
const { bootstrapAdminEmail } = await import("../backend/src/lib/emailVerification");
const { issueFirstAdminRecovery } = await import("../backend/src/lib/bootstrapRecovery");

function assertConfiguredOwner(email: string): void {
  const owner = bootstrapAdminEmail();
  if (owner && email.trim().toLowerCase() !== owner) {
    throw new Error(`BOOTSTRAP_ADMIN_EMAIL is configured for ${owner}; refusing to bind ${email}.`);
  }
}

function usage(): never {
  console.error(
    "Usage: bun scripts/bootstrap-admin.ts status [--json]\n" +
      "       bun scripts/bootstrap-admin.ts reset-claim\n" +
      "       bun scripts/bootstrap-admin.ts repair --workspace <id> --email <email>\n" +
      "       bun scripts/bootstrap-admin.ts provision --name <workspace> --email <owner>\n" +
      "       bun scripts/bootstrap-admin.ts recover --email <owner> [--origin <url>]",
  );
  process.exit(1);
}

function option(name: string): string | undefined {
  const index = Bun.argv.indexOf(name);
  return index >= 0 ? Bun.argv[index + 1] : undefined;
}

async function status(json: boolean) {
  const [workspaceCount, bootstrap, orphanWorkspaces] = await Promise.all([
    prismaUnscoped.workspace.count(),
    prismaUnscoped.instanceBootstrap.findUnique({ where: { id: "instance" } }),
    prismaUnscoped.workspace.findMany({
      where: { users: { none: {} } },
      select: { id: true, name: true, slug: true, createdAt: true },
      orderBy: { createdAt: "asc" },
    }),
  ]);
  const result = {
    workspaces: workspaceCount,
    bootstrap: bootstrap
      ? {
          status: bootstrap.status,
          claimExpiresAt: bootstrap.claimExpiresAt,
          workspaceId: bootstrap.workspaceId,
          adminUserId: bootstrap.adminUserId,
          setupTokenConsumedAt: bootstrap.setupTokenConsumedAt,
          completedAt: bootstrap.completedAt,
          lastError: bootstrap.lastError,
        }
      : { status: "idle" },
    orphanWorkspaces,
  };
  if (json) {
    console.log(JSON.stringify(result, null, 2));
    return;
  }
  console.log(`workspaces: ${result.workspaces}`);
  console.log(`bootstrap:  ${result.bootstrap.status}`);
  if (result.bootstrap.claimExpiresAt) {
    console.log(`claim expires: ${result.bootstrap.claimExpiresAt.toISOString()}`);
  }
  if (result.bootstrap.workspaceId) console.log(`workspace: ${result.bootstrap.workspaceId}`);
  if (result.bootstrap.adminUserId) console.log(`admin user: ${result.bootstrap.adminUserId}`);
  if (result.bootstrap.setupTokenConsumedAt) {
    console.log(`setup token consumed: ${result.bootstrap.setupTokenConsumedAt.toISOString()}`);
  }
  if (result.bootstrap.lastError) console.log(`last error: ${result.bootstrap.lastError}`);
  if (!orphanWorkspaces.length) {
    console.log("orphan workspaces: none");
    return;
  }
  console.log("orphan workspaces:");
  for (const workspace of orphanWorkspaces) {
    console.log(`  ${workspace.id}  ${workspace.name} (${workspace.slug})`);
  }
}

async function resetClaim() {
  const workspaceCount = await prismaUnscoped.workspace.count();
  if (workspaceCount > 0) {
    throw new Error("A workspace already exists; the bootstrap claim is no longer relevant.");
  }
  const bootstrap = await prismaUnscoped.instanceBootstrap.findUnique({ where: { id: "instance" } });
  if (bootstrap?.status === "completed") {
    throw new Error("Bootstrap is already completed. Use repair if its workspace has no owner.");
  }
  const updated = await prismaUnscoped.instanceBootstrap.upsert({
    where: { id: "instance" },
    create: {
      id: "instance",
      status: "failed",
      lastError: "Reset by an operator",
    },
    update: {
      status: "failed",
      claimToken: null,
      claimedAt: null,
      claimExpiresAt: null,
      workspaceId: null,
      adminUserId: null,
      setupTokenConsumedAt: null,
      completedAt: null,
      lastError: "Reset by an operator",
    },
  });
  console.log(`bootstrap claim reset (${updated.status}).`);
}

function slugFor(name: string): string {
  return (
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 48) || "workspace"
  );
}

async function uniqueSlug(name: string): Promise<string> {
  const base = slugFor(name);
  let slug = base;
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const existing = await prismaUnscoped.workspace.findUnique({ where: { slug }, select: { id: true } });
    if (!existing) return slug;
    slug = `${base}-${randomUUID().slice(0, 6)}`;
  }
  return `${base}-${randomUUID().slice(0, 12)}`;
}

async function provision(name: string | undefined, email: string | undefined) {
  if (!name || !email) usage();
  assertConfiguredOwner(email);
  if ((await prismaUnscoped.workspace.count()) > 0) {
    throw new Error("A workspace already exists; use bootstrap:repair only for an orphaned workspace.");
  }
  const user = await prismaUnscoped.user.findUnique({ where: { email: email.toLowerCase() } });
  if (!user) throw new Error(`No account exists for ${email}. Sign up first, then run this command.`);
  if (user.workspaceId) throw new Error("That account already belongs to a workspace.");
  const slug = await uniqueSlug(name);
  const claim = await claimWorkspaceBootstrap();
  if (!claim) throw new Error("Another bootstrap request is already in progress.");
  try {
    const result = await prismaUnscoped.$transaction(async (tx) => {
      if ((await tx.workspace.count()) > 0) {
        throw new Error("A workspace was created by another process; retry.");
      }
      const workspace = await tx.workspace.create({
        data: { name, slug, ...NEW_WORKSPACE_DEFAULTS },
      });
      await createDefaultPipeline(tx, workspace.id);
      const linked = await tx.user.updateMany({
        where: { id: user.id, workspaceId: null },
        data: {
          workspaceId: workspace.id,
          role: "super_admin",
          bootstrapSetupRequired: true,
          bootstrapSetupCompletedAt: null,
        },
      });
      if (linked.count !== 1) throw new Error("The account was linked by another process; retry.");
      await finalizeWorkspaceBootstrap(tx, claim, workspace.id, user.id);
      return { workspace, user };
    });
    try {
      await appendAuditEntry({
        workspaceId: result.workspace.id,
        actorId: result.user.id,
        action: "workspace.provisioned",
        entityType: "workspace",
        entityId: result.workspace.id,
        summary: "Provisioned the first workspace",
        metadata: JSON.stringify({ email: result.user.email }),
      });
    } catch (error) {
      console.error(
        `[bootstrap] workspace provisioned but audit append failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    console.log(`provisioned workspace ${result.workspace.id}; ${result.user.email} is now Super Admin.`);
  } catch (error) {
    await failWorkspaceBootstrap(claim, error);
    throw error;
  }
}

async function repair(workspaceId: string | undefined, email: string | undefined) {
  if (!workspaceId || !email) usage();
  assertConfiguredOwner(email);
  const result = await prismaUnscoped.$transaction(async (tx) => {
    const workspace = await tx.workspace.findUnique({ where: { id: workspaceId } });
    if (!workspace) throw new Error(`Workspace ${workspaceId} was not found.`);
    const memberCount = await tx.user.count({ where: { workspaceId: workspace.id } });
    if (memberCount > 0) throw new Error("That workspace already has a member; refusing to repair it.");
    const user = await tx.user.findUnique({ where: { email: email.toLowerCase() } });
    if (!user) throw new Error(`No account exists for ${email}.`);
    if (user.workspaceId) throw new Error("That account already belongs to a workspace.");

    const linked = await tx.user.updateMany({
      where: { id: user.id, workspaceId: null },
      data: {
        workspaceId: workspace.id,
        role: "super_admin",
        bootstrapSetupRequired: true,
        bootstrapSetupCompletedAt: null,
      },
    });
    if (linked.count !== 1) throw new Error("The account was linked by another process; retry.");
    if ((await tx.pipeline.count({ where: { workspaceId: workspace.id } })) === 0) {
      await createDefaultPipeline(tx, workspace.id);
    }

    const bootstrap = await tx.instanceBootstrap.findUnique({ where: { id: "instance" } });
    if (bootstrap?.workspaceId && bootstrap.workspaceId !== workspace.id) {
      throw new Error(
        `Bootstrap already points at ${bootstrap.workspaceId}; refusing to reassign it to ${workspace.id}.`,
      );
    }
    await tx.instanceBootstrap.upsert({
      where: { id: "instance" },
      create: {
        id: "instance",
        status: "completed",
        workspaceId: workspace.id,
        adminUserId: user.id,
        setupTokenConsumedAt: new Date(),
        completedAt: new Date(),
      },
      update: {
        status: "completed",
        claimToken: null,
        claimedAt: null,
        claimExpiresAt: null,
        workspaceId: workspace.id,
        adminUserId: user.id,
        setupTokenConsumedAt: new Date(),
        completedAt: new Date(),
        lastError: null,
      },
    });
    return { user, workspace };
  });

  try {
    await appendAuditEntry({
      workspaceId: result.workspace.id,
      actorId: result.user.id,
      action: "workspace.repaired",
      entityType: "workspace",
      entityId: result.workspace.id,
      summary: "Recovered the first workspace and linked its owner",
      metadata: JSON.stringify({ email: result.user.email }),
    });
  } catch (error) {
    console.error(
      `[bootstrap] workspace repaired but audit append failed: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  console.log(`repaired workspace ${result.workspace.id}; ${result.user.email} is now Super Admin.`);
}

async function recover(email: string | undefined, origin: string | undefined) {
  if (!email) usage();
  const appOrigin = origin ?? process.env.APP_ORIGIN ?? process.env.BETTER_AUTH_URL ?? "http://localhost:3000";
  const result = await issueFirstAdminRecovery({ email, origin: appOrigin });
  console.log(`recovery issued for ${result.email}.`);
  if (result.reactivated) console.log("the bound first Super Admin account was reactivated.");
  if (result.rotated) console.log("the previous recovery link was rotated and is now invalid.");
  console.log(`reset link (expires ${result.resetExpiresAt}):`);
  console.log(result.resetUrl);
  console.log("MFA was reset and all sessions/API keys were revoked. The admin must sign in and enroll a new authenticator; the reset link is for a forgotten password.");
}

const command = Bun.argv[2];
try {
  if (command === "status") await status(Bun.argv.includes("--json"));
  else if (command === "reset-claim") await resetClaim();
  else if (command === "repair") await repair(option("--workspace"), option("--email"));
  else if (command === "provision") await provision(option("--name"), option("--email"));
  else if (command === "recover") await recover(option("--email"), option("--origin"));
  else usage();
} catch (error) {
  console.error(`[bootstrap] ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
} finally {
  await prismaUnscoped.$disconnect();
}
