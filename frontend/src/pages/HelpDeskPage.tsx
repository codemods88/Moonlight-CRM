import { useMemo, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { ArrowDown, ArrowUp, ArrowUpDown, Inbox, RefreshCw, Tags } from "lucide-react";
import { Avatar, Badge, Button, ErrorState, LoadingState, priorityTone, statusTone } from "../components/ui";
import { qs } from "../lib/api";
import { useApi, useTitle } from "../lib/hooks";
import { useAuth } from "../lib/auth";
import { formatDate } from "../lib/format";
import type { StoredFilter, Ticket } from "../types";

type TicketListResponse = { rows: Ticket[]; total: number; sort?: string; dir?: string };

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

  const countsPath = `/tickets${qs({ pageSize: 1000, filters: "[]", sort, dir })}`;
  const countsQuery = useApi<TicketListResponse>(countsPath, [sort, dir]);

  const filters = useMemo(() => filtersFor(tab, user?.id), [tab, user?.id]);
  const listPath =
    tab === "summary" || filters === null
      ? null
      : `/tickets${qs({ pageSize: 1000, filters: JSON.stringify(filters), sort, dir })}`;
  const list = useApi<TicketListResponse>(listPath, [sort, dir]);

  const rows = tab === "summary" ? countsQuery.data?.rows ?? [] : list.data?.rows ?? [];
  const loading = tab === "summary" ? countsQuery.loading : list.loading;
  const error = tab === "summary" ? countsQuery.error : list.error;
  const reload = tab === "summary" ? countsQuery.reload : list.reload;

  const allRows = countsQuery.data?.rows ?? [];
  const openRows = allRows.filter((row) => row.status !== "Closed");
  const counts = {
    all: allRows.length,
    unassigned: allRows.filter((row) => !row.ownerId).length,
    mine: allRows.filter((row) => row.ownerId === user?.id).length,
    open: openRows.length,
    closed: allRows.filter((row) => row.status === "Closed").length,
    following: openRows.filter((row) => row.ownerId === user?.id).length,
    new: allRows.filter((row) => row.status === "New").length,
    waitingOnUs: allRows.filter((row) => row.status === "Waiting on us").length,
    highPriority: openRows.filter((row) => row.priority === "High").length,
  };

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

  const changeSort = (field: string) => {
    const key = SORT_KEYS[field] ?? field;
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
            <Badge tone="neutral">{countsQuery.data ? `${counts.all} tickets` : "…"}</Badge>
            <Badge tone="warning">{counts.waitingOnUs} waiting on us</Badge>
          </div>
          <p className="page-subtitle">Support pipeline for your workspace. Every number is calculated from saved tickets.</p>
        </div>
        <div className="page-actions">
          <Button variant="outline" icon={<RefreshCw size={15} />} onClick={() => { countsQuery.reload(); if (listPath) list.reload(); }}>
            Refresh
          </Button>
          <Link to="/tickets" className="btn btn-primary">
            <Tags size={15} strokeWidth={1.75} /> Open ticket pipeline
          </Link>
        </div>
      </div>

      <div className="tabs" style={{ marginBottom: 16 }}>
        {TABS.map((item) => (
          <button
            key={item.key}
            type="button"
            className={`tab ${tab === item.key ? "active" : ""}`}
            onClick={() => setTab(item.key)}
          >
            {item.label}
            {item.count !== undefined ? <span className="count">{item.count}</span> : null}
          </button>
        ))}
      </div>

      {tab === "summary" ? (
        <>
          <div className="kpi-grid" style={{ marginBottom: 16 }}>
            <button type="button" className="kpi" style={{ textAlign: "left", cursor: "pointer" }} onClick={() => setTab("allOpen")}>
              <div className="kpi-label">Open tickets</div>
              <div className="kpi-value">{counts.open}</div>
              <div className="kpi-note">Excludes closed tickets</div>
            </button>
            <button type="button" className="kpi" style={{ textAlign: "left", cursor: "pointer" }} onClick={() => setTab("unassigned")}>
              <div className="kpi-label">Unassigned</div>
              <div className="kpi-value">{counts.unassigned}</div>
              <div className="kpi-note">Every ticket has an owner</div>
            </button>
            <button type="button" className="kpi" style={{ textAlign: "left", cursor: "pointer" }} onClick={() => setTab("myOpen")}>
              <div className="kpi-label">Assigned to me</div>
              <div className="kpi-value">{counts.following}</div>
              <div className="kpi-note">Open tickets you own</div>
            </button>
            <button type="button" className="kpi" style={{ textAlign: "left", cursor: "pointer" }} onClick={() => setTab("highOpen")}>
              <div className="kpi-label">High priority open</div>
              <div className="kpi-value">{counts.highPriority}</div>
              <div className="kpi-note">Prioritise these first</div>
            </button>
            <button type="button" className="kpi" style={{ textAlign: "left", cursor: "pointer" }} onClick={() => setTab("allClosed")}>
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
            {loading ? "Loading…" : `${rows.length} record${rows.length === 1 ? "" : "s"} · sorted by ${sort} ${dir === "asc" ? "ascending" : "descending"}`}
          </span>
        </div>

        {error ? (
          <ErrorState message={error} onRetry={reload} />
        ) : tab === "unassigned" ? (
          <div className="empty-state">
            <h3>{empty.title}</h3>
            <p>{empty.message}</p>
            <Button variant="outline" onClick={() => setTab("allOpen")} style={{ marginTop: 12 }}>
              View open tickets
            </Button>
          </div>
        ) : loading && !rows.length ? (
          <LoadingState label="Loading tickets" />
        ) : !rows.length ? (
          <div className="empty-state">
            <h3>{empty.title}</h3>
            <p>{empty.message}</p>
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
      </div>
    </div>
  );
}
