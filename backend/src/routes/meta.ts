import { Hono } from "hono";
import { prisma } from "../lib/prisma";
import { requireUser } from "../lib/http";
import { LEAD_STATUSES, LIFECYCLE_STAGES, PRIORITIES } from "../seed/dataset";

const meta = new Hono();

meta.get("/meta", async (c) => {
  await requireUser(c);
  const [users, teams, pipelines, queues, companies] = await Promise.all([
    prisma.user.findMany({
      select: { id: true, name: true, email: true, image: true, role: true, jobTitle: true, teamId: true },
      orderBy: { name: "asc" },
    }),
    prisma.team.findMany({ orderBy: { name: "asc" } }),
    prisma.pipeline.findMany({ include: { stages: { orderBy: { order: "asc" } } }, orderBy: { name: "asc" } }),
    prisma.taskQueue.findMany({ orderBy: { name: "asc" } }),
    prisma.company.findMany({
      where: { deletedAt: null },
      select: { id: true, name: true, city: true },
      orderBy: { name: "asc" },
    }),
  ]);

  return c.json({
    users,
    teams,
    pipelines,
    queues,
    companies,
    lifecycleStages: LIFECYCLE_STAGES,
    leadStatuses: LEAD_STATUSES,
    priorities: PRIORITIES,
    lostReasons: ["Went with a competitor", "Budget", "Timing", "Roof not suitable", "No response"],
  });
});

export default meta;
