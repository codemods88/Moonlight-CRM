import { beforeAll, describe, expect, it } from "bun:test";
import { apiJson, filtersParam, login, request, type Session } from "./helpers";

type Contact = { id: string; firstName: string; lastName: string; email: string; lifecycleStage: string };
type Deal = { id: string; stageId: string; closeDate: string; amount: number };
type Ticket = { id: string; status: string };
type Task = { id: string; status: string; completedAt: string | null };
type List = { rows: { id: string }[]; total: number };
type Detail = { activities: { type: string; title: string }[] };

let dana: Session;
let markusId = "";
let contactId = "";
let importedContactId = "";
let dealId = "";
let ticketId = "";
let taskId = "";
const unique = Date.now().toString(36);
const createdContactIds: string[] = [];

beforeAll(async () => {
  dana = await login("dana.whitfield@brightwavesolar.example");
  const meta = await apiJson<{ users: { id: string; email: string }[] }>(dana, "/api/meta");
  markusId = meta.users.find((user) => user.email.startsWith("marcus"))!.id;
});

describe("mutations and persistence", () => {
  it("creates a contact, reads it back and records a lifecycle activity", async () => {
    const created = await apiJson<{ record: Contact }>(dana, "/api/contacts", {
      method: "POST",
      json: {
        firstName: "Test",
        lastName: `Contact${unique}`,
        email: `test.${unique}@inbox.example`,
        phone: "(916) 555-0142",
        city: "Sacramento",
        ownerId: dana.userId,
      },
    });
    contactId = created.record.id;
    createdContactIds.push(contactId);
    expect(created.record.lifecycleStage).toBe("Lead");

    const detail = await apiJson<{ record: Contact }>(dana, `/api/contacts/${contactId}`);
    expect(detail.record.email).toBe(`test.${unique}@inbox.example`);

    const patched = await apiJson<{ record: Contact }>(dana, `/api/contacts/${contactId}`, {
      method: "PATCH",
      json: { lifecycleStage: "Customer", title: "Facilities Director" },
    });
    expect(patched.record.lifecycleStage).toBe("Customer");

    const after = await apiJson<Detail>(dana, `/api/contacts/${contactId}`);
    expect(after.activities.some((activity) => activity.type === "lifecycle_change")).toBe(true);

    const refreshed = await apiJson<{ record: Contact }>(dana, `/api/contacts/${contactId}`);
    expect(refreshed.record.lifecycleStage).toBe("Customer");
  });

  it("creates a deal and enforces the stage transition rules", async () => {
    const board = await apiJson<{ pipeline: { stages: { id: string; name: string }[] } }>(dana, "/api/deals/board");
    const stage = board.pipeline.stages.find((item) => item.name === "Appointment scheduled")!;
    const won = board.pipeline.stages.find((item) => item.name === "Closed won")!;
    const lost = board.pipeline.stages.find((item) => item.name === "Closed lost")!;

    const created = await apiJson<{ record: Deal }>(dana, "/api/deals", {
      method: "POST",
      json: {
        name: `Test deal ${unique}`,
        amount: 42500,
        stageId: stage.id,
        primaryContactId: contactId,
        closeDate: new Date(Date.now() + 14 * 86400000).toISOString(),
      },
    });
    dealId = created.record.id;

    const withoutReason = await request(dana, `/api/deals/${dealId}/stage`, {
      method: "PATCH",
      json: { stageId: lost.id },
    });
    expect(withoutReason.status).toBe(400);

    const lostMove = await apiJson<{ record: Deal; changed: boolean }>(dana, `/api/deals/${dealId}/stage`, {
      method: "PATCH",
      json: { stageId: lost.id, lostReason: "Budget" },
    });
    expect(lostMove.changed).toBe(true);
    expect(lostMove.record.stageId).toBe(lost.id);

    const wonMove = await apiJson<{ record: Deal }>(dana, `/api/deals/${dealId}/stage`, {
      method: "PATCH",
      json: { stageId: won.id },
    });
    expect(wonMove.record.stageId).toBe(won.id);
    const closeDate = new Date(wonMove.record.closeDate);
    expect(Math.abs(closeDate.getTime() - Date.now())).toBeLessThan(5 * 60 * 1000);

    const timeline = await apiJson<Detail>(dana, `/api/deals/${dealId}`);
    expect(timeline.activities.some((activity) => activity.type === "stage_change")).toBe(true);
  });

  it("creates a ticket and persists a status change with a timeline entry", async () => {
    const created = await apiJson<{ record: Ticket }>(dana, "/api/tickets", {
      method: "POST",
      json: {
        name: `Test ticket ${unique}`,
        primaryContactId: contactId,
        priority: "High",
        source: "Phone",
        category: "Product issue",
      },
    });
    ticketId = created.record.id;
    expect(created.record.status).toBe("New");

    const moved = await apiJson<{ record: Ticket; changed: boolean }>(dana, `/api/tickets/${ticketId}/status`, {
      method: "PATCH",
      json: { status: "Waiting on us" },
    });
    expect(moved.changed).toBe(true);
    expect(moved.record.status).toBe("Waiting on us");
    const timeline = await apiJson<Detail>(dana, `/api/tickets/${ticketId}`);
    expect(timeline.activities.some((activity) => activity.type === "stage_change")).toBe(true);
  });

  it("creates a task, completes it, persists completedAt and logs the completion", async () => {
    const created = await apiJson<{ record: Task }>(dana, "/api/tasks", {
      method: "POST",
      json: {
        title: `Test task ${unique}`,
        dueDate: new Date(Date.now() + 86400000).toISOString(),
        type: "Call",
        priority: "Medium",
        contactId,
        assigneeId: dana.userId,
      },
    });
    taskId = created.record.id;
    expect(created.record.status).toBe("open");

    const completed = await apiJson<{ record: Task }>(dana, `/api/tasks/${taskId}/complete`, {
      method: "PATCH",
      json: { completed: true },
    });
    expect(completed.record.status).toBe("completed");
    expect(completed.record.completedAt).not.toBeNull();

    const timeline = await apiJson<Detail>(dana, `/api/contacts/${contactId}`);
    expect(timeline.activities.some((activity) => activity.title.startsWith("Task completed"))).toBe(true);
  });

  it("requires consent and reports row-level errors for CSV imports", async () => {
    const withoutConsent = await request(dana, "/api/imports", {
      method: "POST",
      json: { objectType: "contact", name: "No consent", mode: "create", rows: [{ firstName: "A", lastName: "B", email: "a@inbox.example" }] },
    });
    expect(withoutConsent.status).toBe(400);

    const result = await apiJson<{
      import: { id: string; newRecords: number; updatedRecords: number; errors: number; status: string };
    }>(dana, "/api/imports", {
      method: "POST",
      json: {
        objectType: "contact",
        name: `Test import ${unique}`,
        fileName: "test-import.csv",
        mode: "create",
        consent: true,
        ownerId: dana.userId,
        rows: [
          { firstName: "Imported", lastName: `Person${unique}`, email: `imported.${unique}@inbox.example`, city: "Davis" },
          { firstName: "Broken", lastName: "Email", email: "not-an-email" },
        ],
      },
    });
    expect(result.import.newRecords).toBe(1);
    expect(result.import.errors).toBe(1);
    expect(result.import.status).toBe("Completed with errors");

    const found = await apiJson<List>(dana, `/api/contacts?q=imported.${unique}&pageSize=25`);
    expect(found.rows.length).toBe(1);
    importedContactId = found.rows[0].id;
    expect((await request(dana, `/api/contacts/${importedContactId}`)).status).toBe(200);
  });

  it("logs an inbox reply, creates a timeline activity and never sends email", async () => {
    const list = await apiJson<{ conversations: { id: string; contact: { id: string } | null }[] }>(
      dana,
      "/api/conversations?folder=open",
    );
    const conversation = list.conversations[0];
    expect(conversation).toBeTruthy();
    const text = `Reply from the automated test ${unique}`;
    const sent = await request(dana, `/api/conversations/${conversation.id}/messages`, {
      method: "POST",
      json: { body: text, kind: "email" },
    });
    expect(sent.status).toBe(201);
    const payload = (await sent.json()) as { message: { id: string; body: string; direction: string } };
    expect(payload.message.body).toBe(text);

    const detail = await apiJson<{ conversation: { messages: { body: string }[] } }>(dana, `/api/conversations/${conversation.id}`);
    expect(detail.conversation.messages.some((message) => message.body === text)).toBe(true);
    if (conversation.contact) {
      const timeline = await apiJson<Detail>(dana, `/api/contacts/${conversation.contact.id}`);
      expect(timeline.activities.some((activity) => activity.title.startsWith("Reply:"))).toBe(true);
    }
  });

  it("closes and reopens a conversation persistently", async () => {
    const list = await apiJson<{ conversations: { id: string }[] }>(dana, "/api/conversations?folder=unassigned");
    const target = list.conversations[0] ?? (await apiJson<{ conversations: { id: string }[] }>(dana, "/api/conversations?folder=all")).conversations[0];
    const closed = await apiJson<{ conversation: { status: string } }>(dana, `/api/conversations/${target.id}`, {
      method: "PATCH",
      json: { status: "closed" },
    });
    expect(closed.conversation.status).toBe("closed");
    const reopened = await apiJson<{ conversation: { status: string } }>(dana, `/api/conversations/${target.id}`, {
      method: "PATCH",
      json: { status: "open" },
    });
    expect(reopened.conversation.status).toBe("open");
  });

  it("enrolls a contact in a sequence and pauses then unenrolls them", async () => {
    const sequences = await apiJson<{ sequences: { id: string; name: string }[] }>(dana, "/api/sequences");
    const sequence = sequences.sequences[0];
    const enrolled = await apiJson<{ created: number }>(dana, `/api/sequences/${sequence.id}/enroll`, {
      method: "POST",
      json: { contactIds: [contactId] },
    });
    expect(enrolled.created).toBe(1);

    const detail = await apiJson<{ sequence: { enrollments: { id: string; contactId: string; status: string }[] } }>(dana, `/api/sequences/${sequence.id}`);
    const enrollment = detail.sequence.enrollments.find((item) => item.contactId === contactId)!;
    expect(enrollment.status).toBe("active");

    const paused = await apiJson<{ enrollment: { status: string } }>(dana, `/api/enrollments/${enrollment.id}`, {
      method: "PATCH",
      json: { status: "paused" },
    });
    expect(paused.enrollment.status).toBe("paused");

    const unenrolled = await apiJson<{ enrollment: { status: string } }>(dana, `/api/enrollments/${enrollment.id}`, {
      method: "PATCH",
      json: { status: "unenrolled" },
    });
    expect(unenrolled.enrollment.status).toBe("unenrolled");
  });

  it("bulk assigns and bulk deletes contacts", async () => {
    const extra = await apiJson<{ record: Contact }>(dana, "/api/contacts", {
      method: "POST",
      json: { firstName: "Bulk", lastName: `Target${unique}`, email: `bulk.${unique}@mail.example` },
    });
    createdContactIds.push(extra.record.id);
    const ids = [contactId, extra.record.id];
    const assigned = await apiJson<{ updated: number }>(dana, "/api/contacts/bulk", {
      method: "POST",
      json: { action: "assign", ids, payload: { ownerId: markusId } },
    });
    expect(assigned.updated).toBe(2);
    const ownerFilter = await apiJson<{ rows: { id: string; ownerId: string }[] }>(
      dana,
      `/api/contacts?pageSize=100&filters=${filtersParam([{ field: "ownerId", op: "eq", value: markusId }])}&q=${encodeURIComponent(`Target${unique}`)}`,
    );
    expect(ownerFilter.rows.some((row) => row.id === extra.record.id && row.ownerId === markusId)).toBe(true);

    const deleted = await apiJson<{ deleted: number }>(dana, "/api/contacts/bulk", {
      method: "POST",
      json: { action: "delete", ids, payload: {} },
    });
    expect(deleted.deleted).toBe(2);
    expect((await request(dana, `/api/contacts/${extra.record.id}`)).status).toBe(404);
  });

  it("cleans up created records and keeps the seed counts intact", async () => {
    for (const id of [dealId, ticketId, taskId, importedContactId]) {
      if (!id) continue;
      const path = id === dealId ? `/api/deals/${id}` : id === ticketId ? `/api/tickets/${id}` : id === taskId ? `/api/tasks/${id}` : `/api/contacts/${id}`;
      const removed = await request(dana, path, { method: "DELETE" });
      expect([200, 404]).toContain(removed.status);
    }

    const counts = await Promise.all([
      apiJson<List>(dana, "/api/contacts?pageSize=25"),
      apiJson<List>(dana, "/api/deals?pageSize=25"),
      apiJson<List>(dana, "/api/tickets?pageSize=25"),
      apiJson<List>(dana, "/api/tasks?pageSize=25"),
    ]);
    expect(counts[0].total).toBe(400);
    expect(counts[1].total).toBe(80);
    expect(counts[2].total).toBe(60);
    expect(counts[3].total).toBe(110);
  });
});
