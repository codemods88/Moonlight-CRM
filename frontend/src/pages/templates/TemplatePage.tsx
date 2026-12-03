import { Link, useNavigate, useParams } from "react-router-dom";
import { ArrowLeft, Mail } from "lucide-react";
import { ErrorState, LoadingState } from "../../components/ui";
import { TemplateDetail } from "./TemplatesPage";
import { useApi, useTitle } from "../../lib/hooks";
import type { EmailTemplate } from "../../types";

export default function TemplatePage() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const { data, loading, error, reload } = useApi<{ template: EmailTemplate }>(id ? `/templates/${id}` : null);
  const template = data?.template;
  useTitle(template?.name ?? "Template");

  if (loading && !data) return <LoadingState label="Loading template" />;
  if (error || !template) {
    return (
      <div className="page">
        <ErrorState message={error ?? "That template could not be found."} onRetry={reload} />
        <div style={{ textAlign: "center" }}>
          <Link to="/templates" className="btn btn-outline">
            Back to templates
          </Link>
        </div>
      </div>
    );
  }

  return (
    <div className="page">
      <Link to="/templates" className="record-back">
        <ArrowLeft size={15} strokeWidth={1.75} /> Templates
      </Link>
      <div className="page-header">
        <div>
          <h1 className="page-title">
            <Mail size={22} strokeWidth={1.75} style={{ color: "var(--muted)" }} /> {template.name}
          </h1>
          <div className="page-subtitle">Template details, variables and preview. Emails are logged only, never sent.</div>
        </div>
      </div>

      <TemplateDetail
        template={template}
        onChanged={reload}
        hideOpen
        onDeleted={() => navigate("/templates")}
      />
    </div>
  );
}
