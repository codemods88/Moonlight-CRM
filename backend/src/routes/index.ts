import { Hono } from "hono";
import meta from "./meta";
import views from "./views";
import contacts from "./contacts";
import companies from "./companies";
import deals from "./deals";
import tickets from "./tickets";
import tasks from "./tasks";
import activities from "./activities";
import search from "./search";
import notifications from "./notifications";
import conversations from "./conversations";
import sequences from "./sequences";
import templates from "./templates";
import reports from "./reports";
import settings from "./settings";
import imports from "./imports";
import account from "./account";
import { getSessionUser, toSafeUser } from "../lib/http";
import { prisma } from "../lib/prisma";

const api = new Hono();

api.get("/health", (c) => c.json({ ok: true, app: "Moonlight CRM" }));

api.get("/me", async (c) => {
  const session = await getSessionUser(c);
  if (!session) return c.json({ user: null }, 401);
  const team = session.user.teamId
    ? await prisma.team.findUnique({ where: { id: session.user.teamId }, select: { id: true, name: true } })
    : null;
  return c.json({
    user: {
      ...toSafeUser(session.user),
      team,
      company: "Brightwave Solar",
    },
  });
});

api.route("/", meta);
api.route("/", views);
api.route("/", contacts);
api.route("/", companies);
api.route("/", deals);
api.route("/", tickets);
api.route("/", tasks);
api.route("/", activities);
api.route("/", search);
api.route("/", notifications);
api.route("/", conversations);
api.route("/", sequences);
api.route("/", templates);
api.route("/", reports);
api.route("/", settings);
api.route("/", imports);
api.route("/", account);

export default api;
