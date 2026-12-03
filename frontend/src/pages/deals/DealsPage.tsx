import { useEffect, useMemo, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import {
  closestCorners,
  DndContext,
  KeyboardSensor,
  PointerSensor,
  TouchSensor,
  useDroppable,
  useSensor,
  useSensors,
  type DragEndEvent,
} from "@dnd-kit/core";
import { SortableContext, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import {
  ChevronLeft,
  ChevronRight,
  Columns3,
  Handshake,
  LayoutGrid,
  List,
  Plus,
  Settings2,
  SlidersHorizontal,
  Trash2,
  UserCog,
} from "lucide-react";
import { ObjectIndex, type BulkAction, type IndexColumn, type IndexFilter } from "../../components/ObjectIndex";
import {
  Avatar,
  Badge,
  Button,
  ConfirmDialog,
  Drawer,
  Dropdown,
  ErrorState,
  Field,
  IconButton,
  LoadingState,
  Modal,
  Select,
  priorityTone,
  statusTone,
} from "../../components/ui";
import { AssignDialog, DealForm } from "../../components/forms";
import { api, qs } from "../../lib/api";
import { useApi, useDebounced, useTitle } from "../../lib/hooks";
import { useMeta } from "../../lib/meta";
import { useToast } from "../../lib/toast";
import { formatDate, formatMoney, formatRelativeActivity } from "../../lib/format";
import type { Deal, Pipeline, Stage } from "../../types";

type BoardDeal = Deal & { updatedAt?: string; lastActivityAt?: string | null };
type BoardColumn = { stage: Stage; deals: BoardDeal[]; count: number; total: number; weightedTotal: number };
type BoardResponse = { pipeline: Pipeline; columns: BoardColumn[] };

type PendingLost = { dealId: string; stageId: string; stageName: string } | null;

const SORTS = [
  { value: "closeDate", label: "Close date" },
  { value: "amount", label: "Amount" },
  { value: "name", label: "Deal name" },
];

export default function DealsPage() {
  useTitle("Deals");
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const toast = useToast();
  const { meta } = useMeta();

  const [mode, setMode] = useState<"board" | "list">("board");
  const [search, setSearch] = useState("");
  const debouncedSearch = useDebounced(search, 250);
  const [ownerId, setOwnerId] = useState("");
  const [sort, setSort] = useState("closeDate");
  const [columns, setColumns] = useState<BoardColumn[]>([]);
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [cardOptions, setCardOptions] = useState({ company: true, owner: true, lastActivity: true });
  const [createOpen, setCreateOpen] = useState(false);
  const [pendingLost, setPendingLost] = useState<PendingLost>(null);
  const [lostReason, setLostReason] = useState("");
  const [savingLost, setSavingLost] = useState(false);
  const [listKey, setListKey] = useState(0);
  const [bulkIds, setBulkIds] = useState<string[]>([]);
  const [assignOpen, setAssignOpen] = useState(false);
  const [editOpen, setEditOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [bulkBusy, setBulkBusy] = useState(false);
  const [editValues, setEditValues] = useState({ priority: "Medium", ownerId: "" });

  const board = useApi<BoardResponse>(
    mode === "board"
      ? `/deals/board${qs({ q: debouncedSearch || undefined, ownerId: ownerId || undefined })}`
      : null,
  );

  useEffect(() => {
    if (board.data) setColumns(board.data.columns);
  }, [board.data]);

  useEffect(() => {
    if (params.get("create") === "deal") {
      setCreateOpen(true);
      const next = new URLSearchParams(params);
      next.delete("create");
      setParams(next, { replace: true });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    setEditValues((current) => ({ ...current, ownerId: current.ownerId || meta.users[0]?.id || "" }));
  }, [meta.users]);

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 160, tolerance: 6 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  const sortDeals = (deals: BoardDeal[]) => {
    const copy = [...deals];
    if (sort === "amount") return copy.sort((a, b) => b.amount - a.amount);
    if (sort === "name") return copy.sort((a, b) => a.name.localeCompare(b.name));
    return copy.sort((a, b) => new Date(a.closeDate).getTime() - new Date(b.closeDate).getTime());
  };

  const moveDealLocal = (dealId: string, fromStageId: string, toStageId: string) => {
    setColumns((current) => {
      const source = current.find((column) => column.stage.id === fromStageId);
      const deal = source?.deals.find((item) => item.id === dealId);
      if (!source || !deal) return current;
      return current.map((column) => {
        if (column.stage.id === fromStageId) {
          return { ...column, deals: column.deals.filter((item) => item.id !== dealId) };
        }
        if (column.stage.id === toStageId) {
          const moved = { ...deal, stageId: toStageId };
          return { ...column, deals: [moved, ...column.deals] };
        }
        return column;
      });
    });
  };

  const saveStage = async (dealId: string, stageId: string, reason?: string | null) => {
    const stageName = board.data?.pipeline.stages.find((stage) => stage.id === stageId)?.name ?? "the new stage";
    try {
      await api.patch(`/deals/${dealId}/stage`, { stageId, lostReason: reason ?? null });
      toast.success(`Deal moved to ${stageName}.`);
      board.reload();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "The stage change could not be saved.");
      board.reload();
    }
  };

  const handleDragEnd = (event: DragEndEvent) => {
    if (!event.over) return;
    const dealId = String(event.active.id);
    const overId = String(event.over.id);
    const source = columns.find((column) => column.deals.some((deal) => deal.id === dealId));
    const target = columns.find(
      (column) => column.stage.id === overId || column.deals.some((deal) => deal.id === overId),
    );
    if (!source || !target || source.stage.id === target.stage.id) return;
    if (target.stage.isClosedLost) {
      setPendingLost({ dealId, stageId: target.stage.id, stageName: target.stage.name });
      setLostReason("");
      return;
    }
    moveDealLocal(dealId, source.stage.id, target.stage.id);
    void saveStage(dealId, target.stage.id);
  };

  const totalCount = columns.reduce((sum, column) => sum + column.deals.length, 0);
  const grandTotal = columns.reduce((sum, column) => sum + column.deals.reduce((value, deal) => value + deal.amount, 0), 0);

  const toggleCollapsed = (stageId: string) => {
    setCollapsed((current) => {
      const next = new Set(current);
      if (next.has(stageId)) next.delete(stageId);
      else next.add(stageId);
      return next;
    });
  };

  const runBulk = async (action: string, payload: Record<string, unknown>) => {
    setBulkBusy(true);
    try {
      await api.post("/deals/bulk", { action, ids: bulkIds, payload });
      toast.success(action === "delete" ? "Deals deleted." : "Deals updated.");
      setAssignOpen(false);
      setEditOpen(false);
      setDeleteOpen(false);
      setBulkIds([]);
      setListKey((value) => value + 1);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "That bulk action failed.");
    } finally {
      setBulkBusy(false);
    }
  };

  const listColumns: IndexColumn<Deal>[] = [
    {
      key: "name",
      label: "Deal name",
      sortKey: "name",
      render: (row) => <span className="cell-strong truncate-cell">{row.name}</span>,
    },
    {
      key: "stage",
      label: "Deal stage",
      sortKey: "stage",
      render: (row) => <Badge tone={statusTone(row.stage?.name)}>{row.stage?.name ?? "--"}</Badge>,
    },
    {
      key: "closeDate",
      label: "Close date",
      sortKey: "closeDate",
      render: (row) => <span className="nowrap">{formatDate(row.closeDate)}</span>,
    },
    {
      key: "owner",
      label: "Deal owner",
      sortKey: "owner",
      render: (row) => (
        <span className="owner-cell">
          <Avatar name={row.owner?.name ?? "--"} size={22} />
          <span className="truncate">{row.owner?.name ?? "--"}</span>
        </span>
      ),
    },
    {
      key: "amount",
      label: "Amount",
      sortKey: "amount",
      render: (row) => (
        <span className="nowrap mono" style={{ fontWeight: 500, color: "var(--heading)" }}>
          {formatMoney(row.amount)}
        </span>
      ),
    },
    { key: "company", label: "Associated company", sortKey: "company", render: (row) => row.company?.name ?? <span className="muted">--</span> },
    {
      key: "priority",
      label: "Priority",
      sortKey: "priority",
      render: (row) => <Badge tone={priorityTone(row.priority)}>{row.priority}</Badge>,
    },
    {
      key: "createDate",
      label: "Create date",
      sortKey: "createDate",
      render: (row) => <span className="nowrap muted">{formatDate(row.createdAt)}</span>,
    },
  ];

  const listFilters: IndexFilter[] = [
    { key: "ownerId", label: "Owner", options: meta.users.map((user) => ({ value: user.id, label: user.name })) },
    {
      key: "stageId",
      label: "Stage",
      options: (board.data?.pipeline.stages ?? meta.pipelines.find((pipeline) => pipeline.objectType === "deal")?.stages ?? []).map(
        (stage) => ({ value: stage.id, label: stage.name }),
      ),
    },
    { key: "priority", label: "Priority", options: meta.priorities.map((priority) => ({ value: priority, label: priority })) },
    {
      key: "closeDate",
      label: "Close date",
      op: "thisMonth",
      options: [{ value: "", label: "Closing this month" }],
    },
  ];

  const bulkActions: BulkAction<Deal>[] = [
    {
      key: "assign",
      label: "Assign",
      icon: <UserCog size={14} />,
      onClick: (ids) => {
        setBulkIds(ids);
        setAssignOpen(true);
      },
    },
    {
      key: "edit",
      label: "Edit",
      onClick: (ids) => {
        setBulkIds(ids);
        setEditValues({ priority: "Medium", ownerId: meta.users[0]?.id ?? "" });
        setEditOpen(true);
      },
    },
    {
      key: "export",
      label: "Export",
      onClick: (ids) => {
        void api.download(`/deals/export${qs({ ids: ids.join(",") })}`, "moonlight-deals.csv");
      },
    },
    {
      key: "delete",
      label: "Delete",
      danger: true,
      icon: <Trash2 size={14} />,
      onClick: (ids) => {
        setBulkIds(ids);
        setDeleteOpen(true);
      },
    },
  ];

  const boardView = (
    <div className="page">
      <div className="page-header">
        <div>
          <div className="inline" style={{ gap: 8 }}>
            <h1 className="page-title">
              <Handshake size={22} strokeWidth={1.75} style={{ color: "var(--muted)" }} /> Deals
            </h1>
            <Badge tone="neutral">{board.data ? `${totalCount} deals · ${formatMoney(grandTotal)}` : "…"}</Badge>
          </div>
          <div className="page-subtitle">Sales Pipeline · drag a card to move the deal between stages</div>
        </div>
        <div className="page-actions">
          <Button variant="outline" icon={<Settings2 size={15} strokeWidth={1.75} />} onClick={() => navigate("/settings")}>
            Edit stages
          </Button>
          <Button variant="primary" icon={<Plus size={16} strokeWidth={2} />} onClick={() => setCreateOpen(true)}>
            Create deal
          </Button>
        </div>
      </div>

      <div className="board-toolbar">
        <div className="search-strip" style={{ maxWidth: 300 }}>
          <input
            className="input"
            placeholder="Search deals"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            aria-label="Search deals"
          />
        </div>
        <Select value={ownerId} onChange={(event) => setOwnerId(event.target.value)} style={{ width: 190 }} aria-label="Filter by owner">
          <option value="">All owners</option>
          {meta.users.map((user) => (
            <option key={user.id} value={user.id}>
              {user.name}
            </option>
          ))}
        </Select>
        <Select value={sort} onChange={(event) => setSort(event.target.value)} style={{ width: 160 }} aria-label="Sort deals">
          {SORTS.map((option) => (
            <option key={option.value} value={option.value}>
              Sort: {option.label}
            </option>
          ))}
        </Select>
        <Dropdown
          width={220}
          trigger={(_open, toggle) => (
            <Button variant="outline" icon={<Columns3 size={15} strokeWidth={1.75} />} onClick={toggle}>
              Edit cards
            </Button>
          )}
        >
          {() => (
            <>
              <div className="menu-label">Show on cards</div>
              {(
                [
                  ["company", "Associated company"],
                  ["owner", "Deal owner"],
                  ["lastActivity", "Last activity"],
                ] as const
              ).map(([key, label]) => (
                <label key={key} className="menu-item" style={{ cursor: "pointer" }}>
                  <input
                    type="checkbox"
                    className="checkbox"
                    checked={cardOptions[key]}
                    onChange={(event) => setCardOptions((current) => ({ ...current, [key]: event.target.checked }))}
                  />
                  {label}
                </label>
              ))}
            </>
          )}
        </Dropdown>
        <div className="spacer" />
        <div className="view-toggle" role="group" aria-label="View">
          <button type="button" className={mode === "board" ? "active" : ""} onClick={() => setMode("board")}>
            <LayoutGrid size={14} /> Board
          </button>
          <button type="button" className={mode === "list" ? "active" : ""} onClick={() => setMode("list")}>
            <List size={14} /> List
          </button>
        </div>
      </div>

      {board.error ? (
        <ErrorState message={board.error} onRetry={board.reload} />
      ) : board.loading && !board.data ? (
        <LoadingState label="Loading pipeline" />
      ) : (
        <DndContext
          sensors={sensors}
          collisionDetection={closestCorners}
          onDragEnd={handleDragEnd}
        >
          <div className="board-shell">
            {columns.map((column) => (
              <BoardStage
                key={column.stage.id}
                column={column}
                deals={sortDeals(column.deals)}
                collapsed={collapsed.has(column.stage.id)}
                onToggle={() => toggleCollapsed(column.stage.id)}
                cardOptions={cardOptions}
                stages={board.data?.pipeline.stages ?? []}
                onMove={(dealId, stageId) => {
                  if (column.stage.isClosedLost) return;
                  const target = board.data?.pipeline.stages.find((stage) => stage.id === stageId);
                  if (!target) return;
                  if (target.isClosedLost) {
                    setPendingLost({ dealId, stageId, stageName: target.name });
                    setLostReason("");
                    return;
                  }
                  moveDealLocal(dealId, column.stage.id, stageId);
                  void saveStage(dealId, stageId);
                }}
              />
            ))}
          </div>
        </DndContext>
      )}
    </div>
  );

  return (
    <>
      {mode === "board" ? boardView : null}

      {mode === "list" ? (
        <ObjectIndex<Deal>
          key={listKey}
          objectType="deal"
          title="Deals"
          endpoint="/deals"
          columns={listColumns}
          filters={listFilters}
          defaultSort="closeDate"
          defaultDir="asc"
          createLabel="Create deal"
          onCreate={() => setCreateOpen(true)}
          onImport={() => navigate("/import/new")}
          onRowClick={() => undefined}
          onOpenRecord={(row) => `/deals/${row.id}`}
          rowLabel={(row) => row.name}
          rowSubtitle={(row) => row.company?.name ?? row.stage?.name ?? "Deal"}
          columnsStorageKey="deals"
          bulkActions={bulkActions}
          emptyTitle="No deals found"
          headerExtras={
            <div className="inline" style={{ marginTop: 6, gap: 8 }}>
              <div className="view-toggle" role="group" aria-label="View">
                <button type="button" onClick={() => setMode("board")}>
                  <LayoutGrid size={14} /> Board
                </button>
                <button type="button" className="active" onClick={() => setMode("list")}>
                  <List size={14} /> List
                </button>
              </div>
              <span className="small muted">Pipeline totals are available in the board view.</span>
            </div>
          }
          renderPreview={(row) => (
            <div className="stack gap-12">
              <div>
                <div className="strong">{row.name}</div>
                <div className="small muted">{row.stage?.name ?? "--"}</div>
              </div>
              <div className="detail-grid">
                <div>
                  <div className="detail-item-label">Amount</div>
                  <div className="detail-item-value">{formatMoney(row.amount)}</div>
                </div>
                <div>
                  <div className="detail-item-label">Weighted</div>
                  <div className="detail-item-value">
                    {formatMoney(Math.round((row.amount * (row.stage?.probability ?? 0)) / 100))}
                  </div>
                </div>
                <div>
                  <div className="detail-item-label">Close date</div>
                  <div className="detail-item-value">{formatDate(row.closeDate)}</div>
                </div>
                <div>
                  <div className="detail-item-label">Owner</div>
                  <div className="detail-item-value">{row.owner?.name ?? "--"}</div>
                </div>
                <div>
                  <div className="detail-item-label">Company</div>
                  <div className="detail-item-value">{row.company?.name ?? "--"}</div>
                </div>
                <div>
                  <div className="detail-item-label">Primary contact</div>
                  <div className="detail-item-value">
                    {row.primaryContact ? `${row.primaryContact.firstName} ${row.primaryContact.lastName}` : "--"}
                  </div>
                </div>
                <div>
                  <div className="detail-item-label">Priority</div>
                  <div className="detail-item-value">{row.priority}</div>
                </div>
                <div>
                  <div className="detail-item-label">Lost reason</div>
                  <div className="detail-item-value">{row.lostReason ?? "--"}</div>
                </div>
              </div>
            </div>
          )}
          renderMobileCard={(row) => (
            <div>
              <div className="mobile-card-top">
                <div>
                  <div className="mobile-card-name">{row.name}</div>
                  <div className="mobile-card-sub">{row.company?.name ?? "No company"}</div>
                </div>
                <span className="strong">{formatMoney(row.amount)}</span>
              </div>
              <div className="inline wrap" style={{ gap: 6, marginTop: 8 }}>
                <Badge tone={statusTone(row.stage?.name)}>{row.stage?.name ?? "--"}</Badge>
                <Badge tone={priorityTone(row.priority)}>{row.priority}</Badge>
                <span className="tiny muted">Closes {formatDate(row.closeDate)}</span>
              </div>
            </div>
          )}
        />
      ) : null}

      <Drawer
        open={createOpen}
        title="Create deal"
        subtitle="Add a deal to the Sales Pipeline"
        onClose={() => setCreateOpen(false)}
        wide
      >
        <DealForm
          onCancel={() => setCreateOpen(false)}
          onSaved={() => {
            setCreateOpen(false);
            setListKey((value) => value + 1);
            board.reload();
          }}
        />
      </Drawer>

      <Modal
        open={Boolean(pendingLost)}
        title="Why was this deal lost?"
        subtitle={pendingLost ? `Moving to ${pendingLost.stageName}` : undefined}
        onClose={() => setPendingLost(null)}
        footer={
          <>
            <Button variant="outline" onClick={() => setPendingLost(null)} disabled={savingLost}>
              Cancel
            </Button>
            <Button
              variant="primary"
              loading={savingLost}
              disabled={!lostReason}
              onClick={async () => {
                if (!pendingLost) return;
                setSavingLost(true);
                await saveStage(pendingLost.dealId, pendingLost.stageId, lostReason);
                setSavingLost(false);
                setPendingLost(null);
              }}
            >
              Mark closed lost
            </Button>
          </>
        }
      >
        <Field label="Lost reason" required>
          <Select value={lostReason} onChange={(event) => setLostReason(event.target.value)}>
            <option value="">Choose a reason</option>
            {meta.lostReasons.map((reason) => (
              <option key={reason} value={reason}>
                {reason}
              </option>
            ))}
          </Select>
        </Field>
        <p className="small muted" style={{ marginTop: 10 }}>
          Closed deals are recorded on the deal timeline with the stage change.
        </p>
      </Modal>

      <AssignDialog
        open={assignOpen}
        onClose={() => setAssignOpen(false)}
        saving={bulkBusy}
        onAssign={(nextOwnerId) => void runBulk("assign", { ownerId: nextOwnerId })}
      />

      <Modal
        open={editOpen}
        title="Edit deals"
        onClose={() => setEditOpen(false)}
        footer={
          <>
            <Button variant="outline" onClick={() => setEditOpen(false)}>
              Cancel
            </Button>
            <Button variant="primary" loading={bulkBusy} onClick={() => void runBulk("edit", editValues)}>
              Save changes
            </Button>
          </>
        }
      >
        <div className="form-stack">
          <Field label="Priority">
            <Select value={editValues.priority} onChange={(event) => setEditValues({ ...editValues, priority: event.target.value })}>
              {meta.priorities.map((priority) => (
                <option key={priority} value={priority}>
                  {priority}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Deal owner">
            <Select value={editValues.ownerId} onChange={(event) => setEditValues({ ...editValues, ownerId: event.target.value })}>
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
        title={`Delete ${bulkIds.length} deal${bulkIds.length === 1 ? "" : "s"}?`}
        message="The deals will be removed from the pipeline, lists and reports. Timeline history is retained."
        confirmLabel="Delete deals"
        loading={bulkBusy}
        onCancel={() => setDeleteOpen(false)}
        onConfirm={() => void runBulk("delete", {})}
      />
    </>
  );
}

function BoardStage({
  column,
  deals,
  collapsed,
  onToggle,
  cardOptions,
  stages,
  onMove,
}: {
  column: BoardColumn;
  deals: BoardDeal[];
  collapsed: boolean;
  onToggle: () => void;
  cardOptions: { company: boolean; owner: boolean; lastActivity: boolean };
  stages: Stage[];
  onMove: (dealId: string, stageId: string) => void;
}) {
  const { setNodeRef, isOver } = useDroppable({ id: column.stage.id });
  const total = deals.reduce((sum, deal) => sum + deal.amount, 0);
  const weighted = Math.round((total * column.stage.probability) / 100);

  return (
    <div ref={setNodeRef} className={`board-col ${collapsed ? "collapsed" : ""} ${isOver ? "board-drop-active" : ""}`}>
      <div className="board-col-header">
        <div className="row-between" style={{ gap: 4 }}>
          <div className="board-col-title" style={{ minWidth: 0 }}>
            <span className="truncate">{collapsed ? "" : column.stage.name}</span>
            {collapsed ? null : <span className="board-col-count">{deals.length}</span>}
          </div>
          <IconButton label={collapsed ? "Expand stage" : "Collapse stage"} onClick={onToggle}>
            {collapsed ? <ChevronRight size={15} /> : <ChevronLeft size={15} />}
          </IconButton>
        </div>
        {collapsed ? (
          <div className="tiny muted" style={{ textAlign: "center" }}>
            {deals.length}
          </div>
        ) : (
          <div className="board-col-total">
            {formatMoney(total)} · <span title="Weighted total">Weighted {formatMoney(weighted)}</span>
            <span className="tiny" style={{ marginLeft: 4 }}>
              ({column.stage.probability}%)
            </span>
          </div>
        )}
      </div>
      {collapsed ? null : (
        <SortableContext items={deals.map((deal) => deal.id)} strategy={verticalListSortingStrategy}>
          <div className="board-col-cards">
            {deals.length === 0 ? <div className="board-empty">Drop a deal here</div> : null}
            {deals.map((deal) => (
              <DealCard key={deal.id} deal={deal} options={cardOptions} stages={stages} onMove={onMove} />
            ))}
          </div>
        </SortableContext>
      )}
    </div>
  );
}

function DealCard({
  deal,
  options,
  stages,
  onMove,
}: {
  deal: BoardDeal;
  options: { company: boolean; owner: boolean; lastActivity: boolean };
  stages: Stage[];
  onMove: (dealId: string, stageId: string) => void;
}) {
  const navigate = useNavigate();
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: deal.id });
  const overdue = !deal.closedAt && new Date(deal.closeDate).getTime() < Date.now();
  const closed = Boolean(deal.closedAt);

  return (
    <div
      ref={setNodeRef}
      style={{ transform: CSS.Transform.toString(transform), transition }}
      className={`deal-card ${isDragging ? "dragging" : ""}`}
      {...attributes}
      {...listeners}
      onClick={() => navigate(`/deals/${deal.id}`)}
      onKeyDown={(event) => {
        if (event.key === "Enter") navigate(`/deals/${deal.id}`);
      }}
      role="button"
      tabIndex={0}
      aria-label={`Open deal ${deal.name}`}
    >
      <div className="deal-card-name">{deal.name}</div>
      <div className="deal-card-amount">{formatMoney(deal.amount)}</div>
      <div className="deal-card-meta">
        <Badge tone={priorityTone(deal.priority)}>{deal.priority}</Badge>
        <span className={overdue ? "overdue" : ""}>{formatDate(deal.closeDate)}</span>
        {overdue ? <span className="overdue">Overdue</span> : null}
      </div>
      {options.company && deal.company ? <div className="deal-card-meta">{deal.company.name}</div> : null}
      {options.owner && deal.owner ? (
        <div className="deal-card-meta">
          <Avatar name={deal.owner.name} size={18} /> {deal.owner.name}
        </div>
      ) : null}
      {options.lastActivity ? (
        <div className="deal-card-meta">{formatRelativeActivity(deal.lastActivityAt ?? deal.createdAt)}</div>
      ) : null}
      {!closed ? (
        <div onPointerDown={(event) => event.stopPropagation()} onClick={(event) => event.stopPropagation()}>
          <select
            className="select move-stage"
            value={deal.stageId}
            onChange={(event) => onMove(deal.id, event.target.value)}
            aria-label={`Move ${deal.name} to another stage`}
          >
            {stages.map((stage) => (
              <option key={stage.id} value={stage.id}>
                {stage.name}
              </option>
            ))}
          </select>
        </div>
      ) : null}
    </div>
  );
}
