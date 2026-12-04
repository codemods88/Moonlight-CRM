import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { apiJson, getTestServer, login, type Session } from "./helpers";

let dana: Session;

beforeAll(async () => {
  dana = await login("dana.whitfield@brightwavesolar.example");
});

afterAll(async () => {
  await getTestServer();
});

type NotificationPayload = {
  unread: number;
  overdueCount: number;
  overdueTasks: { id: string; title: string }[];
  notifications: { id: string; title: string; link: string | null; read: boolean }[];
};

describe("notifications", () => {
  it("creates exactly one durable reminder for a newly overdue task and respects read state", async () => {
    const task = await apiJson<{ record: { id: string } }>(dana, "/api/tasks", {
      method: "POST",
      json: {
        title: "Notification dedupe check",
        dueDate: new Date(Date.now() - 86_400_000).toISOString(),
        assigneeId: dana.userId,
      },
    });

    const first = await apiJson<NotificationPayload>(dana, "/api/notifications");
    const created = first.notifications.filter((row) => row.link === `/tasks?task=${task.record.id}`);
    expect(created).toHaveLength(1);
    expect(created[0].title).toContain("Notification dedupe check");
    expect(created[0].read).toBe(false);

    const second = await apiJson<NotificationPayload>(dana, "/api/notifications");
    expect(second.notifications.filter((row) => row.link === `/tasks?task=${task.record.id}`)).toHaveLength(1);
    expect(second.unread).toBe(first.unread);

    await apiJson(dana, "/api/notifications/read", {
      method: "POST",
      json: { id: created[0].id },
    });
    const third = await apiJson<NotificationPayload>(dana, "/api/notifications");
    expect(third.notifications.find((row) => row.id === created[0].id)?.read).toBe(true);
    expect(third.unread).toBe(first.unread - 1);

    await apiJson(dana, `/api/tasks/${task.record.id}/complete`, { method: "PATCH", json: {} });
  });
});
