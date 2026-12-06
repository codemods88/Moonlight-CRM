import { useEffect, useMemo } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { ArrowDown, ArrowUp, ArrowUpDown, Inbox, RefreshCw, Tags } from "lucide-react";
import { Avatar, Badge, Button, ErrorState, LoadingState, Pagination, priorityTone, statusTone } from "../components/ui";
import { qs } from "../lib/api";
import { useApi, useTitle } from "../lib/hooks";
import { useAuth } from "../lib/auth";
import { formatDate } from "../lib/format";
import type { StoredFilter, Ticket } from "../types";

type TicketListResponse = {
  rows: Ticket[];
  total: number;
  page: number;
  pageSize: number;
  sort?: string;
  dir?: string;
};
type TicketSummaryResponse = {
  counts: {
    all: number;
    unassigned: number;
    mine: number;
    open: number;
    closed: number;
    following: number;
    new: number;
    waitingOnUs: number;
    highPriority: number;
  };
  rows?: Ticket[];
  total?: number;
  page?: number;
  pageSize?: number;
  sort?: string;
  dir?: string;
};

const EMPTY_COUNTS: TicketSummaryResponse["counts"] = {
  all: 0,
  unassigned: 0,
  mine: 0,
  open: 0,
  closed: 0,
  following: 0,
  new: 0,
  waitingOnUs: 0,
  highPriority: 0,
};

type TabKey = "summary" | "unassigned" | "mine" | "myOpen" | "allOpen" | "highOpen" | "following" | "allClosed";

const TAB_KEYS = new Set<string>([
  "summary",
  "unassigned",
  "mine",
  "myOpen",
  "allOpen",
  "highOpen",
  "following",
  "allClosed",
]);
const PAGE_SIZES = [25, 50, 100];

const SORT_KEYS: Record<string, string> = {
  name: "name",
  status: "status",
  priority: "priority",
  owner: "owner",
  createdAt: "createDate",
  source: "source",
  contact: "contact",
  category: "category",
};
const SORT_VALUES = new Set(Object.values(SORT_KEYS));

function pageFromParam(value: string | null): number {
  if (!value || !/^\d+$/.test(value)) return 1;
  const page = Number(value);
  return Number.isSafeInteger(page) && page > 0 ? page : 1;
}

function pageSizeFromParam(value: string | null): number {
  return value !== null && PAGE_SIZES.includes(Number(value)) ? Number(value) : 25;
}

function filtersFor(tab: TabKey, userId: string | undefined): StoredFilter[] | null {
  // Tickets always have an owner in the schema. This view is an explanatory
  // zero-state; it must not fall through to an unfiltered ticket list.
  if (tab === "unassigned") return null;
  if (tab === "mine") return [{ field: "ownerId", op: "eq", value: userId ?? "" }];
  if (tab === "myOpen")
    return [
      { field: "ownerId", op: "eq", value: userId ?? "" },
      { field: "status", op: "neq", value: "Closed" },
    ];
  if (tab === "following")
    return [
      { field: "ownerId", op: "eq", value: userId ?? "" },
      { field: "status", op: "neq", value: "Closed" },
    ];
  if (tab === "allOpen") return [{ field: "status", op: "neq", value: "Closed" }];
  if (tab === "highOpen")
    return [
      { field: "status", op: "neq", value: "Closed" },
      { field: "priority", op: "eq", value: "High" },
    ];
  if (tab === "allClosed") return [{ field: "status", op: "eq", value: "Closed" }];
  return [];
}

export default function HelpDeskPage() {
  useTitle("Help Desk");
  const { user } = useAuth();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const requestedTab = searchParams.get("tab");
  const requestedSort = searchParams.get("sort");
  const tab: TabKey = requestedTab && TAB_KEYS.has(requestedTab) ? (requestedTab as TabKey) : "summary";
  const sort = requestedSort && SORT_VALUES.has(requestedSort) ? requestedSort : "createDate";
  const dir = searchParams.get("dir") === "asc" ? "asc" : "desc";
  const page = pageFromParam(searchParams.get("page"));
  const pageSize = pageSizeFromParam(searchParams.get("pageSize"));

  const filters = useMemo(() => filtersFor(tab, user?.id), [tab, user?.id]);
  const summaryPath =
    tab === "summary"
      ? `/tickets/summary${qs({ include: "rows", page, pageSize, sort, dir })}`
      : "/tickets/summary";
  const summarySnapshot = useApi<TicketSummaryResponse>(summaryPath, [user?.id]);
  const listPath =
    tab === "summary" || filters === null
      ? null
      : `/tickets${qs({ page, pageSize, filters: JSON.stringify(filters), sort, dir })}`;
  const list = useApi<TicketListResponse>(listPath, [sort, dir, page, pageSize]);

  const activeQuery = tab === "summary" ? summarySnapshot : list;
  const rows = tab === "summary" ? summarySnapshot.data?.rows ?? [] : list.data?.rows ?? [];
  const total = tab === "summary" ? summarySnapshot.data?.total ?? 0 : list.data?.total ?? 0;
  const loading = summarySnapshot.loading || list.loading;
  const error = list.error ?? summarySnapshot.error;
  const reload = () => {
    summarySnapshot.reload();
    if (tab !== "summary") list.reload();
  };
  const counts = summarySnapshot.data?.counts ?? EMPTY_COUNTS;

  const applyView = (patch: {
    tab?: TabKey;
    sort?: string;
    dir?: "asc" | "desc";
    page?: number;
    pageSize?: number;
  }) => {
    const next = new URLSearchParams();
    next.set("tab", patch.tab ?? tab);
    next.set("sort", patch.sort ?? sort);
    next.set("dir", patch.dir ?? dir);
    next.set("page", String(patch.page ?? page));
    next.set("pageSize", String(patch.pageSize ?? pageSize));
    setSearchParams(next);
  };

  useEffect(() => {
    const next = new URLSearchParams(searchParams);
    let changed = false;
    if (searchParams.has("tab") && tab !== searchParams.get("tab")) {
      next.set("tab", tab);
      changed = true;
    }
    if (searchParams.has("sort") && sort !== searchParams.get("sort")) {
      next.set("sort", sort);
      changed = true;
    }
    if (searchParams.has("dir") && dir !== searchParams.get("dir")) {
      next.set("dir", dir);
      changed = true;
    }
    if (searchParams.has("page") && String(page) !== searchParams.get("page")) {
      next.set("page", String(page));
      changed = true;
    }
    if (searchParams.has("pageSize") && String(pageSize) !== searchParams.get("pageSize")) {
      next.set("pageSize", String(pageSize));
      changed = true;
    }
    if (filters === null && page !== 1) {
      next.set("page", "1");
      changed = true;
    }

    if (!loading) {
      const snapshotTotal = activeQuery.data?.total;
      if (snapshotTotal !== undefined) {
        const lastPage = Math.max(1, Math.ceil(snapshotTotal / pageSize));
        if (page > lastPage) {
          next.set("page", String(lastPage));
          changed = true;
        }
      }
    }

    if (changed) setSearchParams(next, { replace: true });
  }, [activeQuery.data, dir, filters, loading, page, pageSize, searchParams, setSearchParams, sort, tab]);

  const TABS: { key: TabKey; label: string; count?: number }[] = [
    { key: "summary", label: "Summary" },
    { key: "unassigned", label: "Unassigned", count: counts.unassigned },
    { key: "mine", label: "Assigned to me", count: counts.mine },
    { key: "myOpen", label: "My open", count: counts.following },
    { key: "allOpen", label: "All open", count: counts.open },
    { key: "highOpen", label: "High priority", count: counts.highPriority },
    { key: "following", label: "Following", count: counts.following },
    { key: "allClosed", label: "All closed", count: counts.closed },
  ];

  const selectTab = (nextTab: TabKey) => {
    applyView({ tab: nextTab, page: 1 });
  };

  const changeSort = (field: string) => {
    const key = SORT_KEYS[field] ?? field;
    if (sort === key) applyView({ page: 1, dir: dir === "asc" ? "desc" : "asc" });
    else applyView({ page: 1, sort: key, dir: "asc" });
  };

  const sortIcon = (field: string) => {
    const key = SORT_KEYS[field] ?? field;
    if (sort !== key) return <ArrowUpDown size={12} style={{ opacity: 0.45 }} aria-hidden="true" />;
    return dir === "asc" ? <ArrowUp size={12} aria-hidden="true" /> : <ArrowDown size={12} aria-hidden="true" />;
  };

  const emptyFor = (key: TabKey) => {
    if (key === "unassigned") return { title: "No unassigned tickets", message: "Every ticket in this portal currently has an owner. New conversations are triaged from the Inbox." };
    if (key === "allClosed") return { title: "No closed tickets", message: "Tickets appear here once support closes them." };
    if (key === "highOpen") return { title: "No high-priority open tickets", message: "High-priority tickets that are not closed will appear here." };
    if (key === "mine" || key === "myOpen" || key === "following")
      return { title: "Nothing assigned to you", message: "Tickets assigned to you will appear here with their current status." };
    return { title: "No open tickets", message: "There are no tickets matching this view right now." };
  };

  const empty = emptyFor(tab);

  return (
    <div className="page">
      <div className="page-header">
        <div>
          <div className="inline" style={{ gap: 8 }}>
            <h1 className="page-title">
              <Inbox size={22} strokeWidth={1.75} style={{ color: "var(--muted)" }} /> Help Desk
            </h1>
            <Badge tone="neutral">{summarySnapshot.data ? `${counts.all} tickets` : "…"}</Badge>
            <Badge tone="warning">{counts.waitingOnUs} waiting on us</Badge>
          </div>
          <p className="page-subtitle">Support pipeline for your workspace. Every number is calculated from saved tickets.</p>
        </div>
        <div className="page-actions">
          <Button variant="outline" icon={<RefreshCw size={15} />} onClick={reload}>
            Refresh
          </Button>
          <Link to="/tickets" className="btn btn-primary">
            <Tags size={15} strokeWidth={1.75} /> Open ticket pipeline
          </Link>
        </div>
      </div>

      <div className="tabs" role="tablist" aria-label="Help Desk views" style={{ marginBottom: 16 }}>
        {TABS.map((item) => (
          <button
            key={item.key}
            type="button"
            role="tab"
            aria-selected={tab === item.key}
            className={`tab ${tab === item.key ? "active" : ""}`}
            onClick={() => selectTab(item.key)}
          >
            {item.label}
            {item.count !== undefined ? <span className="count">{item.count}</span> : null}
          </button>
        ))}
      </div>

      {tab === "summary" ? (
        <>
          <div className="kpi-grid" style={{ marginBottom: 16 }}>
            <button type="button" className="kpi" style={{ textAlign: "left", cursor: "pointer" }} onClick={() => selectTab("allOpen")}>
              <div className="kpi-label">Open tickets</div>
              <div className="kpi-value">{counts.open}</div>
              <div className="kpi-note">Excludes closed tickets</div>
            </button>
            <button type="button" className="kpi" style={{ textAlign: "left", cursor: "pointer" }} onClick={() => selectTab("unassigned")}>
              <div className="kpi-label">Unassigned</div>
              <div className="kpi-value">{counts.unassigned}</div>
              <div className="kpi-note">Every ticket has an owner</div>
            </button>
            <button type="button" className="kpi" style={{ textAlign: "left", cursor: "pointer" }} onClick={() => selectTab("myOpen")}>
              <div className="kpi-label">Assigned to me</div>
              <div className="kpi-value">{counts.following}</div>
              <div className="kpi-note">Open tickets you own</div>
            </button>
            <button type="button" className="kpi" style={{ textAlign: "left", cursor: "pointer" }} onClick={() => selectTab("highOpen")}>
              <div className="kpi-label">High priority open</div>
              <div className="kpi-value">{counts.highPriority}</div>
              <div className="kpi-note">Prioritise these first</div>
            </button>
            <button type="button" className="kpi" style={{ textAlign: "left", cursor: "pointer" }} onClick={() => selectTab("allClosed")}>
              <div className="kpi-label">Closed</div>
              <div className="kpi-value">{counts.closed}</div>
              <div className="kpi-note">Resolved support tickets</div>
            </button>
          </div>
          <div className="card card-pad" style={{ marginBottom: 16 }}>
            <div className="row-between wrap" style={{ gap: 12 }}>
              <div>
                <div className="section-title">Support pipeline at a glance</div>
                <div className="small muted">
                  {counts.new} new · {counts.waitingOnUs} waiting on us · {counts.open} open · {counts.closed} closed
                </div>
              </div>
              <div className="inline wrap" style={{ gap: 6 }}>
                <Badge tone="danger">{counts.new} new</Badge>
                <Badge tone="warning">{counts.waitingOnUs} waiting on us</Badge>
                <Badge tone="success">{counts.closed} closed</Badge>
              </div>
            </div>
          </div>
        </>
      ) : null}

      <div className="index-card">
        <div className="card-header">
          <span className="panel-title">
            {TABS.find((item) => item.key === tab)?.label ?? "Tickets"}
            {tab === "following" ? <span className="tiny muted"> · tickets you own</span> : null}
          </span>
          <span className="tiny muted">
            {loading
              ? "Loading…"
              : `${total.toLocaleString("en-US")} total ticket${total === 1 ? "" : "s"} · sorted by ${sort} ${dir === "asc" ? "ascending" : "descending"}`}
          </span>
        </div>

        {error ? (
          <ErrorState message={error} onRetry={reload} />
        ) : loading && !rows.length ? (
          <LoadingState label="Loading tickets" />
        ) : !rows.length ? (
          <div className="empty-state">
            <h3>{empty.title}</h3>
            <p>{empty.message}</p>
            {tab === "unassigned" ? (
              <Button variant="outline" onClick={() => selectTab("allOpen")} style={{ marginTop: 12 }}>
                View open tickets
              </Button>
            ) : null}
          </div>
        ) : (
          <>
            <div className="table-wrap short">
              <table className="data-table">
                <caption className="sr-only">
                  {TABS.find((item) => item.key === tab)?.label ?? "Tickets"} table. Use the column headers to sort; focus a row and press Enter to open it.
                </caption>
                <thead>
                  <tr>
                    {[
                      { key: "name", label: "Ticket name" },
                      { key: "status", label: "Status" },
                      { key: "priority", label: "Priority" },
                      { key: "owner", label: "Ticket owner" },
                      { key: "createdAt", label: "Created" },
                      { key: "source", label: "Source" },
                      { key: "contact", label: "Associated contact" },
                      { key: "category", label: "Category" },
                    ].map((column) => {
                      const key = SORT_KEYS[column.key] ?? column.key;
                      return (
                        <th
                          key={column.key}
                          scope="col"
                          className="sortable sortable-button"
                          aria-sort={sort === key ? (dir === "asc" ? "ascending" : "descending") : "none"}
                        >
                          <button
                            type="button"
                            className="table-sort-button"
                            onClick={() => changeSort(column.key)}
                            aria-label={`Sort by ${column.label}`}
                          >
                            {column.label}
                            {sortIcon(column.key)}
                          </button>
                        </th>
                      );
                    })}
                  </tr>
                </thead>
                <tbody>
                  {rows.map((ticket) => (
                    <tr
                      key={ticket.id}
                      tabIndex={0}
                      onClick={() => navigate(`/tickets/${ticket.id}`)}
                      onKeyDown={(event) => {
                        if (event.target !== event.currentTarget) return;
                        if (event.key === "Enter" || event.key === " ") {
                          event.preventDefault();
                          navigate(`/tickets/${ticket.id}`);
                        }
                      }}
                    >
                      <td>
                        <Link to={`/tickets/${ticket.id}`} className="cell-strong" onClick={(event) => event.stopPropagation()}>
                          {ticket.name}
                        </Link>
                      </td>
                      <td>
                        <Badge tone={statusTone(ticket.status)}>{ticket.status}</Badge>
                      </td>
                      <td>
                        <Badge tone={priorityTone(ticket.priority)}>{ticket.priority}</Badge>
                      </td>
                      <td>
                        <span className="owner-cell">
                          <Avatar name={ticket.owner?.name ?? "--"} size={22} />
                          <span className="truncate">{ticket.owner?.name ?? "--"}</span>
                        </span>
                      </td>
                      <td className="nowrap muted">{formatDate(ticket.createdAt)}</td>
                      <td>{ticket.source}</td>
                      <td className="truncate-cell">
                        {ticket.primaryContact ? `${ticket.primaryContact.firstName} ${ticket.primaryContact.lastName}` : "--"}
                      </td>
                      <td>{ticket.category}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="mobile-cards">
              {rows.map((ticket) => (
                <Link key={ticket.id} to={`/tickets/${ticket.id}`} className="mobile-card" style={{ textDecoration: "none" }}>
                  <div className="mobile-card-top">
                    <div>
                      <div className="mobile-card-name">{ticket.name}</div>
                      <div className="mobile-card-sub">
                        {ticket.primaryContact ? `${ticket.primaryContact.firstName} ${ticket.primaryContact.lastName}` : "No contact"} ·{" "}
                        {formatDate(ticket.createdAt)}
                      </div>
                    </div>
                    <Badge tone={priorityTone(ticket.priority)}>{ticket.priority}</Badge>
                  </div>
                  <div className="inline wrap" style={{ gap: 6, marginTop: 8 }}>
                    <Badge tone={statusTone(ticket.status)}>{ticket.status}</Badge>
                    <span className="tiny muted">{ticket.owner?.name ?? "Unassigned"}</span>
                    <span className="tiny muted">· {ticket.category}</span>
                  </div>
                </Link>
              ))}
            </div>
          </>
        )}

        {activeQuery.data && total > pageSize ? (
          <Pagination
            page={page}
            pageSize={pageSize}
            total={total}
            onPage={(nextPage) => applyView({ page: nextPage })}
            onPageSize={(size) => applyView({ pageSize: size, page: 1 })}
            showJump
          />
        ) : null}
      </div>
    </div>
  );
}
