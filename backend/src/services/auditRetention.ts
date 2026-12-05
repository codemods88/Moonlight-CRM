import { prismaUnscoped } from "../lib/prisma";
import { logger } from "../lib/logger";

/**
 * Removes audit entries older than AUDIT_RETENTION_DAYS. Zero or an invalid
 * value keeps them forever. Deployments with compliance requirements should
 * export to immutable storage before enabling pruning.
 */
export async function pruneAuditLogs(now = new Date()): Promise<number> {
  const days = Number(process.env.AUDIT_RETENTION_DAYS ?? 0);
  if (!Number.isFinite(days) || days <= 0) return 0;
  const cutoff = new Date(now.getTime() - days * 86_400_000);
  const result = await prismaUnscoped.auditLog.deleteMany({
    where: { createdAt: { lt: cutoff } },
  });
  if (result.count > 0) {
    logger.info("audit.retention_pruned", { entries: result.count, retentionDays: days });
  }
  return result.count;
}
