/**
 * Verifies the signed daily audit-chain anchors in AUDIT_ANCHOR_DIR.
 *
 * Usage:
 *   bun run audit:verify-anchors
 *   bun run audit:verify-anchors -- --json
 *
 * Exits 1 when a signature is invalid or an anchored chain entry no longer
 * matches, so it can run from cron or an alerting job.
 */
import { verifyAuditAnchors } from "../backend/src/services/auditAnchors";
import { loadBackendEnv } from "./load-env";

loadBackendEnv();

const json = Bun.argv.includes("--json");
try {
  const result = await verifyAuditAnchors();
  if (json) {
    console.log(JSON.stringify(result, null, 2));
  } else if (result.ok) {
    console.log(
      `Audit anchors OK: ${result.files} file(s), ${result.entries} entry/entries, ${result.chains} chain(s).`,
    );
  } else {
    console.error(
      `Audit anchors FAILED: ${result.files} file(s), ${result.entries} entry/entries, ${result.chains} chain(s).`,
    );
    for (const failure of result.failures) {
      console.error(
        `- ${failure.file ?? "anchor"}${failure.chainId ? ` [${failure.chainId}]` : ""}: ${failure.reason}`,
      );
    }
  }
  process.exitCode = result.ok ? 0 : 1;
} catch (error) {
  console.error(`Audit anchor verification failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
}
