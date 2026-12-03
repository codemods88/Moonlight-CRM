import { Link } from "react-router-dom";
import { Compass } from "lucide-react";
import { useTitle } from "../lib/hooks";

export default function NotFoundPage() {
  useTitle("Page not found");
  return (
    <div className="login-page">
      <div className="login-card" style={{ textAlign: "center" }}>
        <div style={{ display: "flex", justifyContent: "center", marginBottom: 12, color: "var(--orange)" }}>
          <Compass size={40} strokeWidth={1.5} />
        </div>
        <h1 className="login-title" style={{ marginBottom: 8 }}>
          Page not found
        </h1>
        <p className="muted" style={{ marginBottom: 20 }}>
          We couldn&apos;t find that page in Moonlight CRM.
        </p>
        <Link to="/contacts" className="btn btn-primary">
          Go to Contacts
        </Link>
      </div>
    </div>
  );
}
