import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  ChevronDown,
  Columns3,
  Download,
  Filter,
  MoreHorizontal,
  Plus,
  Search,
  SlidersHorizontal,
  Upload,
  X,
} from "lucide-react";
import { api, qs } from "../lib/api";
import { useApi } from "../lib/hooks";
import { useToast } from "../lib/toast";
import {
  Badge,
  Button,
  ConfirmDialog,
  Drawer,
  Dropdown,
  IconButton,
  Modal,
  Pagination,
  Select,
  TextInput,
  ErrorState,
  SkeletonRows,
} from "./ui";
import type { SavedView, StoredFilter } from "../types";

export type IndexColumn<T> = {
  key: string;
  label: string;
  sortKey?: string;
  width?: string;
  render: (row: T) => ReactNode;
};

export type IndexFilter = {
  key: string;
  label: string;
  op?: string;
  options: { value: string; label: string }[];
};

export type BulkAction<T> = {
  key: string;
  label: string;
  icon?: ReactNode;
  danger?: boolean;
  onClick: (ids: string[], helpers: { clearSelection: () => void; reload: () => void; rows: T[] }) => void;
};

type Props<T extends { id: string }> = {
  objectType: string;
  title: string;
  titleIcon?: ReactNode;
  endpoint: string;
  columns: IndexColumn<T>[];
  filters: IndexFilter[];
  defaultSort: string;
  defaultDir?: "asc" | "desc";
  baseQuery?: Record<string, string | number | undefined>;
  createLabel: string;
  onCreate: () => void;
  onImport?: () => void;
  onRowClick: (row: T) => void;
  onOpenRecord: (row: T) => string;
  rowLabel: (row: T) => string;
  rowSubtitle?: (row: T) => string;
  renderPreview: (row: T) => ReactNode;
  renderMobileCard: (row: T) => ReactNode;
  bulkActions?: BulkAction<T>[];
  columnsStorageKey: string;
  emptyTitle?: string;
  headerExtras?: ReactNode;
  totalLabel?: string;
  createDisabled?: boolean;
};

type ListResponse<T> = {
  rows: T[];
  total: number;
  page: number;
  pageSize: number;
  sort?: string;
  dir?: "asc" | "desc";
};

const PAGE_SIZES = [25, 50, 100];

export function ObjectIndex<T extends { id: string }>(props: Props<T>) {
  const toast = useToast();
  const {
    objectType,
    title,
    titleIcon,
    endpoint,
    columns,
    filters,
    defaultSort,
    defaultDir = "asc",
    baseQuery,
    createLabel,
    onCreate,
    onImport,
    onRowClick,
    onOpenRecord,
    rowLabel,
    rowSubtitle,
    renderPreview,
    renderMobileCard,
    bulkActions = [],
    columnsStorageKey,
    emptyTitle,
    headerExtras,
    totalLabel = "records",
  } = props;

  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);
  const [search, setSearch] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [sortOverride, setSortOverride] = useState<{ sort: string; dir: "asc" | "desc" } | null>(null);
  const [activeViewId, setActiveViewId] = useState<string | null>(null);
  const [viewsVersion, setViewsVersion] = useState(0);
  const [localFilters, setLocalFilters] = useState<StoredFilter[]>([]);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [advancedField, setAdvancedField] = useState(filters[0]?.key ?? "");
  const [advancedOp, setAdvancedOp] = useState("eq");
  const [advancedValue, setAdvancedValue] = useState("");
  const [filterMenu, setFilterMenu] = useState<string | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [preview, setPreview] = useState<T | null>(null);
  const [columnsOpen, setColumnsOpen] = useState(false);
  const [viewsOpen, setViewsOpen] = useState(false);
  const [saveOpen, setSaveOpen] = useState(false);
  const [saveName, setSaveName] = useState("");
  const [saving, setSaving] = useState(false);
  const [editView, setEditView] = useState<SavedView | null>(null);
  const [editName, setEditName] = useState("");
  const [deleteView, setDeleteView] = useState<SavedView | null>(null);
  const [deleteLoading, setDeleteLoading] = useState(false);
  const [visibleKeys, setVisibleKeys] = useState<string[]>(() => columns.map((column) => column.key));
  const [order, setOrder] = useState<string[]>(() => columns.map((column) => column.key));

  const views = useApi<{ views: SavedView[] }>(`/saved-views?objectType=${objectType}`, [viewsVersion]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedSearch(search);
      setPage(1);
    }, 240);
    return () => window.clearTimeout(timer);
  }, [search]);

  useEffect(() => {
    try {
      const stored = localStorage.getItem(`moonlight.columns.${columnsStorageKey}`);
      if (stored) {
        const parsed = JSON.parse(stored) as string[];
        const allowed = parsed.filter((key) => columns.some((column) => column.key === key));
        const missing = columns.map((column) => column.key).filter((key) => !allowed.includes(key));
        setVisibleKeys([...allowed, ...missing]);
        setOrder([...allowed, ...missing]);
      }
    } catch {
      /* ignore */
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [columnsStorageKey]);

  useEffect(() => {
    if (activeViewId || !views.data?.views.length) return;
    const preferred = views.data.views.find((view) => view.isDefault) ?? views.data.views[0];
    if (preferred) setActiveViewId(preferred.id);
  }, [views.data, activeViewId]);

  const activeView = views.data?.views.find((view) => view.id === activeViewId) ?? null;

  useEffect(() => {
    if (!activeView) return;
    if (activeView.columns?.length) {
      const allowed = activeView.columns.filter((key) => columns.some((column) => column.key === key));
      const fallback = columns.map((column) => column.key);
      setVisibleKeys(allowed.length ? allowed : fallback);
      setOrder(allowed.length ? activeView.columns : fallback);
    }
    setSelected(new Set());
    setPage(1);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeViewId]);

  const query = useMemo(() => {
    const params: Record<string, string | number | undefined> = {
      ...baseQuery,
      page,
      pageSize,
      q: debouncedSearch || undefined,
      view: activeViewId ?? undefined,
      filters: localFilters.length ? JSON.stringify(localFilters) : undefined,
      sort: sortOverride?.sort,
      dir: sortOverride?.dir,
    };
    return qs(params);
  }, [baseQuery, page, pageSize, debouncedSearch, activeViewId, localFilters, sortOverride]);

  const { data, loading, error, reload } = useApi<ListResponse<T>>(`${endpoint}${query}`);
  const rows = data?.rows ?? [];
  const total = data?.total ?? 0;
  const serverSort = sortOverride?.sort ?? data?.sort ?? defaultSort;
  const serverDir = sortOverride?.dir ?? data?.dir ?? defaultDir;

  const orderedColumns = useMemo(() => {
    const map = new Map(columns.map((column) => [column.key, column]));
    const result = order.map((key) => map.get(key)).filter((column): column is IndexColumn<T> => Boolean(column));
    for (const column of columns) {
      if (!result.some((item) => item.key === column.key)) result.push(column);
    }
    return result;
  }, [columns, order]);

  const visibleColumns = orderedColumns.filter((column) => visibleKeys.includes(column.key));

  const toggleSort = (column: IndexColumn<T>) => {
    if (!column.sortKey) return;
    if (serverSort === column.sortKey) {
      setSortOverride({ sort: column.sortKey, dir: serverDir === "asc" ? "desc" : "asc" });
    } else {
      setSortOverride({ sort: column.sortKey, dir: "asc" });
    }
    setPage(1);
  };

  const clearSelection = useCallback(() => setSelected(new Set()), []);

  const addFilter = (filter: IndexFilter, value: string) => {
    setLocalFilters((current) => [
      ...current.filter((item) => item.field !== filter.key),
      { field: filter.key, op: filter.op ?? "eq", value },
    ]);
    setFilterMenu(null);
    setPage(1);
  };

  const saveColumns = (keys: string[], nextOrder: string[]) => {
    setVisibleKeys(keys);
    setOrder(nextOrder);
    try {
      localStorage.setItem(`moonlight.columns.${columnsStorageKey}`, JSON.stringify(nextOrder.filter((key) => keys.includes(key))));
    } catch {
      /* ignore */
    }
  };

  const saveView = async () => {
    if (!saveName.trim()) return;
    setSaving(true);
    try {
      await api.post("/saved-views", {
        objectType,
        name: saveName,
        filters: localFilters,
        sort: serverSort,
        dir: serverDir,
        columns: visibleColumns.map((column) => column.key),
        columnOrder: orderedColumns.map((column) => column.key),
      });
      toast.success("Saved view created.");
      setSaveOpen(false);
      setSaveName("");
      setViewsVersion((value) => value + 1);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not save the view.");
    } finally {
      setSaving(false);
    }
  };

  const renameView = async () => {
    if (!editView || !editName.trim()) return;
    try {
      await api.patch(`/saved-views/${editView.id}`, {
        name: editName,
        filters: JSON.parse(editView.filters || "[]"),
        sort: editView.sort,
        dir: editView.dir,
        columns: editView.columns ?? [],
        columnOrder: editView.columnOrder ?? [],
      });
      toast.success("View renamed.");
      setEditView(null);
      setViewsVersion((value) => value + 1);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not rename the view.");
    }
  };

  const duplicateView = async (view: SavedView) => {
    try {
      await api.post(`/saved-views/${view.id}/duplicate`, {});
      toast.success("View duplicated.");
      setViewsVersion((value) => value + 1);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not duplicate the view.");
    }
  };

  const removeView = async () => {
    if (!deleteView) return;
    setDeleteLoading(true);
    try {
      await api.del(`/saved-views/${deleteView.id}`);
      toast.success("View deleted.");
      if (deleteView.id === activeViewId) setActiveViewId(null);
      setDeleteView(null);
      setViewsVersion((value) => value + 1);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not delete the view.");
    } finally {
      setDeleteLoading(false);
    }
  };

  const exportRows = async () => {
    try {
      await api.download(`${endpoint}/export${query}`, `moonlight-${objectType}s.csv`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not export these records.");
    }
  };

  const allSelected = rows.length > 0 && rows.every((row) => selected.has(row.id));

  const toggleAll = () => {
    if (allSelected) {
      setSelected(new Set());
    } else {
      setSelected(new Set(rows.map((row) => row.id)));
    }
  };

  const addAdvanced = () => {
    if (!advancedField) return;
    if (advancedOp !== "thisMonth" && advancedOp !== "dueToday" && advancedOp !== "overdue" && advancedOp !== "upcoming" && !advancedValue) {
      return;
    }
    setLocalFilters((current) => [
      ...current.filter((item) => item.field !== advancedField),
      { field: advancedField, op: advancedOp, value: advancedValue },
    ]);
    setAdvancedOpen(false);
    setAdvancedValue("");
    setPage(1);
  };

  const filterLabel = (field: string, value: string) => {
    const definition = filters.find((filter) => filter.key === field);
    if (!definition) return `${field}: ${value}`;
    const option = definition.options.find((item) => item.value === value);
    return `${definition.label}: ${option?.label ?? value}`;
  };

  const advancedFieldDef = filters.find((filter) => filter.key === advancedField);

  return (
    <div className="page">
      <div className="page-header">
        <div>
          <div className="inline" style={{ gap: 8 }}>
            <h1 className="page-title">
              {titleIcon}
              {title}
            </h1>
            <Badge tone="neutral">{data ? `${total.toLocaleString("en-US")} ${totalLabel}` : "…"}</Badge>
          </div>
          {headerExtras}
        </div>
        <div className="page-actions">
          {onImport ? (
            <Button variant="outline" icon={<Upload size={15} strokeWidth={1.75} />} onClick={onImport}>
              Import
            </Button>
          ) : null}
          <Button variant="outline" icon={<Download size={15} strokeWidth={1.75} />} onClick={() => void exportRows()}>
            Export
          </Button>
          <Button variant="primary" icon={<Plus size={16} strokeWidth={2} />} onClick={onCreate}>
            {createLabel}
          </Button>
          <Dropdown
            width={240}
            trigger={(_open, toggle) => (
              <IconButton label="Record actions" onClick={toggle}>
                <MoreHorizontal size={18} strokeWidth={1.75} />
              </IconButton>
            )}
          >
            {(close) => (
              <>
                <button
                  type="button"
                  className="menu-item"
                  onClick={() => {
                    setColumnsOpen(true);
                    close();
                  }}
                >
                  <Columns3 size={16} strokeWidth={1.75} /> Edit columns
                </button>
                <button
                  type="button"
                  className="menu-item"
                  onClick={() => {
                    setAdvancedOpen(true);
                    close();
                  }}
                >
                  <SlidersHorizontal size={16} strokeWidth={1.75} /> Advanced filters
                </button>
                <button
                  type="button"
                  className="menu-item"
                  onClick={() => {
                    setViewsOpen(true);
                    close();
                  }}
                >
                  <Filter size={16} strokeWidth={1.75} /> Manage saved views
                </button>
                <div className="menu-sep" />
                <button
                  type="button"
                  className="menu-item"
                  onClick={() => {
                    void exportRows();
                    close();
                  }}
                >
                  <Download size={16} strokeWidth={1.75} /> Export current view
                </button>
              </>
            )}
          </Dropdown>
        </div>
      </div>

      <div className="index-card">
        <div className="view-tabs">
          <div role="tablist" aria-label="Saved views" style={{ display: "contents" }}>
            {views.data?.views.map((view) => (
              <button
                key={view.id}
                type="button"
                role="tab"
                aria-selected={view.id === activeViewId}
                className={`view-tab ${view.id === activeViewId ? "active" : ""}`}
                onClick={() => {
                  setActiveViewId(view.id);
                  setSortOverride(null);
                  setLocalFilters([]);
                }}
              >
                {view.name}
              </button>
            ))}
          </div>
          <button
            type="button"
            className="view-tab"
            onClick={() => setSaveOpen(true)}
            style={{ marginLeft: "auto", color: "var(--teal)" }}
          >
            <Plus size={13} strokeWidth={2} /> Save view
          </button>
        </div>

        <div className="index-toolbar">
          <div className="search-strip">
            <Search size={16} className="search-strip-icon" strokeWidth={1.75} />
            <input
              className="input"
              placeholder={`Search ${title.toLowerCase()}`}
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              aria-label={`Search ${title}`}
            />
            {search ? (
              <button
                type="button"
                onClick={() => setSearch("")}
                aria-label="Clear search"
                style={{ position: "absolute", right: 8, top: 9, border: 0, background: "none", cursor: "pointer", color: "var(--muted)" }}
              >
                <X size={14} />
              </button>
            ) : null}
          </div>

          {filters.map((filter) => (
            <div key={filter.key} className="filter-menu" style={{ position: "relative" }}>
              <Button
                variant="outline"
                size="sm"
                onClick={() => setFilterMenu(filterMenu === filter.key ? null : filter.key)}
                icon={<Filter size={14} strokeWidth={1.75} />}
              >
                {filter.label}
                <ChevronDown size={13} strokeWidth={2} />
              </Button>
              {filterMenu === filter.key ? (
                <div className="filter-popover">
                  <div className="menu-label">{filter.label}</div>
                  <div style={{ maxHeight: 240, overflowY: "auto" }}>
                    {filter.options.map((option) => (
                      <button
                        key={option.value}
                        type="button"
                        className="menu-item"
                        onClick={() => addFilter(filter, option.value)}
                      >
                        {option.label}
                      </button>
                    ))}
                  </div>
                </div>
              ) : null}
            </div>
          ))}

          <Button variant="ghost" size="sm" icon={<SlidersHorizontal size={14} strokeWidth={1.75} />} onClick={() => setAdvancedOpen(true)}>
            Advanced filters
          </Button>
          {localFilters.length ? (
            <button type="button" className="btn-link small" onClick={() => setLocalFilters([])}>
              Clear all
            </button>
          ) : null}
        </div>

        {localFilters.length ? (
          <div className="chip-row">
            {localFilters.map((filter) => (
              <span key={`${filter.field}-${filter.value}`} className="chip active">
                {filterLabel(filter.field, filter.value)}
                <button
                  type="button"
                  aria-label={`Remove ${filter.field} filter`}
                  onClick={() => setLocalFilters((current) => current.filter((item) => item !== filter))}
                >
                  <X size={12} />
                </button>
              </span>
            ))}
          </div>
        ) : null}

        {selected.size ? (
          <div className="bulk-bar">
            <span className="strong small">{selected.size} selected</span>
            {bulkActions.map((action) => (
              <Button
                key={action.key}
                size="sm"
                variant={action.danger ? "danger" : "outline"}
                icon={action.icon}
                onClick={() => action.onClick([...selected], { clearSelection, reload, rows })}
              >
                {action.label}
              </Button>
            ))}
            <button type="button" className="btn-link small" onClick={clearSelection} style={{ marginLeft: "auto" }}>
              Clear selection
            </button>
          </div>
        ) : null}

        {error ? (
          <ErrorState
          message={error === "We couldn't load this data." ? `We couldn't load ${title.toLowerCase()}.` : error}
          onRetry={reload}
        />
        ) : loading && !data ? (
          <SkeletonRows rows={8} />
        ) : rows.length === 0 ? (
          <div className="empty-state">
            <h3>{emptyTitle ?? `No ${title.toLowerCase()} found`}</h3>
            <p>{search || localFilters.length ? "Try a different search or remove a filter." : "Create the first record to get started."}</p>
          </div>
        ) : (
          <>
            <div className="table-wrap">
              <table className="data-table">
                <thead>
                  <tr>
                    {bulkActions.length ? (
                      <th className="checkbox-cell">
                        <div className="th-check">
                          <input
                            type="checkbox"
                            className="checkbox"
                            checked={allSelected}
                            onChange={toggleAll}
                            aria-label="Select all rows on this page"
                          />
                        </div>
                      </th>
                    ) : null}
                    {visibleColumns.map((column) => (
                      <th
                        key={column.key}
                        style={{ width: column.width }}
                        className={column.sortKey ? "sortable" : ""}
                        onClick={() => toggleSort(column)}
                        aria-sort={serverSort === column.sortKey ? (serverDir === "asc" ? "ascending" : "descending") : "none"}
                      >
                        <span className="table-sort">
                          {column.label}
                          {column.sortKey ? (
                            serverSort === column.sortKey ? (
                              serverDir === "asc" ? (
                                <ArrowUp size={12} />
                              ) : (
                                <ArrowDown size={12} />
                              )
                            ) : (
                              <ArrowUpDown size={12} style={{ opacity: 0.45 }} />
                            )
                          ) : null}
                        </span>
                      </th>
                    ))}
                    <th style={{ width: 44 }} aria-label="Preview" />
                  </tr>
                </thead>
                <tbody>
                  {rows.map((row) => (
                    <tr
                      key={row.id}
                      className={selected.has(row.id) ? "selected" : ""}
                      onClick={() => {
                        onRowClick(row);
                        setPreview(row);
                      }}
                    >
                      {bulkActions.length ? (
                        <td className="checkbox-cell" onClick={(event) => event.stopPropagation()}>
                          <input
                            type="checkbox"
                            className="checkbox"
                            checked={selected.has(row.id)}
                            onChange={(event) => {
                              setSelected((current) => {
                                const next = new Set(current);
                                if (event.target.checked) next.add(row.id);
                                else next.delete(row.id);
                                return next;
                              });
                            }}
                            aria-label={`Select ${rowLabel(row)}`}
                          />
                        </td>
                      ) : null}
                      {visibleColumns.map((column) => (
                        <td key={column.key}>{column.render(row)}</td>
                      ))}
                      <td onClick={(event) => event.stopPropagation()}>
                        <Link to={onOpenRecord(row)} className="btn-link" aria-label={`Open ${rowLabel(row)}`}>
                          Open
                        </Link>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="mobile-cards">
              {rows.map((row) => (
                <div
                  key={row.id}
                  className="mobile-card"
                  onClick={() => {
                    onRowClick(row);
                    setPreview(row);
                  }}
                >
                  {renderMobileCard(row)}
                </div>
              ))}
            </div>
          </>
        )}

        <Pagination
          page={page}
          pageSize={pageSize}
          total={total}
          onPage={setPage}
          onPageSize={(size) => {
            setPageSize(size);
            setPage(1);
          }}
        />
      </div>

      <Drawer
        open={Boolean(preview)}
        title={preview ? rowLabel(preview) : ""}
        subtitle={preview && rowSubtitle ? rowSubtitle(preview) : undefined}
        onClose={() => setPreview(null)}
        footer={
          preview ? (
            <>
              <Button variant="outline" onClick={() => setPreview(null)}>
                Close
              </Button>
              <Link to={onOpenRecord(preview)} className="btn btn-primary">
                Open record
              </Link>
            </>
          ) : null
        }
      >
        {preview ? renderPreview(preview) : null}
      </Drawer>

      <Modal
        open={advancedOpen}
        title="Advanced filters"
        onClose={() => setAdvancedOpen(false)}
        footer={
          <>
            <Button variant="outline" onClick={() => setAdvancedOpen(false)}>
              Cancel
            </Button>
            <Button variant="primary" onClick={addAdvanced}>
              Add filter
            </Button>
          </>
        }
      >
        <div className="form-stack">
          <label className="field">
            <span className="field-label">Property</span>
            <Select value={advancedField} onChange={(event) => setAdvancedField(event.target.value)}>
              {filters.map((filter) => (
                <option key={filter.key} value={filter.key}>
                  {filter.label}
                </option>
              ))}
            </Select>
          </label>
          <label className="field">
            <span className="field-label">Condition</span>
            <Select value={advancedOp} onChange={(event) => setAdvancedOp(event.target.value)}>
              <option value="eq">is</option>
              <option value="neq">is not</option>
              <option value="contains">contains</option>
              <option value="gte">on or after</option>
              <option value="lte">on or before</option>
              {advancedField.toLowerCase().includes("date") || advancedField === "dueDate" ? (
                <>
                  <option value="dueToday">is today</option>
                  <option value="overdue">is overdue</option>
                  <option value="upcoming">is upcoming</option>
                  <option value="thisMonth">is this month</option>
                </>
              ) : null}
            </Select>
          </label>
          {advancedOp === "thisMonth" || advancedOp === "dueToday" || advancedOp === "overdue" || advancedOp === "upcoming" ? null : advancedFieldDef?.options.length ? (
            <label className="field">
              <span className="field-label">Value</span>
              <Select value={advancedValue} onChange={(event) => setAdvancedValue(event.target.value)}>
                <option value="">Choose a value</option>
                {advancedFieldDef.options.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </Select>
            </label>
          ) : (
            <label className="field">
              <span className="field-label">Value</span>
              <TextInput value={advancedValue} onChange={(event) => setAdvancedValue(event.target.value)} placeholder="Type a value" />
            </label>
          )}
        </div>
      </Modal>

      <Modal
        open={columnsOpen}
        title="Edit columns"
        onClose={() => setColumnsOpen(false)}
        footer={
          <Button variant="primary" onClick={() => setColumnsOpen(false)}>
            Done
          </Button>
        }
      >
        <p className="small muted" style={{ marginBottom: 12 }}>
          Choose which properties appear in the table and the order they appear in.
        </p>
        <div className="stack gap-4">
          {orderedColumns.map((column, index) => (
            <div key={column.key} className="row-between" style={{ padding: "5px 0" }}>
              <label className="inline" style={{ gap: 8 }}>
                <input
                  type="checkbox"
                  className="checkbox"
                  checked={visibleKeys.includes(column.key)}
                  onChange={(event) => {
                    const next = event.target.checked
                      ? [...visibleKeys, column.key]
                      : visibleKeys.filter((key) => key !== column.key);
                    saveColumns(next, order);
                  }}
                />
                {column.label}
              </label>
              <div className="inline" style={{ gap: 2 }}>
                <IconButton
                  label={`Move ${column.label} up`}
                  disabled={index === 0}
                  onClick={() => {
                    const next = [...order];
                    [next[index - 1], next[index]] = [next[index], next[index - 1]];
                    saveColumns(visibleKeys, next);
                  }}
                >
                  <ArrowUp size={14} />
                </IconButton>
                <IconButton
                  label={`Move ${column.label} down`}
                  disabled={index === orderedColumns.length - 1}
                  onClick={() => {
                    const next = [...order];
                    [next[index + 1], next[index]] = [next[index], next[index + 1]];
                    saveColumns(visibleKeys, next);
                  }}
                >
                  <ArrowDown size={14} />
                </IconButton>
              </div>
            </div>
          ))}
        </div>
      </Modal>

      <Modal
        open={viewsOpen}
        title="Saved views"
        onClose={() => setViewsOpen(false)}
        footer={
          <Button variant="primary" onClick={() => setViewsOpen(false)}>
            Done
          </Button>
        }
      >
        <div className="stack gap-8">
          {(views.data?.views ?? []).map((view) => (
            <div key={view.id} className="row-between" style={{ borderBottom: "1px solid var(--border)", paddingBottom: 6 }}>
              <div>
                <div className="strong">{view.name}</div>
                <div className="tiny muted">
                  {view.isDefault ? "Default view · " : ""}
                  {JSON.parse(view.filters || "[]").length} filter(s)
                </div>
              </div>
              <div className="inline" style={{ gap: 2 }}>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => {
                    setEditView(view);
                    setEditName(view.name);
                  }}
                >
                  Rename
                </Button>
                <Button size="sm" variant="ghost" onClick={() => void duplicateView(view)}>
                  Duplicate
                </Button>
                <Button size="sm" variant="ghost" disabled={view.isDefault} onClick={() => setDeleteView(view)}>
                  Delete
                </Button>
              </div>
            </div>
          ))}
        </div>
      </Modal>

      <Modal
        open={saveOpen}
        title="Save current view"
        onClose={() => setSaveOpen(false)}
        footer={
          <>
            <Button variant="outline" onClick={() => setSaveOpen(false)}>
              Cancel
            </Button>
            <Button variant="primary" loading={saving} onClick={() => void saveView()}>
              Save view
            </Button>
          </>
        }
      >
        <label className="field">
          <span className="field-label">View name</span>
          <TextInput value={saveName} onChange={(event) => setSaveName(event.target.value)} placeholder="e.g. Roof-ready homeowners" />
        </label>
        <p className="small muted" style={{ marginTop: 10 }}>
          Saves the current filters, sort order, columns and column order to the database.
        </p>
      </Modal>

      <Modal
        open={Boolean(editView)}
        title="Rename view"
        onClose={() => setEditView(null)}
        footer={
          <>
            <Button variant="outline" onClick={() => setEditView(null)}>
              Cancel
            </Button>
            <Button variant="primary" onClick={() => void renameView()}>
              Save
            </Button>
          </>
        }
      >
        <label className="field">
          <span className="field-label">View name</span>
          <TextInput value={editName} onChange={(event) => setEditName(event.target.value)} />
        </label>
      </Modal>

      <ConfirmDialog
        open={Boolean(deleteView)}
        title="Delete saved view?"
        message={`“${deleteView?.name ?? ""}” will be removed for everyone. Records are not affected.`}
        confirmLabel="Delete view"
        loading={deleteLoading}
        onCancel={() => setDeleteView(null)}
        onConfirm={() => void removeView()}
      />
    </div>
  );
}
