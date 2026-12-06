import { LockKeyhole } from "lucide-react";
import { Link } from "react-router-dom";

export function MailOperationsGate({
  title = "Mail Operations requires Growth",
}: {
  title?: string;
}) {
  return (
    <div className="page">
      <div className="page-header">
        <div>
          <h1 className="page-title">
            <LockKeyhole size={22} strokeWidth={1.75} style={{ color: "var(--muted)" }} />
            {title}
          </h1>
          <div className="page-subtitle">Advanced shared-inbox operations are not included in Core.</div>
        </div>
      </div>
      <div className="card" style={{ maxWidth: 720 }}>
        <h2 style={{ marginTop: 0 }}>Upgrade to Growth to unlock this area</h2>
        <p className="muted" style={{ lineHeight: 1.6 }}>
          Growth adds shared-inbox routing, SLA tracking, sequences, mailbox retention, quarantine review,
          mailbox exports and fair-use sending controls. Basic mailbox connect, read, reply and send stay
          available on Core.
        </p>
        <p className="muted" style={{ lineHeight: 1.6 }}>
          Ask a Super Admin to assign the Growth plan to this workspace.
        </p>
        <Link to="/inbox" className="btn btn-outline">
          Go to Inbox
        </Link>
      </div>
    </div>
  );
}
