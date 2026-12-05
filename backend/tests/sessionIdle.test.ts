import { describe, expect, it } from "bun:test";
import { prismaUnscoped } from "../src/lib/prisma";
import { sessionIdlePolicy } from "../src/lib/sessionPolicy";
import { apiJson, login, request, type Session } from "./helpers";

const DANA = "dana.whitfield@brightwavesolar.example";

async function currentSessionId(session: Session): Promise<string> {
  const data = await apiJson<{ sessions: { id: string; current: boolean }[] }>(
    session,
    "/api/account/sessions",
  );
  const current = data.sessions.find((row) => row.current);
  if (!current) throw new Error("The signed-in session was not listed.");
  return current.id;
}

describe("idle session expiry", () => {
  it("publishes an idle deadline and an earlier warning window", async () => {
    const session = await login(DANA);
    const me = await apiJson<{
      sessionPolicy: { idleTimeoutSeconds: number; warningSeconds: number };
    }>(session, "/api/me");

    expect(me.sessionPolicy.idleTimeoutSeconds).toBeGreaterThanOrEqual(300);
    expect(me.sessionPolicy.warningSeconds).toBeGreaterThan(0);
    expect(me.sessionPolicy.warningSeconds).toBeLessThan(me.sessionPolicy.idleTimeoutSeconds);
  });

  it("touches lastActiveAt when an active session makes a request", async () => {
    const session = await login(DANA);
    const sessionId = await currentSessionId(session);
    const before = new Date(Date.now() - 2 * 60_000);
    await prismaUnscoped.session.update({ where: { id: sessionId }, data: { lastActiveAt: before } });

    expect((await request(session, "/api/me")).status).toBe(200);

    const after = await prismaUnscoped.session.findUniqueOrThrow({
      where: { id: sessionId },
      select: { lastActiveAt: true },
    });
    expect(after.lastActiveAt.getTime()).toBeGreaterThan(before.getTime());
  });

  it("revokes only the idle session at the deadline", async () => {
    const idle = await login(DANA);
    const active = await login(DANA);
    const idleId = await currentSessionId(idle);
    const activeId = await currentSessionId(active);
    const old = new Date(Date.now() - (sessionIdlePolicy().idleTimeoutSeconds + 5) * 1000);

    await prismaUnscoped.session.update({ where: { id: idleId }, data: { lastActiveAt: old } });

    expect((await request(idle, "/api/me")).status).toBe(401);
    expect(await prismaUnscoped.session.findUnique({ where: { id: idleId } })).toBeNull();
    expect((await request(active, "/api/me")).status).toBe(200);
    expect(await prismaUnscoped.session.findUnique({ where: { id: activeId } })).not.toBeNull();
  });
});
