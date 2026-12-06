import { Hono } from "hono";
import { handleRouteError, requireWorkspace } from "../lib/http";
import { requireMailboxAccess } from "../lib/mailboxAccess";
import { requireEntitlement } from "../services/entitlements";
import { audit } from "../services/recordWrite";
import { buildMailboxExport } from "../services/mailboxExport";

const mailboxExport = new Hono();

/**
 * A mailbox-wide compliance export. Manage access is required because the ZIP
 * includes every conversation, message body and clean attachment in the
 * mailbox, regardless of assignment.
 */
mailboxExport.get("/mailboxes/:id/export", async (c) => {
  try {
    const { user, workspaceId } = await requireWorkspace(c);
    await requireEntitlement(c, "mail.operations");
    const mailboxId = c.req.param("id");
    await requireMailboxAccess(user, mailboxId, "manage");
    const { stream, metadata } = await buildMailboxExport(mailboxId, { workspaceId });

    await audit(
      user.id,
      "mailbox.exported",
      "mailbox",
      mailboxId,
      `Exported mailbox ${metadata.mailbox.email}`,
      metadata.counts,
    );

    return new Response(stream, {
      headers: {
        "Content-Type": "application/zip",
        "Content-Disposition": `attachment; filename="${metadata.filename}"`,
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
        "X-Export-Manifest-SHA256": metadata.manifestSha256,
      },
    });
  } catch (error) {
    return handleRouteError(c, error);
  }
});

export default mailboxExport;
