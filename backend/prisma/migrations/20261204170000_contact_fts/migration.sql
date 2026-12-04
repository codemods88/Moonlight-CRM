-- Full-text contact search. SQLite FTS5 keeps a separate index in sync with
-- Contact rows through triggers, scoped by workspaceId.
CREATE VIRTUAL TABLE IF NOT EXISTS "ContactFts" USING fts5(
  contactId UNINDEXED,
  workspaceId UNINDEXED,
  firstName,
  lastName,
  email,
  company
);

INSERT INTO "ContactFts" (contactId, workspaceId, firstName, lastName, email, company)
SELECT c.id, COALESCE(c.workspaceId, ''), c.firstName, c.lastName, c.email, COALESCE(co.name, '')
FROM "Contact" c
LEFT JOIN "Company" co ON co.id = c.companyId
WHERE NOT EXISTS (SELECT 1 FROM "ContactFts" f WHERE f.contactId = c.id);

CREATE TRIGGER IF NOT EXISTS "ContactFts_ai" AFTER INSERT ON "Contact" BEGIN
  INSERT INTO "ContactFts" (contactId, workspaceId, firstName, lastName, email, company)
  VALUES (new.id, COALESCE(new.workspaceId, ''), new.firstName, new.lastName, new.email,
    COALESCE((SELECT name FROM "Company" WHERE id = new.companyId), ''));
END;

CREATE TRIGGER IF NOT EXISTS "ContactFts_au" AFTER UPDATE ON "Contact" BEGIN
  DELETE FROM "ContactFts" WHERE contactId = old.id;
  INSERT INTO "ContactFts" (contactId, workspaceId, firstName, lastName, email, company)
  VALUES (new.id, COALESCE(new.workspaceId, ''), new.firstName, new.lastName, new.email,
    COALESCE((SELECT name FROM "Company" WHERE id = new.companyId), ''));
END;

CREATE TRIGGER IF NOT EXISTS "ContactFts_ad" AFTER DELETE ON "Contact" BEGIN
  DELETE FROM "ContactFts" WHERE contactId = old.id;
END;
