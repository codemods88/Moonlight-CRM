import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { Database } from "bun:sqlite";
import { apiJson, getTestServer, login, request, type Session } from "./helpers";

type Contact = { id: string; firstName: string; lastName: string; email: string };
type Sequence = { id: string; name: string; status: string };
type Enrollment = { id: string; currentStep: number; status: string; lastActivityAt: string | null };
type Detail = {
  sequence: Sequence & { enrollments: Enrollment[]; steps: { id: string; order: number }[] };
};
type Advance = { advanced: number; completed: number; enrollments: number };

let dana: Session;
let dbPath = "";
const unique = Date.now().toString(36);

beforeAll(async () => {
  dana = await login("dana.whitfield@brightwavesolar.example");
  dbPath = (await getTestServer()).dbPath;
});

afterAll(() => {
  // The API owns the temp database; getTestServer removes it on process exit.
});

async function createContact(label: string): Promise<Contact> {
  const created = await apiJson<{ record: Contact }>(dana, "/api/contacts", {
    method: "POST",
    json: {
      firstName: "Sequence",
      lastName: `${label}${unique}`,
      email: `sequence.${label}.${unique}@inbox.example`,
      city: "Sacramento",
      ownerId: dana.userId,
    },
  });
  return created.record;
}

async function createSequence(name: string): Promise<Sequence> {
  const created = await apiJson<{ sequence: Sequence }>(dana, "/api/sequences", {
    method: "POST",
    json: { name: `${name} ${unique}`, description: "Runner test" },
  });
  await apiJson(dana, `/api/sequences/${created.sequence.id}`, {
    method: "PATCH",
    json: { status: "active" },
  });
  return created.sequence;
}

async function addStep(sequenceId: string, payload: Record<string, unknown>) {
  await apiJson(dana, `/api/sequences/${sequenceId}/steps`, { method: "POST", json: payload });
}

async function enroll(sequenceId: string, contactId: string) {
  await apiJson(dana, `/api/sequences/${sequenceId}/enroll`, {
    method: "POST",
    json: { contactIds: [contactId] },
  });
}

function queryDb<T>(sql: string, ...params: string[]): T[] {
  const db = new Database(dbPath, { readonly: true });
  const rows = db.query(sql).all(...params) as T[];
  db.close();
  return rows;
}

describe("sequence execution simulation", () => {
  it("advances one due step, logs an activity, and is idempotent until the next delay", async () => {
    const contact = await createContact("one");
    const sequence = await createSequence("Runner cadence");
    await addStep(sequence.id, {
      type: "automated_email",
      delayDays: 0,
      subject: "Welcome to Brightwave Solar",
      body: "Hi {{first_name}}, thanks for reaching out.",
    });
    await addStep(sequence.id, {
      type: "call_task",
      delayDays: 3,
      taskTitle: "Call about battery sizing",
      notes: "Ask about the main panel.",
    });
    await enroll(sequence.id, contact.id);

    const first = await apiJson<Advance>(dana, `/api/sequences/${sequence.id}/advance`, { method: "POST", json: {} });
    expect(first.advanced).toBe(1);
    expect(first.completed).toBe(0);

    const detail = await apiJson<Detail>(dana, `/api/sequences/${sequence.id}`);
    const enrollment = detail.sequence.enrollments.find((item) => item.status === "active")!;
    expect(enrollment.currentStep).toBe(2);
    expect(enrollment.lastActivityAt).not.toBeNull();

    const contactDetail = await apiJson<{ activities: { type: string; title: string }[] }>(
      dana,
      `/api/contacts/${contact.id}`,
    );
    expect(contactDetail.activities.some((activity) => activity.title === "Welcome to Brightwave Solar")).toBe(true);

    const tasks = queryDb<{ title: string; type: string }>(
      "SELECT title, type FROM Task WHERE contactId = ?",
      contact.id,
    );
    expect(tasks).toHaveLength(0);

    const second = await apiJson<Advance>(dana, `/api/sequences/${sequence.id}/advance`, { method: "POST", json: {} });
    expect(second).toEqual({ advanced: 0, completed: 0, enrollments: 0 });

    const audits = queryDb<{ action: string; metadata: string }>(
      "SELECT action, metadata FROM AuditLog WHERE entityId = ?",
      sequence.id,
    );
    const processed = audits.find((row) => row.action === "sequence.steps_processed");
    expect(processed).toBeTruthy();
    expect(JSON.parse(processed!.metadata).advanced).toBe(1);
  });

  it("creates a follow-up task and completes an enrollment on its final step", async () => {
    const contact = await createContact("two");
    const sequence = await createSequence("Task cadence");
    await addStep(sequence.id, {
      type: "general_task",
      delayDays: 0,
      taskTitle: "Send the savings summary",
      notes: "Use the winter rate card.",
    });
    await enroll(sequence.id, contact.id);

    const result = await apiJson<Advance>(dana, `/api/sequences/${sequence.id}/advance`, { method: "POST", json: {} });
    expect(result.advanced).toBe(1);
    expect(result.completed).toBe(1);

    const detail = await apiJson<Detail>(dana, `/api/sequences/${sequence.id}`);
    const enrollment = detail.sequence.enrollments[0];
    expect(enrollment.status).toBe("completed");
    expect(enrollment.currentStep).toBe(2);

    const tasks = queryDb<{ title: string; type: string; status: string }>(
      "SELECT title, type, status FROM Task WHERE contactId = ?",
      contact.id,
    );
    expect(tasks).toHaveLength(1);
    expect(tasks[0]).toMatchObject({ title: "Send the savings summary", type: "To-do", status: "open" });

    const third = await apiJson<Advance>(dana, `/api/sequences/${sequence.id}/advance`, { method: "POST", json: {} });
    expect(third.advanced).toBe(0);
  });

  it("refuses to process a paused sequence", async () => {
    const created = await apiJson<{ sequence: Sequence }>(dana, "/api/sequences", {
      method: "POST",
      json: { name: `Paused cadence ${unique}` },
    });
    const response = await request(dana, `/api/sequences/${created.sequence.id}/advance`, {
      method: "POST",
      json: {},
    });
    expect(response.status).toBe(400);
    expect(await response.text()).toContain("Activate this sequence");
  });
});
