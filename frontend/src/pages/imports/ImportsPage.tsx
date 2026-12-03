import { useState } from "react";
import { Link } from "react-router-dom";
import { FileUp, Plus, Upload } from "lucide-react";
import { Drawer, Badge, Button, ErrorState, LoadingState, EmptyState } from "../../components/ui";
import { api } from "../../lib/api";
import { useApi, useTitle } from "../../lib/hooks";
import { formatDate, formatDateTime } from "../../lib/format";

type ImportRow = {
  id: string;
  name: string;
  objectType: string;
  fileName: string | null;
  status: string;
  mode: string;
  newRecords: number;
  updatedRecords: number;
  errors: number;
  importedById: string | null;
  createdAt: string;
  importedBy: { id: string; name: string } | null;
};

type ImportDetail = ImportRow & {
  rowErrors: { id: string; rowNumber: number; message: string; raw: string | null }[];
};

function statusTone(status: string): "success" | "warning" | "danger" | "neutral" {
  if (status === "Complete") return "success";
  if (status === "Completed with errors") return "warning";
  if (status === "Failed") return "danger";
  return "neutral";
}

function objectLabel(objectType: string) {
  if (objectType === "contact") return "Contacts";
  if (objectType === "company") return "Companies";
  if (objectType === "deal") return "Deals";
  if (objectType === "ticket") return "Tickets";
  return objectType;
}

export default function ImportsPage() {
  useTitle("Imports");
  const { data, loading, error, reload } = useApi<{ imports: ImportRow[] }>("/imports");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const detail = useApi<{ import: ImportDetail }>(selectedId ? `/imports/${selectedId}` : null);

  const rows = data?.imports ?? [];

  return (
    <div className="page">
      <div className="page-header">
        <div>
          <h1 className="page-title">
            <Upload size={22} strokeWidth={1.75} style={{ color: "var(--muted)" }} /> Imports
          </h1>
          <p className="page-subtitle">CSV import history for contacts and companies.</p>
        </div>
        <div className="page-actions">
          <Link to="/import/new" className="btn btn-primary">
            <Plus size={16} strokeWidth={2} /> New import
          </Link>
        </div>
      </div>

      <div className="index-card">
        {error ? (
          <ErrorState message={error} onRetry={reload} />
        ) : loading && !data ? (
          <LoadingState label="Loading import history" />
        ) : rows.length === 0 ? (
          <EmptyState
            title="No imports yet"
            message="Upload a CSV to add or update contacts and companies."
            action={
              <Link to="/import/new" className="btn btn-primary">
                Start an import
              </Link>
            }
          />
        ) : (
          <>
            <div className="table-wrap" style={{ maxHeight: "none" }}>
              <table className="data-table" style={{ minWidth: 900 }}>
                <thead>
                  <tr>
                    <th>Name</th>
                    <th>Object</th>
                    <th>Date</th>
                    <th>New records</th>
                    <th>Updated records</th>
                    <th>Errors</th>
                    <th>Status</th>
                    <th>Imported by</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((row) => (
                    <tr key={row.id} onClick={() => setSelectedId(row.id)}>
                      <td>
                        <div className="inline" style={{ gap: 8 }}>
                          <span className="assoc-icon">
                            <FileUp size={14} strokeWidth={1.75} />
                          </span>
                          <span className="cell-strong">{row.name}</span>
                        </div>
                      </td>
                      <td>{objectLabel(row.objectType)}</td>
                      <td className="nowrap muted">{formatDate(row.createdAt)}</td>
                      <td className="mono">{row.newRecords}</td>
                      <td className="mono">{row.updatedRecords}</td>
                      <td className="mono">{row.errors}</td>
                      <td>
                        <Badge tone={statusTone(row.status)}>{row.status}</Badge>
                      </td>
                      <td className="nowrap">{row.importedBy?.name ?? "--"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="mobile-cards">
              {rows.map((row) => (
                <div key={row.id} className="mobile-card" onClick={() => setSelectedId(row.id)}>
                  <div className="mobile-card-top">
                    <div className="mobile-card-name">{row.name}</div>
                    <Badge tone={statusTone(row.status)}>{row.status}</Badge>
                  </div>
                  <div className="mobile-card-sub">
                    {objectLabel(row.objectType)} · {formatDate(row.createdAt)} · {row.importedBy?.name ?? "--"}
                  </div>
                  <div className="inline wrap" style={{ gap: 6, marginTop: 8 }}>
                    <Badge tone="outline">{row.newRecords} new</Badge>
                    <Badge tone="outline">{row.updatedRecords} updated</Badge>
                    <Badge tone={row.errors ? "danger" : "outline"}>{row.errors} errors</Badge>
                  </div>
                </div>
              ))}
            </div>
            <div className="table-footer">
              <span className="small muted">
                {rows.length} import{rows.length === 1 ? "" : "s"}
              </span>
              <Button
                size="sm"
                variant="outline"
                icon={<FileUp size={14} />}
                onClick={() => void api.download("/imports/sample?object=contact", "moonlight-contact-sample.csv")}
              >
                Download sample CSV
              </Button>
            </div>
          </>
        )}
      </div>

      <Drawer
        open={selectedId !== null}
        title={detail.data?.import.name ?? "Import details"}
        subtitle={detail.data ? `${objectLabel(detail.data.import.objectType)} · ${formatDateTime(detail.data.import.createdAt)}` : undefined}
        onClose={() => setSelectedId(null)}
        footer={
          <Button variant="outline" onClick={() => setSelectedId(null)}>
            Close
          </Button>
        }
      >
        {detail.loading && !detail.data ? (
          <LoadingState label="Loading import" />
        ) : detail.error ? (
          <ErrorState message={detail.error} onRetry={detail.reload} />
        ) : detail.data ? (
          <div className="stack gap-16">
            <div className="inline wrap" style={{ gap: 6 }}>
              <Badge tone={statusTone(detail.data.import.status)}>{detail.data.import.status}</Badge>
              <Badge tone="outline">{objectLabel(detail.data.import.objectType)}</Badge>
              <Badge tone="outline">{detail.data.import.mode === "update" ? "Create / update" : "Create only"}</Badge>
            </div>

            <div className="detail-grid">
              <div>
                <div className="detail-item-label">File</div>
                <div className="detail-item-value">{detail.data.import.fileName ?? "--"}</div>
              </div>
              <div>
                <div className="detail-item-label">Imported by</div>
                <div className="detail-item-value">{detail.data.import.importedBy?.name ?? "--"}</div>
              </div>
              <div>
                <div className="detail-item-label">New records</div>
                <div className="detail-item-value">{detail.data.import.newRecords}</div>
              </div>
              <div>
                <div className="detail-item-label">Updated records</div>
                <div className="detail-item-value">{detail.data.import.updatedRecords}</div>
              </div>
              <div>
                <div className="detail-item-label">Errors</div>
                <div className="detail-item-value">{detail.data.import.errors}</div>
              </div>
              <div>
                <div className="detail-item-label">Date</div>
                <div className="detail-item-value">{formatDate(detail.data.import.createdAt)}</div>
              </div>
            </div>

            <div>
              <h3 className="section-title" style={{ fontSize: 13, marginBottom: 8 }}>
                Row errors
              </h3>
              {detail.data.import.rowErrors.length ? (
                <div className="table-scroll">
                  <table className="mapping-table">
                    <thead>
                      <tr>
                        <th>Row</th>
                        <th>Message</th>
                      </tr>
                    </thead>
                    <tbody>
                      {detail.data.import.rowErrors.map((rowError) => (
                        <tr key={rowError.id}>
                          <td className="mono">{rowError.rowNumber}</td>
                          <td>{rowError.message}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <div className="success-box">No row errors. Every record in this import was accepted.</div>
              )}
            </div>
          </div>
        ) : null}
      </Drawer>
    </div>
  );
}
