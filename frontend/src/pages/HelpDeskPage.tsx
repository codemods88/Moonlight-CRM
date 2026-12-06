import { useEffect, useMemo, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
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
  const [tab, setTab] = useState<TabKey>("summary");
  const [sort, setSort] = useState("createDate");
  const [dir, setDir] = useState<"asc" | "desc">("desc");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);

  const summaryQuery = useApi<TicketSummaryResponse>("/tickets/summary", [user?.id]);

  const filters = useMemo(() => filtersFor(tab, user?.id), [tab, user?.id]);
  const summaryListPath =
    tab === "summary"
      ? `/tickets${qs({ page, pageSize, filters: "[]", sort, dir })}`
      : null;
  const summaryList = useApi<TicketListResponse>(summaryListPath, [sort, dir, page, pageSize]);
  const listPath =
    tab === "summary" || filters === null
      ? null
      : `/tickets${qs({ page, pageSize, filters: JSON.stringify(filters), sort, dir })}`;
  const list = useApi<TicketListResponse>(listPath, [sort, dir, page, pageSize]);

  const activeQuery = tab === "summary" ? summaryList : list;
  const rows = activeQuery.data?.rows ?? [];
  const total = activeQuery.data?.total ?? 0;
  const loading = activeQuery.loading || (tab === "summary" && summaryQuery.loading);
  const error = activeQuery.error ?? (tab === "summary" ? summaryQuery.error : null);
  const reload = () => {
    summaryQuery.reload();
    activeQuery.reload();
  };
  const counts = summaryQuery.data?.counts ?? EMPTY_COUNTS;

  useEffect(() => {
    if (!activeQuery.data) return;
    const lastPage = Math.max(1, Math.ceil(activeQuery.data.total / pageSize));
    if (page > lastPage) setPage(lastPage);
  }, [activeQuery.data, page, pageSize]);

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
    setTab(nextTab);
    setPage(1);
  };

  const changeSort = (field: string) => {
    const key = SORT_KEYS[field] ?? field;
    setPage(1);
    if (sort === key) setDir((value) => (value === "asc" ? "desc" : "asc"));
    else {
      setSort(key);
      setDir("asc");
    }
  };

  const sortIcon = (field: string) => {
    const key = SORT_KEYS[field] ?? field;
    if (sort !== key) return <ArrowUpDown size={12} style={{ opacity: 0.45 }} />;
    return dir === "asc" ? <ArrowUp size={12} /> : <ArrowDown size={12} />;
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
            <Badge tone="neutral">{summaryQuery.data ? `${counts.all} tickets` : "…"}</Badge>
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
                    ].map((column) => (
                      <th key={column.key} className="sortable" onClick={() => changeSort(column.key)}>
                        <span className="table-sort">
                          {column.label}
                          {sortIcon(column.key)}
                        </span>
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {rows.map((ticket) => (
                    <tr key={ticket.id} onClick={() => navigate(`/tickets/${ticket.id}`)}>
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
            onPage={setPage}
            onPageSize={(size) => {
              setPageSize(size);
              setPage(1);
            }}
          />
        ) : null}
      </div>
    </div>
  );
}
