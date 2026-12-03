import { useEffect, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { Building2, Trash2, UserCog } from "lucide-react";
import { ObjectIndex, type BulkAction, type IndexColumn, type IndexFilter } from "../../components/ObjectIndex";
import { Drawer, Avatar, Badge, Button, ConfirmDialog, Field, Modal, Select } from "../../components/ui";
import { AssignDialog, CompanyForm } from "../../components/forms";
import { api, qs } from "../../lib/api";
import { useTitle } from "../../lib/hooks";
import { useMeta } from "../../lib/meta";
import { useToast } from "../../lib/toast";
import { formatDate, formatNumber } from "../../lib/format";
import type { Company } from "../../types";

const INDUSTRIES = [
  "Agriculture",
  "Automotive",
  "Construction",
  "Education",
  "Financial services",
  "Fitness",
  "Food & beverage",
  "Healthcare",
  "Hospitality",
  "Logistics",
  "Manufacturing",
  "Nonprofit",
  "Property management",
  "Retail",
  "Self storage",
  "Veterinary care",
];

const CITIES = [
  "Sacramento",
  "Elk Grove",
  "Roseville",
  "Folsom",
  "Davis",
  "Rocklin",
  "West Sacramento",
  "Rancho Cordova",
  "Woodland",
  "Lodi",
  "Auburn",
  "Vacaville",
  "Stockton",
];

export default function CompaniesPage() {
  useTitle("Companies");
  const navigate = useNavigate();
  const toast = useToast();
  const { meta } = useMeta();
  const [params, setParams] = useSearchParams();
  const [createOpen, setCreateOpen] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  const [bulkIds, setBulkIds] = useState<string[]>([]);
  const [assignOpen, setAssignOpen] = useState(false);
  const [editOpen, setEditOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [editValues, setEditValues] = useState({ industry: "", city: "", ownerId: "" });

  useEffect(() => {
    if (params.get("create") === "company") {
      setCreateOpen(true);
      const next = new URLSearchParams(params);
      next.delete("create");
      setParams(next, { replace: true });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const runBulk = async (action: string, payload: Record<string, unknown>) => {
    setBusy(true);
    try {
      await api.post("/companies/bulk", { action, ids: bulkIds, payload });
      toast.success(action === "delete" ? "Companies deleted." : "Companies updated.");
      setAssignOpen(false);
      setEditOpen(false);
      setDeleteOpen(false);
      setBulkIds([]);
      setReloadKey((value) => value + 1);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "That bulk action failed.");
    } finally {
      setBusy(false);
    }
  };

  const columns: IndexColumn<Company>[] = [
    {
      key: "name",
      label: "Company name",
      sortKey: "name",
      render: (row) => (
        <div className="inline" style={{ gap: 8 }}>
          <Avatar name={row.name} size={26} />
          <span className="cell-strong">{row.name}</span>
        </div>
      ),
    },
    {
      key: "owner",
      label: "Company owner",
      sortKey: "owner",
      render: (row) => (
        <span className="owner-cell">
          <Avatar name={row.owner?.name ?? "--"} size={22} />
          <span className="truncate">{row.owner?.name ?? "--"}</span>
        </span>
      ),
    },
    {
      key: "createDate",
      label: "Create date",
      sortKey: "createDate",
      render: (row) => <span className="nowrap muted">{formatDate(row.createdAt)}</span>,
    },
    { key: "phone", label: "Phone number", sortKey: "phone", render: (row) => <span className="nowrap">{row.phone ?? "--"}</span> },
    {
      key: "lastActivity",
      label: "Last activity date",
      sortKey: "lastActivity",
      render: (row) => <span className="nowrap muted">{row.lastActivityAt ? formatDate(row.lastActivityAt) : "--"}</span>,
    },
    { key: "city", label: "City", sortKey: "city", render: (row) => row.city },
    { key: "industry", label: "Industry", sortKey: "industry", render: (row) => <Badge tone="outline">{row.industry}</Badge> },
    {
      key: "contacts",
      label: "Associated contacts",
      sortKey: "contacts",
      render: (row) => <span className="mono">{formatNumber(row._count?.contacts ?? 0)}</span>,
    },
  ];

  const filters: IndexFilter[] = [
    { key: "ownerId", label: "Owner", options: meta.users.map((user) => ({ value: user.id, label: user.name })) },
    { key: "industry", label: "Industry", options: INDUSTRIES.map((industry) => ({ value: industry, label: industry })) },
    { key: "city", label: "City", options: CITIES.map((city) => ({ value: city, label: city })) },
  ];

  const bulkActions: BulkAction<Company>[] = [
    { key: "assign", label: "Assign", icon: <UserCog size={14} />, onClick: (ids) => { setBulkIds(ids); setAssignOpen(true); } },
    {
      key: "edit",
      label: "Edit",
      onClick: (ids) => {
        setBulkIds(ids);
        setEditValues({ industry: "", city: "", ownerId: "" });
        setEditOpen(true);
      },
    },
    {
      key: "export",
      label: "Export",
      onClick: (ids) => {
        void api.download(`/companies/export${qs({ ids: ids.join(",") })}`, "moonlight-companies.csv");
      },
    },
    { key: "delete", label: "Delete", danger: true, icon: <Trash2 size={14} />, onClick: (ids) => { setBulkIds(ids); setDeleteOpen(true); } },
  ];

  return (
    <>
      <ObjectIndex<Company>
        key={reloadKey}
        objectType="company"
        title="Companies"
        totalLabel="companies"
        titleIcon={<Building2 size={22} strokeWidth={1.75} style={{ color: "var(--muted)" }} />}
        endpoint="/companies"
        columns={columns}
        filters={filters}
        defaultSort="name"
        defaultDir="asc"
        createLabel="Create company"
        onCreate={() => setCreateOpen(true)}
        onImport={() => navigate("/import/new")}
        onRowClick={() => undefined}
        onOpenRecord={(row) => `/companies/${row.id}`}
        rowLabel={(row) => row.name}
        rowSubtitle={(row) => `${row.city} · ${row.industry}`}
        columnsStorageKey="companies"
        bulkActions={bulkActions}
        emptyTitle="No companies yet"
        renderPreview={(row) => (
          <div className="stack gap-12">
            <div className="inline" style={{ gap: 12 }}>
              <Avatar name={row.name} size={46} />
              <div>
                <div className="strong">{row.name}</div>
                <div className="small muted">{row.domain}</div>
              </div>
            </div>
            <div className="detail-grid">
              <div>
                <div className="detail-item-label">Industry</div>
                <div className="detail-item-value">{row.industry}</div>
              </div>
              <div>
                <div className="detail-item-label">Location</div>
                <div className="detail-item-value">
                  {row.city}, {row.state}
                </div>
              </div>
              <div>
                <div className="detail-item-label">Phone</div>
                <div className="detail-item-value">{row.phone ?? "--"}</div>
              </div>
              <div>
                <div className="detail-item-label">Owner</div>
                <div className="detail-item-value">{row.owner?.name ?? "--"}</div>
              </div>
              <div>
                <div className="detail-item-label">Associated contacts</div>
                <div className="detail-item-value">{row._count?.contacts ?? 0}</div>
              </div>
              <div>
                <div className="detail-item-label">Created</div>
                <div className="detail-item-value">{formatDate(row.createdAt)}</div>
              </div>
            </div>
          </div>
        )}
        renderMobileCard={(row) => (
          <div>
            <div className="mobile-card-top">
              <div>
                <div className="mobile-card-name">{row.name}</div>
                <div className="mobile-card-sub">
                  {row.city} · {row.industry}
                </div>
              </div>
              <Badge tone="neutral">{row._count?.contacts ?? 0} contacts</Badge>
            </div>
            <div className="inline wrap" style={{ gap: 6, marginTop: 8 }}>
              <Badge tone="outline">{row.owner?.name ?? "Unassigned"}</Badge>
              <span className="tiny muted">{row.phone ?? "No phone"}</span>
            </div>
          </div>
        )}
      />

      <Drawer open={createOpen} title="Create company" subtitle="Add a company to Brightwave Solar" onClose={() => setCreateOpen(false)} wide>
        <CompanyForm
          onCancel={() => setCreateOpen(false)}
          onSaved={() => {
            setCreateOpen(false);
            setReloadKey((value) => value + 1);
          }}
        />
      </Drawer>

      <AssignDialog
        open={assignOpen}
        onClose={() => setAssignOpen(false)}
        saving={busy}
        onAssign={(ownerId) => void runBulk("assign", { ownerId })}
      />

      <Modal
        open={editOpen}
        title={`Edit ${bulkIds.length} compan${bulkIds.length === 1 ? "y" : "ies"}`}
        onClose={() => setEditOpen(false)}
        footer={
          <>
            <Button variant="outline" onClick={() => setEditOpen(false)}>
              Cancel
            </Button>
            <Button
              variant="primary"
              loading={busy}
              onClick={() =>
                void runBulk("edit", {
                  ...(editValues.industry ? { industry: editValues.industry } : {}),
                  ...(editValues.city ? { city: editValues.city } : {}),
                  ...(editValues.ownerId ? { ownerId: editValues.ownerId } : {}),
                })
              }
            >
              Save changes
            </Button>
          </>
        }
      >
        <div className="form-stack">
          <Field label="Industry">
            <Select value={editValues.industry} onChange={(event) => setEditValues({ ...editValues, industry: event.target.value })}>
              <option value="">Leave unchanged</option>
              {INDUSTRIES.map((industry) => (
                <option key={industry} value={industry}>
                  {industry}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="City">
            <Select value={editValues.city} onChange={(event) => setEditValues({ ...editValues, city: event.target.value })}>
              <option value="">Leave unchanged</option>
              {CITIES.map((city) => (
                <option key={city} value={city}>
                  {city}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Company owner">
            <Select value={editValues.ownerId} onChange={(event) => setEditValues({ ...editValues, ownerId: event.target.value })}>
              <option value="">Leave unchanged</option>
              {meta.users.map((user) => (
                <option key={user.id} value={user.id}>
                  {user.name}
                </option>
              ))}
            </Select>
          </Field>
        </div>
      </Modal>

      <ConfirmDialog
        open={deleteOpen}
        title={`Delete ${bulkIds.length} compan${bulkIds.length === 1 ? "y" : "ies"}?`}
        message="The companies will be removed from lists and reports. Associated contacts stay in the CRM but are unlinked from the company."
        confirmLabel="Delete companies"
        loading={busy}
        onCancel={() => setDeleteOpen(false)}
        onConfirm={() => void runBulk("delete", {})}
      />
    </>
  );
}
