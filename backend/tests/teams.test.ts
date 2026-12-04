import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { apiJson, login, request, type Session } from "./helpers";

const run = Date.now().toString(36);
const teamName = `Lifecycle ${run}`;
const renamedTeam = `Renamed ${run}`;
const DANA = "dana.whitfield@brightwavesolar.example";
const PRIYA = "priya.raman@brightwavesolar.example";

let admin: Session;
let member: Session;
let originalTeamId: string | null = null;
let teamId = "";

afterAll(async () => {
  if (!admin || !member) return;
  if (teamId) {
    await request(admin, `/api/settings/teams/${teamId}`, { method: "DELETE" }).catch(() => undefined);
  }
  if (originalTeamId) {
    await request(admin, `/api/settings/users/${member.userId}`, {
      method: "PATCH",
      json: { teamId: originalTeamId },
    }).catch(() => undefined);
  }
});

describe("team lifecycle", () => {
  beforeAll(async () => {
    admin = await login(DANA);
    member = await login(PRIYA);
    const settings = await apiJson<{ users: { id: string; team: { id: string } | null }[] }>(
      admin,
      "/api/settings",
    );
    originalTeamId = settings.users.find((user) => user.id === member.userId)?.team?.id ?? null;
  });

  it("creates, renames and assigns a lead who belongs to the team", async () => {
    const created = await apiJson<{ team: { id: string; name: string; lead: { id: string } | null } }>(
      admin,
      "/api/settings/teams",
      { method: "POST", json: { name: teamName, description: "Lifecycle verification" } },
    );
    teamId = created.team.id;
    expect(created.team.name).toBe(teamName);
    expect(created.team.lead).toBeNull();

    const renamed = await apiJson<{ team: { id: string; name: string; description: string | null } }>(
      admin,
      `/api/settings/teams/${teamId}`,
      { method: "PATCH", json: { name: renamedTeam, description: "Updated description" } },
    );
    expect(renamed.team).toMatchObject({ id: teamId, name: renamedTeam, description: "Updated description" });

    const duplicate = await request(admin, `/api/settings/teams/${teamId}`, {
      method: "PATCH",
      json: { name: "Residential Sales" },
    });
    expect(duplicate.status).toBe(400);

    const notMember = await request(admin, `/api/settings/teams/${teamId}`, {
      method: "PATCH",
      json: { leadId: admin.userId },
    });
    expect(notMember.status).toBe(400);

    await apiJson(admin, `/api/settings/users/${member.userId}`, {
      method: "PATCH",
      json: { teamId },
    });
    const led = await apiJson<{ team: { lead: { id: string; name: string } | null } }>(
      admin,
      `/api/settings/teams/${teamId}`,
      { method: "PATCH", json: { leadId: member.userId } },
    );
    expect(led.team.lead).toEqual({ id: member.userId, name: member.name });

    const settings = await apiJson<{
      teams: { id: string; lead: { id: string } | null }[];
      users: { id: string; team: { name: string } | null }[];
    }>(admin, "/api/settings");
    expect(settings.teams.find((team) => team.id === teamId)?.lead?.id).toBe(member.userId);
    expect(settings.users.find((user) => user.id === member.userId)?.team?.name).toBe(renamedTeam);
  });

  it("blocks non-admins and clears the lead when the lead leaves the team", async () => {
    const forbidden = await request(member, `/api/settings/teams/${teamId}`, {
      method: "PATCH",
      json: { name: "Member rename" },
    });
    expect(forbidden.status).toBe(403);
    const forbiddenDelete = await request(member, `/api/settings/teams/${teamId}`, { method: "DELETE" });
    expect(forbiddenDelete.status).toBe(403);

    await apiJson(admin, `/api/settings/users/${member.userId}`, {
      method: "PATCH",
      json: { teamId: null },
    });
    const settings = await apiJson<{
      teams: { id: string; lead: { id: string } | null }[];
      users: { id: string; team: { id: string } | null }[];
    }>(admin, "/api/settings");
    expect(settings.teams.find((team) => team.id === teamId)?.lead).toBeNull();
    expect(settings.users.find((user) => user.id === member.userId)?.team).toBeNull();

    await apiJson(admin, `/api/settings/users/${member.userId}`, {
      method: "PATCH",
      json: { teamId },
    });
  });

  it("deletes a team, unassigns its members and records the audit entry", async () => {
    const deleted = await apiJson<{ ok: boolean; membersUnassigned: number }>(
      admin,
      `/api/settings/teams/${teamId}`,
      { method: "DELETE" },
    );
    expect(deleted).toEqual({ ok: true, membersUnassigned: 1 });

    const settings = await apiJson<{
      teams: { id: string }[];
      users: { id: string; team: { id: string } | null }[];
    }>(admin, "/api/settings");
    expect(settings.teams.some((team) => team.id === teamId)).toBe(false);
    expect(settings.users.find((user) => user.id === member.userId)?.team).toBeNull();

    const again = await request(admin, `/api/settings/teams/${teamId}`, { method: "DELETE" });
    expect(again.status).toBe(404);

    const audit = await apiJson<{ rows: { action: string; entityId: string | null }[] }>(
      admin,
      "/api/settings/audit?action=team.deleted&pageSize=25",
    );
    expect(audit.rows.some((row) => row.action === "team.deleted" && row.entityId === teamId)).toBe(true);
    teamId = "";
  });
});
