import { currentWorkspaceId, prisma, prismaUnscoped, runWithWorkspace } from "../lib/prisma";
import { advanceDueSequence } from "./sequenceRunner";
import { hasEntitlement } from "./entitlements";

let running = false;

/** Advances every active sequence in the current workspace. */
export async function runDueSequences(actorId: string) {
  if (!(await hasEntitlement(currentWorkspaceId(), "mail.operations"))) {
    return { sequences: 0, advanced: 0, completed: 0 };
  }
  const sequences = await prisma.sequence.findMany({
    where: { status: "active" },
    select: { id: true, name: true },
  });
  let advanced = 0;
  let completed = 0;
  for (const sequence of sequences) {
    const result = await advanceDueSequence(sequence.id, actorId);
    advanced += result?.advanced ?? 0;
    completed += result?.completed ?? 0;
  }
  return { sequences: sequences.length, advanced, completed };
}

/** Runs due sequence steps for all workspaces on a coarse interval. */
export function startSequenceScheduler() {
  if (process.env.SEQUENCE_SCHEDULER === "off") return () => undefined;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      const workspaces = await prismaUnscoped.workspace.findMany({ select: { id: true } });
      for (const workspace of workspaces) {
        await runWithWorkspace(workspace.id, async () => {
          const actor = await prisma.user.findFirst({
            where: { role: { in: ["super_admin", "admin"] }, disabledAt: null },
            select: { id: true },
          });
          if (actor) await runDueSequences(actor.id);
        });
      }
    } catch (error) {
      console.error("[scheduler]", error instanceof Error ? error.message : error);
    } finally {
      running = false;
    }
  };
  const timer = setInterval(() => void tick(), 5 * 60_000);
  timer.unref?.();
  return () => clearInterval(timer);
}
