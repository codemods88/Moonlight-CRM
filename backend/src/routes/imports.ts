import { Hono } from "hono";
import { prisma } from "../lib/prisma";
import { handleRouteError, jsonError, requireUser } from "../lib/http";
import { audit, ensureUser } from "../services/recordWrite";
import { boolValue, enumValue, optionalEnum, optionalString, requiredString } from "../lib/validate";
import { LEAD_STATUSES, LIFECYCLE_STAGES } from "../seed/dataset";
import { createActivity } from "../services/activity";

const imports = new Hono();

const OBJECT_TYPES = ["contact", "company"] as const;

type ImportRow = Record<string, string>;

const SAMPLE_CONTACTS = [
  ["First name", "Last name", "Email", "Phone", "Job title", "City", "Company", "Lifecycle stage", "Lead status"],
  ["Nora", "Ellison", "nora.ellison@inbox.example", "(916) 555-0142", "Homeowner", "Folsom", "", "Lead", "New"],
  ["Caleb", "Moreno", "caleb.moreno@inbox.example", "(530) 555-0118", "Homeowner", "Davis", "", "Lead", "Open"],
];

const SAMPLE_COMPANIES = [
  ["Company name", "Website", "Phone", "Industry", "City", "Employees"],
  ["Northgate Solar Retail.example", "northgate-solar.example", "(916) 555-0177", "Retail", "Sacramento", "48"],
];

imports.get("/imports/sample", async (c) => {
  try {
    await requireUser(c);
    const objectType = c.req.query("object") === "company" ? "company" : "contact";
    const rows = objectType === "company" ? SAMPLE_COMPANIES : SAMPLE_CONTACTS;
    const csv = rows.map((row) => row.map((cell) => (/[",\n]/.test(cell) ? `"${cell.replace(/"/g, '""')}"` : cell)).join(",")).join("\n");
    return new Response(csv, {
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="moonlight-${objectType}-sample.csv"`,
      },
    });
  } catch (error) {
    return handleRouteError(c, error);
  }
});

imports.get("/imports", async (c) => {
  try {
    await requireUser(c);
    const rows = await prisma.import.findMany({
      orderBy: { createdAt: "desc" },
      include: { importedBy: { select: { id: true, name: true } } },
    });
    return c.json({ imports: rows });
  } catch (error) {
    return handleRouteError(c, error);
  }
});

imports.get("/imports/:id", async (c) => {
  try {
    await requireUser(c);
    const row = await prisma.import.findUnique({
      where: { id: c.req.param("id") },
      include: {
        importedBy: { select: { id: true, name: true } },
        rowErrors: { orderBy: { rowNumber: "asc" } },
      },
    });
    if (!row) return jsonError(c, 404, "That import could not be found.");
    return c.json({ import: row });
  } catch (error) {
    return handleRouteError(c, error);
  }
});

imports.post("/imports", async (c) => {
  try {
    const { user } = await requireUser(c);
    const body = await c.req.json().catch(() => ({}));
    if (body.consent !== true) {
      return jsonError(c, 400, "Confirm that you have consent to import these records.");
    }
    const objectType = enumValue(body.objectType, OBJECT_TYPES, "Object");
    const name = requiredString(body.name, "Import name", 120);
    const mode = enumValue(body.mode ?? "create", ["create", "update"] as const, "Import mode");
    const ownerId = await ensureUser(body.ownerId ?? user.id);
    const rows: ImportRow[] = Array.isArray(body.rows) ? body.rows : [];
    if (!rows.length) return jsonError(c, 400, "Add at least one row to import.");
    if (rows.length > 2000) return jsonError(c, 400, "Import 2,000 rows or fewer at a time.");

    const errors: { rowNumber: number; message: string; raw: string }[] = [];
    let created = 0;
    let updated = 0;
    const touched: { recordId: string; companyId?: string | null; label: string; action: "created" | "updated" }[] = [];

    const existingEmails = new Set(
      (await prisma.contact.findMany({ select: { email: true } })).map((row) => row.email.toLowerCase()),
    );
    const existingCompanies = await prisma.company.findMany({ where: { deletedAt: null }, select: { id: true, name: true } });
    const companiesByName = new Map(existingCompanies.map((company) => [company.name.toLowerCase(), company.id]));

    for (let index = 0; index < rows.length; index += 1) {
      const row = rows[index];
      const rowNumber = index + 2;
      try {
        if (objectType === "contact") {
          const firstName = requiredString(row.firstName ?? row["First name"], "First name", 80);
          const lastName = requiredString(row.lastName ?? row["Last name"], "Last name", 80);
          const email = requiredString(row.email ?? row.Email, "Email", 200).toLowerCase();
          if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error("Email address is invalid.");
          const city = optionalString(row.city, "City", 80) ?? "Sacramento";
          const lifecycleStage = optionalEnum(row.lifecycleStage, LIFECYCLE_STAGES, "Lifecycle stage") ?? "Lead";
          const leadStatus = optionalEnum(row.leadStatus, LEAD_STATUSES, "Lead status") ?? "New";
          const companyName = optionalString(row.companyName ?? row.company, "Company", 160);
          const companyId = companyName ? companiesByName.get(companyName.toLowerCase()) ?? null : null;
          const existing = await prisma.contact.findFirst({ where: { email } });
          if (existing) {
            if (mode === "update") {
              await prisma.contact.update({
                where: { id: existing.id },
                data: {
                  firstName,
                  lastName,
                  phone: optionalString(row.phone, "Phone", 40),
                  title: optionalString(row.title, "Job title", 120),
                  city,
                  lifecycleStage,
                  leadStatus,
                  companyId: companyId ?? existing.companyId,
                  userModified: true,
                },
              });
              if (companyId) {
                await prisma.contactCompany.upsert({
                  where: { contactId_companyId: { contactId: existing.id, companyId } },
                  create: { contactId: existing.id, companyId, isPrimary: true },
                  update: { isPrimary: true },
                });
              }
              updated += 1;
              touched.push({ recordId: existing.id, companyId, label: name, action: "updated" });
            } else {
              throw new Error("A contact with this email already exists.");
            }
          } else {
            const record = await prisma.contact.create({
              data: {
                firstName,
                lastName,
                email,
                phone: optionalString(row.phone, "Phone", 40),
                title: optionalString(row.title, "Job title", 120),
                city,
                state: optionalString(row.state, "State", 40) ?? "CA",
                address: optionalString(row.address, "Address", 200),
                isHomeowner: boolValue(row.isHomeowner, !companyId),
                lifecycleStage,
                leadStatus,
                ownerId,
                companyId,
                companies: companyId ? { create: [{ companyId, isPrimary: true }] } : undefined,
              },
            });
            existingEmails.add(email);
            created += 1;
            touched.push({ recordId: record.id, companyId, label: name, action: "created" });
          }
        } else {
          const companyName = requiredString(row.name ?? row["Company name"], "Company name", 140);
          const domain =
            optionalString(row.domain, "Website", 140) ??
            `${companyName.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "")}.example`;
          const existing = existingCompanies.find((company) => company.name.toLowerCase() === companyName.toLowerCase());
          if (existing) {
            if (mode === "update") {
              await prisma.company.update({
                where: { id: existing.id },
                data: {
                  domain,
                  phone: optionalString(row.phone, "Phone", 40),
                  industry: optionalString(row.industry, "Industry", 80) ?? "Retail",
                  city: optionalString(row.city, "City", 80) ?? "Sacramento",
                  ownerId,
                  userModified: true,
                },
              });
              updated += 1;
              touched.push({ recordId: existing.id, label: name, action: "updated" });
            } else {
              throw new Error("A company with this name already exists.");
            }
          } else {
            const record = await prisma.company.create({
              data: {
                name: companyName,
                domain,
                phone: optionalString(row.phone, "Phone", 40),
                industry: optionalString(row.industry, "Industry", 80) ?? "Retail",
                city: optionalString(row.city, "City", 80) ?? "Sacramento",
                state: "CA",
                ownerId,
              },
            });
            companiesByName.set(companyName.toLowerCase(), record.id);
            existingCompanies.push({ id: record.id, name: companyName });
            created += 1;
            touched.push({ recordId: record.id, label: name, action: "created" });
          }
        }
      } catch (error) {
        errors.push({
          rowNumber,
          message: error instanceof Error ? error.message : "Row could not be imported.",
          raw: JSON.stringify(row),
        });
      }
    }

    const status = created + updated === 0 ? "Failed" : errors.length ? "Completed with errors" : "Complete";
    const importRecord = await prisma.import.create({
      data: {
        name,
        objectType,
        fileName: optionalString(body.fileName, "File name", 200),
        status,
        mode,
        newRecords: created,
        updatedRecords: updated,
        errors: errors.length,
        importedById: user.id,
        rowErrors: {
          create: errors.slice(0, 500).map((error) => ({
            rowNumber: error.rowNumber,
            message: error.message,
            raw: error.raw,
          })),
        },
      },
      include: { rowErrors: true, importedBy: { select: { id: true, name: true } } },
    });

    for (const item of touched.slice(0, 500)) {
      await createActivity({
        type: "note",
        title: `${item.action === "created" ? "Imported" : "Updated by import"} — ${item.label}`,
        body: `${item.action === "created" ? "Created" : "Updated"} from CSV import "${name}".`,
        ownerId: user.id,
        associations: [
          { recordType: objectType, recordId: item.recordId },
          ...(item.companyId ? [{ recordType: "company" as const, recordId: item.companyId }] : []),
        ],
      });
    }

    await audit(
      user.id,
      "import.completed",
      "import",
      importRecord.id,
      `Imported ${name}: ${created} new, ${updated} updated, ${errors.length} errors`,
    );
    return c.json({ import: importRecord }, 201);
  } catch (error) {
    return handleRouteError(c, error);
  }
});

export default imports;
