import { useEffect, useMemo, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import {
  ChevronLeft,
  ChevronRight,
  GripVertical,
  LayoutGrid,
  List,
  Plus,
  Search,
  Tags,
  Trash2,
  UserCog,
  X,
} from "lucide-react";
import {
  DndContext,
  KeyboardSensor,
  PointerSensor,
  TouchSensor,
  closestCorners,
  useDroppable,
  useSensor,
  useSensors,
  type DragEndEvent,
} from "@dnd-kit/core";
import {
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { ObjectIndex, type BulkAction, type IndexColumn, type IndexFilter } from "../../components/ObjectIndex";
import {
  Avatar,
  Badge,
  Button,
  ConfirmDialog,
  Drawer,
  ErrorState,
  Field,
  IconButton,
  LoadingState,
  Modal,
  Select,
  TextInput,
  priorityTone,
  statusTone,
} from "../../components/ui";
import { AssignDialog, TicketForm } from "../../components/forms";
import { api, qs } from "../../lib/api";
import { useApi, useDebounced, useTitle } from "../../lib/hooks";
import { useMeta } from "../../lib/meta";
import { useToast } from "../../lib/toast";
import { formatDate, fullName } from "../../lib/format";
import type { Pipeline, Stage, Ticket } from "../../types";

type BoardTicket = Ticket & { daysInStatus: number };
type BoardColumn = { stage: Stage; tickets: BoardTicket[] };
type BoardData = { pipeline: Pipeline | null; columns: BoardColumn[] };

const STATUSES = ["New", "Waiting on contact", "Waiting on us", "Closed"];
const PRIORITIES = ["High", "Medium", "Low"];
const SOURCES = ["Email", "Chat", "Phone", "Form"];
const CATEGORIES = ["Product issue", "Billing issue", "Feature request", "General inquiry"];

export default function TicketsPage() {
  useTitle("Tickets");
  const navigate = useNavigate();
  const toast = useToast();
  const { meta } = useMeta();
  const [params, setParams] = useSearchParams();
  const [view, setView] = useState<"board" | "list">("board");
  const [search, setSearch] = useState("");
  const debouncedSearch = useDebounced(search, 250);
  const [ownerFilter, setOwnerFilter] = useState("");
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [createOpen, setCreateOpen] = useState(false);
  const [listKey, setListKey] = useState(0);
  const [bulkIds, setBulkIds] = useState<string[]>([]);
  const [assignOpen, setAssignOpen] = useState(false);
  const [editOpen, setEditOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [editValues, setEditValues] = useState({ status: "", priority: "" });
  const [columns, setColumns] = useState<BoardColumn[]>([]);

  useEffect(() => {
    if (params.get("create") === "ticket") {
      setCreateOpen(true);
      const next = new URLSearchParams(params);
      next.delete("create");
      setParams(next, { replace: true });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const boardPath =
    view === "board"
      ? `/tickets/board${qs({ q: debouncedSearch || undefined, ownerId: ownerFilter || undefined })}`
      : null;
  const { data, loading, error, reload } = useApi<BoardData>(boardPath, [debouncedSearch, ownerFilter]);

  useEffect(() => {
    if (data) setColumns(data.columns);
  }, [data]);

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 150, tolerance: 8 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  const stageNames = useMemo(() => (data?.columns ?? columns).map((column) => column.stage.name), [data, columns]);

  const moveTicket = async (ticketId: string, status: string) => {
    if (!status) return;
    const previous = columns;
    const source = previous.find((column) => column.tickets.some((ticket) => ticket.id === ticketId));
    const ticket = source?.tickets.find((item) => item.id === ticketId);
    if (!source || !ticket || source.stage.name === status) return;
    setColumns((current) =>
      current.map((column) => {
        if (column.stage.name === source.stage.name) {
          return { ...column, tickets: column.tickets.filter((item) => item.id !== ticketId) };
        }
        if (column.stage.name === status) {
          return { ...column, tickets: [{ ...ticket, status, daysInStatus: 0 }, ...column.tickets] };
        }
        return column;
      }),
    );
    try {
      await api.patch(`/tickets/${ticketId}/status`, { status });
      toast.success(`Ticket moved to ${status}.`);
    } catch (err) {
      setColumns(previous);
      toast.error(err instanceof Error ? err.message : "Could not move that ticket. The board was restored.");
    }
  };

  const onDragEnd = (event: DragEndEvent) => {
    const { active, over } = event;
    if (!over) return;
    const activeId = String(active.id);
    const overId = String(over.id);
    const source = columns.find((column) => column.tickets.some((ticket) => ticket.id === activeId));
    const target = overId.startsWith("stage:")
      ? columns.find((column) => column.stage.name === overId.slice(6))
      : columns.find((column) => column.tickets.some((ticket) => ticket.id === overId));
    if (!source || !target) return;
    void moveTicket(activeId, target.stage.name);
  };

  const runBulk = async (action: string, payload: Record<string, unknown>) => {
    setBusy(true);
    try {
      await api.post("/tickets/bulk", { action, ids: bulkIds, payload });
      toast.success(action === "delete" ? "Tickets deleted." : "Tickets updated.");
      setAssignOpen(false);
      setEditOpen(false);
      setDeleteOpen(false);
      setBulkIds([]);
      setListKey((value) => value + 1);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "That bulk action failed.");
    } finally {
      setBusy(false);
    }
  };

  const listColumns: IndexColumn<Ticket>[] = [
    {
      key: "name",
      label: "Ticket name",
      sortKey: "name",
      render: (row) => (
        <div className="inline" style={{ gap: 8 }}>
          <span className="assoc-icon">
            <Tags size={14} />
          </span>
          <span className="cell-strong truncate-cell">{row.name}</span>
        </div>
      ),
    },
    {
      key: "status",
      label: "Ticket status",
      sortKey: "status",
      render: (row) => <Badge tone={statusTone(row.status)}>{row.status}</Badge>,
    },
    {
      key: "priority",
      label: "Priority",
      sortKey: "priority",
      render: (row) => <Badge tone={priorityTone(row.priority)}>{row.priority}</Badge>,
    },
    {
      key: "owner",
      label: "Ticket owner",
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
    { key: "source", label: "Source", sortKey: "source", render: (row) => row.source },
    {
      key: "contact",
      label: "Associated contact",
      sortKey: "contact",
      render: (row) =>
        row.primaryContact ? (
          <span className="truncate-cell">
            {row.primaryContact.firstName} {row.primaryContact.lastName}
          </span>
        ) : (
          <span className="muted">--</span>
        ),
    },
    { key: "category", label: "Category", sortKey: "category", render: (row) => <Badge tone="outline">{row.category}</Badge> },
  ];

  const filters: IndexFilter[] = [
    { key: "ownerId", label: "Owner", options: meta.users.map((user) => ({ value: user.id, label: user.name })) },
    { key: "status", label: "Status", options: STATUSES.map((status) => ({ value: status, label: status })) },
    { key: "priority", label: "Priority", options: PRIORITIES.map((priority) => ({ value: priority, label: priority })) },
    { key: "source", label: "Source", options: SOURCES.map((source) => ({ value: source, label: source })) },
    { key: "category", label: "Category", options: CATEGORIES.map((category) => ({ value: category, label: category })) },
  ];

  const bulkActions: BulkAction<Ticket>[] = [
    { key: "assign", label: "Assign", icon: <UserCog size={14} />, onClick: (ids) => { setBulkIds(ids); setAssignOpen(true); } },
    {
      key: "edit",
      label: "Edit",
      onClick: (ids) => {
        setBulkIds(ids);
        setEditValues({ status: "", priority: "" });
        setEditOpen(true);
      },
    },
    {
      key: "export",
      label: "Export",
      onClick: (ids) => {
        void api.download(`/tickets/export${qs({ ids: ids.join(",") })}`, "moonlight-tickets.csv");
      },
    },
    { key: "delete", label: "Delete", danger: true, icon: <Trash2 size={14} />, onClick: (ids) => { setBulkIds(ids); setDeleteOpen(true); } },
  ];

  const viewToggle = (
    <div className="view-toggle">
      <button type="button" className={view === "board" ? "active" : ""} onClick={() => setView("board")}>
        <LayoutGrid size={15} /> Board
      </button>
      <button type="button" className={view === "list" ? "active" : ""} onClick={() => setView("list")}>
        <List size={15} /> List
      </button>
    </div>
  );

  const overlays = (
    <>
      <Drawer open={createOpen} title="Create ticket" subtitle="Log a support request for Brightwave Solar" onClose={() => setCreateOpen(false)} wide>
        <TicketForm
          onCancel={() => setCreateOpen(false)}
          onSaved={() => {
            setCreateOpen(false);
            if (view === "board") reload();
            else setListKey((value) => value + 1);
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
        title={`Edit ${bulkIds.length} ticket${bulkIds.length === 1 ? "" : "s"}`}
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
                  ...(editValues.status ? { status: editValues.status } : {}),
                  ...(editValues.priority ? { priority: editValues.priority } : {}),
                })
              }
            >
              Save changes
            </Button>
          </>
        }
      >
        <div className="form-stack">
          <Field label="Status">
            <Select value={editValues.status} onChange={(event) => setEditValues({ ...editValues, status: event.target.value })}>
              <option value="">Leave unchanged</option>
              {STATUSES.map((status) => (
                <option key={status} value={status}>
                  {status}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Priority">
            <Select value={editValues.priority} onChange={(event) => setEditValues({ ...editValues, priority: event.target.value })}>
              <option value="">Leave unchanged</option>
              {PRIORITIES.map((priority) => (
                <option key={priority} value={priority}>
                  {priority}
                </option>
              ))}
            </Select>
          </Field>
        </div>
      </Modal>

      <ConfirmDialog
        open={deleteOpen}
        title={`Delete ${bulkIds.length} ticket${bulkIds.length === 1 ? "" : "s"}?`}
        message="The tickets will be removed from lists and reports. Their timeline history stays in the database."
        confirmLabel="Delete tickets"
        loading={busy}
        onCancel={() => setDeleteOpen(false)}
        onConfirm={() => void runBulk("delete", {})}
      />
    </>
  );

  if (view === "list") {
    return (
      <>
        <ObjectIndex<Ticket>
          key={listKey}
          objectType="ticket"
          title="Tickets"
          totalLabel="tickets"
          titleIcon={<Tags size={22} strokeWidth={1.75} style={{ color: "var(--muted)" }} />}
          endpoint="/tickets"
          columns={listColumns}
          filters={filters}
          defaultSort="createDate"
          defaultDir="desc"
          createLabel="Create ticket"
          onCreate={() => setCreateOpen(true)}
          onImport={() => navigate("/import/new")}
          onRowClick={() => undefined}
          onOpenRecord={(row) => `/tickets/${row.id}`}
          rowLabel={(row) => row.name}
          rowSubtitle={(row) => `${row.status} · ${row.priority} priority`}
          columnsStorageKey="tickets"
          bulkActions={bulkActions}
          emptyTitle="No tickets yet"
          headerExtras={viewToggle}
          renderPreview={(row) => (
            <div className="stack gap-12">
              <div>
                <div className="strong">{row.name}</div>
                <div className="small muted">
                  {row.category} · {row.source}
                </div>
              </div>
              <div className="detail-grid">
                <div>
                  <div className="detail-item-label">Status</div>
                  <div className="detail-item-value">{row.status}</div>
                </div>
                <div>
                  <div className="detail-item-label">Priority</div>
                  <div className="detail-item-value">{row.priority}</div>
                </div>
                <div>
                  <div className="detail-item-label">Owner</div>
                  <div className="detail-item-value">{row.owner?.name ?? "--"}</div>
                </div>
                <div>
                  <div className="detail-item-label">Contact</div>
                  <div className="detail-item-value">{row.primaryContact ? fullName(row.primaryContact) : "--"}</div>
                </div>
                <div>
                  <div className="detail-item-label">Company</div>
                  <div className="detail-item-value">{row.company?.name ?? "--"}</div>
                </div>
                <div>
                  <div className="detail-item-label">Created</div>
                  <div className="detail-item-value">{formatDate(row.createdAt)}</div>
                </div>
              </div>
              {row.description ? <p className="small">{row.description}</p> : null}
            </div>
          )}
          renderMobileCard={(row) => (
            <div>
              <div className="mobile-card-top">
                <div>
                  <div className="mobile-card-name">{row.name}</div>
                  <div className="mobile-card-sub">
                    {row.category} · {formatDate(row.createdAt)}
                  </div>
                </div>
                <Badge tone={statusTone(row.status)}>{row.status}</Badge>
              </div>
              <div className="inline wrap" style={{ gap: 6, marginTop: 8 }}>
                <Badge tone={priorityTone(row.priority)}>{row.priority}</Badge>
                <Badge tone="outline">{row.owner?.name ?? "Unassigned"}</Badge>
              </div>
            </div>
          )}
        />
        {overlays}
      </>
    );
  }

  const totalTickets = columns.reduce((sum, column) => sum + column.tickets.length, 0);

  return (
    <div className="page">
      <div className="page-header">
        <div>
          <div className="inline" style={{ gap: 8 }}>
            <h1 className="page-title">
              <Tags size={22} strokeWidth={1.75} style={{ color: "var(--muted)" }} />
              Tickets
            </h1>
            <Badge tone="neutral">{data ? `${totalTickets} tickets` : "…"}</Badge>
          </div>
          <div className="page-subtitle">Brightwave Solar support pipeline. Status changes are logged to each ticket timeline.</div>
        </div>
        <div className="page-actions">
          {viewToggle}
          <Button variant="primary" icon={<Plus size={16} strokeWidth={2} />} onClick={() => setCreateOpen(true)}>
            New ticket
          </Button>
        </div>
      </div>

      <div className="board-toolbar">
        <div className="search-strip" style={{ width: 280 }}>
          <Search size={16} className="search-strip-icon" strokeWidth={1.75} />
          <input
            className="input"
            placeholder="Search tickets"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            aria-label="Search tickets"
          />
          {search ? (
            <button
              type="button"
              aria-label="Clear search"
              onClick={() => setSearch("")}
              style={{ position: "absolute", right: 8, top: 9, border: 0, background: "none", cursor: "pointer", color: "var(--muted)" }}
            >
              <X size={14} />
            </button>
          ) : null}
        </div>
        <Select value={ownerFilter} onChange={(event) => setOwnerFilter(event.target.value)} style={{ width: 200 }} aria-label="Filter by owner">
          <option value="">All ticket owners</option>
          {meta.users.map((user) => (
            <option key={user.id} value={user.id}>
              {user.name}
            </option>
          ))}
        </Select>
        <span className="spacer" />
        <span className="tiny muted">Drag a card or use the stage picker to change status.</span>
      </div>

      {error ? (
        <div className="card card-pad">
          <ErrorState message={error} onRetry={reload} />
        </div>
      ) : loading && !data ? (
        <div className="card card-pad">
          <LoadingState label="Loading support board" />
        </div>
      ) : columns.length === 0 ? (
        <div className="card card-pad">
          <div className="empty-state">
            <h3>No support pipeline configured</h3>
            <p>Add a ticket pipeline in Settings to use the board.</p>
          </div>
        </div>
      ) : (
        <DndContext sensors={sensors} collisionDetection={closestCorners} onDragEnd={onDragEnd}>
          <div className="board-shell">
            {columns.map((column) => (
              <BoardColumnView
                key={column.stage.id}
                column={column}
                stageNames={stageNames}
                collapsed={collapsed.has(column.stage.name)}
                onToggle={() =>
                  setCollapsed((current) => {
                    const next = new Set(current);
                    if (next.has(column.stage.name)) next.delete(column.stage.name);
                    else next.add(column.stage.name);
                    return next;
                  })
                }
                onMove={(ticketId, status) => void moveTicket(ticketId, status)}
              />
            ))}
          </div>
        </DndContext>
      )}
      {overlays}
    </div>
  );
}

function BoardColumnView({
  column,
  stageNames,
  collapsed,
  onToggle,
  onMove,
}: {
  column: BoardColumn;
  stageNames: string[];
  collapsed: boolean;
  onToggle: () => void;
  onMove: (ticketId: string, status: string) => void;
}) {
  const { setNodeRef, isOver } = useDroppable({ id: `stage:${column.stage.name}` });

  if (collapsed) {
    return (
      <div className="board-col collapsed">
        <div className="board-col-header">
          <button type="button" className="icon-btn" onClick={onToggle} aria-label={`Expand ${column.stage.name}`}>
            <ChevronRight size={15} />
          </button>
          <div style={{ writingMode: "vertical-rl", marginTop: 8, fontSize: 12, fontWeight: 600, color: "var(--heading)" }}>
            {column.stage.name} · {column.tickets.length}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="board-col" style={{ width: 280, minWidth: 280 }}>
      <div className="board-col-header">
        <div className="row-between">
          <span className="board-col-title">
            {column.stage.name}
            <span className="board-col-count">{column.tickets.length}</span>
          </span>
          <IconButton label={`Collapse ${column.stage.name}`} onClick={onToggle}>
            <ChevronLeft size={15} />
          </IconButton>
        </div>
        <div className="board-col-total">{column.stage.probability ? `${column.stage.probability}% probability` : "Support status"}</div>
      </div>
      <div ref={setNodeRef} className={`board-col-cards ${isOver ? "board-drop-active" : ""}`}>
        <SortableContext items={column.tickets.map((ticket) => ticket.id)} strategy={verticalListSortingStrategy}>
          {column.tickets.map((ticket) => (
            <SortableTicketCard key={ticket.id} ticket={ticket} stageNames={stageNames} onMove={onMove} />
          ))}
        </SortableContext>
        {column.tickets.length === 0 ? <div className="board-empty">No tickets in this stage</div> : null}
      </div>
    </div>
  );
}

function SortableTicketCard({
  ticket,
  stageNames,
  onMove,
}: {
  ticket: BoardTicket;
  stageNames: string[];
  onMove: (ticketId: string, status: string) => void;
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: ticket.id });
  const style = { transform: CSS.Transform.toString(transform), transition };

  return (
    <div ref={setNodeRef} style={style} className={`deal-card ${isDragging ? "dragging" : ""}`}>
      <div className="row-between" style={{ alignItems: "flex-start", gap: 6 }}>
        <div className="inline" style={{ gap: 4, minWidth: 0, alignItems: "flex-start" }}>
          <button
            type="button"
            className="icon-btn drag-handle"
            style={{ width: 20, height: 20, marginTop: 1 }}
            aria-label={`Drag ${ticket.name}`}
            {...attributes}
            {...listeners}
          >
            <GripVertical size={14} />
          </button>
          <Link to={`/tickets/${ticket.id}`} className="deal-card-name" style={{ color: "var(--heading)", minWidth: 0 }}>
            {ticket.name}
          </Link>
        </div>
        <Badge tone={priorityTone(ticket.priority)}>{ticket.priority}</Badge>
      </div>
      <div className="deal-card-meta">Created {formatDate(ticket.createdAt)}</div>
      <div className="deal-card-meta">
        {ticket.owner ? (
          <>
            <Avatar name={ticket.owner.name} image={ticket.owner.image} size={18} />
            <span className="truncate">{ticket.owner.name}</span>
          </>
        ) : (
          "Unassigned"
        )}
      </div>
      <div className="deal-card-footer">
        <span className="tiny muted">{ticket.daysInStatus}d in status</span>
        <span className="tiny muted">{ticket.category}</span>
      </div>
      <select
        className="select move-stage"
        value={ticket.status}
        aria-label={`Move ${ticket.name} to stage`}
        onPointerDown={(event) => event.stopPropagation()}
        onKeyDown={(event) => event.stopPropagation()}
        onChange={(event) => onMove(ticket.id, event.target.value)}
      >
        {stageNames.map((status) => (
          <option key={status} value={status}>
            {status}
          </option>
        ))}
      </select>
    </div>
  );
}
