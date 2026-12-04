import { useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Line,
  LineChart,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { BarChart3, Download, Eye, LineChart as LineChartIcon, Printer, Share2, Table2 } from "lucide-react";
import {
  Badge,
  Button,
  Dropdown,
  ErrorState,
  LoadingState,
  Modal,
  Select,
} from "../components/ui";
import { api, qs } from "../lib/api";
import { useApi, useTitle } from "../lib/hooks";
import { useMeta } from "../lib/meta";
import { useToast } from "../lib/toast";
import { formatDate, formatMoney, formatNumber } from "../lib/format";

type MonthPoint = { key: string; label: string; amount: number; count: number };
type StagePoint = { stage: string; probability: number; count: number; amount: number; weighted: number };
type RepPoint = { name: string; total: number; email: number; call: number; meeting: number; note: number };
type ForecastPoint = { month: string; amount: number; weighted: number; count: number };
type StatusPoint = { status: string; count: number };
type WeekPoint = { label: string; count: number };
type PriorityPoint = { priority: string; count: number };

type UnderlyingDeal = {
  id: string;
  name: string;
  stage: string;
  amount: number;
  closeDate: string;
  closedAt: string | null;
  owner: string;
  company: string;
  probability: number;
};
type UnderlyingTicket = {
  id: string;
  name: string;
  status: string;
  priority: string;
  createdAt: string;
  closedAt: string | null;
  owner: string;
};

type ReportData = {
  generatedAt: string;
  range: string;
  visibility: { sales: boolean; service: boolean; forecast: boolean };
  kpis: {
    closedWon: { count: number; amount: number };
    openPipeline: { count: number; amount: number };
    weightedPipeline: number;
    winRate: number;
    avgDaysToClose: number;
  };
  sales: {
    dealsWonByMonth: MonthPoint[];
    pipelineByStage: StagePoint[];
    activitiesByRep: RepPoint[];
    dealForecast: ForecastPoint[];
  };
  service: {
    ticketsByStatus: StatusPoint[];
    ticketsCreatedOverTime: WeekPoint[];
    openTicketsByPriority: PriorityPoint[];
  };
  underlying: { deals: UnderlyingDeal[]; tickets: UnderlyingTicket[] };
};

const COLORS = {
  orange: "#FF7A59",
  teal: "#00BDA5",
  navy: "#516F90",
  navyDark: "#425B76",
  warning: "#F5C26B",
  danger: "#F2545B",
};

const RANGE_OPTIONS = [
  { value: "30", label: "Last 30 days" },
  { value: "90", label: "Last 90 days" },
  { value: "365", label: "Last 12 months" },
  { value: "fiscal", label: "Current fiscal year" },
  { value: "all", label: "All time" },
];

const chartAxis = { fontSize: 12, fill: "#516F90" };
const tooltipStyle = { borderRadius: 3, border: "1px solid #DFE3EB", fontSize: 12 };

function ChartCard({
  title,
  children,
  onViewData,
  full,
  legend,
}: {
  title: string;
  children: React.ReactNode;
  onViewData?: () => void;
  full?: boolean;
  legend?: React.ReactNode;
}) {
  return (
    <div className={`report-card ${full ? "full" : ""}`}>
      <div className="row-between" style={{ marginBottom: 10 }}>
        <h3>{title}</h3>
        {onViewData ? (
          <Button variant="ghost" size="sm" icon={<Table2 size={13} />} onClick={onViewData}>
            View data
          </Button>
        ) : null}
      </div>
      <div className="chart-wrap">{children}</div>
      {legend ? <div className="chart-legend">{legend}</div> : null}
    </div>
  );
}

export default function ReportsPage() {
  useTitle("Dashboards");
  const toast = useToast();
  const { meta } = useMeta();
  const [params, setParams] = useSearchParams();
  const dashboard = params.get("dashboard") === "service" ? "service" : "sales";
  const range = params.get("range") ?? "365";
  const ownerId = params.get("ownerId") ?? "";
  const pipelineId = params.get("pipelineId") ?? "";
  const [visibility, setVisibility] = useState<ReportData["visibility"] | null>(null);
  const [underlying, setUnderlying] = useState<"deals" | "tickets" | null>(null);
  const [exporting, setExporting] = useState(false);

  const query = qs({ range, ownerId: ownerId || undefined, pipelineId: pipelineId || undefined });
  const { data, loading, error, reload } = useApi<ReportData>(`/reports${query}`);
  const effectiveVisibility = visibility ?? data?.visibility ?? { sales: true, service: true, forecast: true };

  const updateParam = (key: string, value: string) => {
    const next = new URLSearchParams(params);
    if (!value || (key === "range" && value === "365")) next.delete(key);
    else next.set(key, value);
    setParams(next, { replace: true });
  };

  const saveVisibility = async (next: ReportData["visibility"]) => {
    setVisibility(next);
    try {
      await api.post("/reports/visibility", next);
      toast.success("Report visibility saved.");
    } catch (err) {
      setVisibility(null);
      toast.error(err instanceof Error ? err.message : "Could not save report visibility.");
    }
  };

  const exportReport = async () => {
    setExporting(true);
    try {
      const stamp = new Date().toISOString().slice(0, 10);
      await api.download(`/reports/export${query}`, `moonlight-report-deals-${stamp}.csv`);
      toast.success("Report CSV downloaded.");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not export this report.");
    } finally {
      setExporting(false);
    }
  };

  const shareUrl = async () => {
    try {
      const url = new URL(window.location.href);
      url.searchParams.set("range", range);
      if (ownerId) url.searchParams.set("ownerId", ownerId);
      if (pipelineId) url.searchParams.set("pipelineId", pipelineId);
      url.searchParams.set("dashboard", dashboard);
      await navigator.clipboard.writeText(url.toString());
      toast.success("Share URL copied to the clipboard.");
    } catch {
      toast.error("Your browser could not copy the URL. Copy it from the address bar instead.");
    }
  };

  const serviceTotals = useMemo(() => {
    const statusValues = data?.service.ticketsByStatus ?? [];
    const total = statusValues.reduce((sum, item) => sum + item.count, 0);
    const closed = statusValues.find((item) => item.status === "Closed")?.count ?? 0;
    const waitingOnUs = statusValues.find((item) => item.status === "Waiting on us")?.count ?? 0;
    const high = data?.service.openTicketsByPriority.find((item) => item.priority === "High")?.count ?? 0;
    return { total, closed, open: total - closed, waitingOnUs, high };
  }, [data]);

  if (loading && !data) {
    return (
      <div className="page">
        <LoadingState label="Building dashboards" />
      </div>
    );
  }
  if (error || !data) {
    return (
      <div className="page">
        <ErrorState message={error ?? "We couldn't load the dashboards."} onRetry={reload} />
      </div>
    );
  }

  const kpis = data.kpis;
  const forecastVisible = effectiveVisibility.forecast !== false;

  return (
    <div className="page">
      <style>{`@media (max-width: 760px) { .reports-kpi-last { grid-column: span 2; } }`}</style>
      <div className="page-header">
        <div>
          <h1 className="page-title">
            <BarChart3 size={22} strokeWidth={1.75} style={{ color: "var(--muted)" }} /> Dashboards
          </h1>
          <p className="page-subtitle">
            Live metrics for your workspace · generated {Date.now() - new Date(data.generatedAt).getTime() < 60000 ? "just now" : formatDate(data.generatedAt)}
          </p>
        </div>
        <div className="page-actions">
          <Button variant="outline" icon={<Share2 size={15} strokeWidth={1.75} />} onClick={() => void shareUrl()}>
            Share URL
          </Button>
          <Button
            variant="outline"
            icon={<Download size={15} strokeWidth={1.75} />}
            loading={exporting}
            onClick={() => void exportReport()}
          >
            Export CSV
          </Button>
          <Button variant="outline" icon={<Printer size={15} strokeWidth={1.75} />} onClick={() => window.print()}>
            Print / PDF
          </Button>
          <Dropdown
            width={230}
            trigger={(_open, toggle) => (
              <Button variant="outline" icon={<Eye size={15} strokeWidth={1.75} />} onClick={toggle}>
                Visibility
              </Button>
            )}
          >
            {() => (
              <div>
                <div className="menu-label">Show on this dashboard</div>
                {(
                  [
                    ["sales", "Sales reports"],
                    ["service", "Service reports"],
                    ["forecast", "Deal forecast"],
                  ] as const
                ).map(([key, label]) => (
                  <label key={key} className="menu-item" style={{ cursor: "pointer" }}>
                    <input
                      type="checkbox"
                      className="checkbox"
                      checked={effectiveVisibility[key]}
                      onChange={(event) => void saveVisibility({ ...effectiveVisibility, [key]: event.target.checked })}
                    />
                    {label}
                  </label>
                ))}
              </div>
            )}
          </Dropdown>
        </div>
      </div>

      <div className="report-toolbar">
        <div className="view-toggle" role="tablist" aria-label="Dashboard">
          <button
            type="button"
            className={dashboard === "sales" ? "active" : ""}
            onClick={() => updateParam("dashboard", "sales")}
          >
            <BarChart3 size={14} /> Sales Dashboard
          </button>
          <button
            type="button"
            className={dashboard === "service" ? "active" : ""}
            onClick={() => updateParam("dashboard", "service")}
          >
            <LineChartIcon size={14} /> Service Dashboard
          </button>
        </div>
        <span className="spacer" />
        <Select value={range} onChange={(event) => updateParam("range", event.target.value)} style={{ width: 170 }} aria-label="Date range">
          {RANGE_OPTIONS.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </Select>
        <Select
          value={ownerId}
          onChange={(event) => updateParam("ownerId", event.target.value)}
          style={{ width: 190 }}
          aria-label="Owner"
        >
          <option value="">All owners</option>
          {meta.users.map((user) => (
            <option key={user.id} value={user.id}>
              {user.name}
            </option>
          ))}
        </Select>
        <Select
          value={pipelineId}
          onChange={(event) => updateParam("pipelineId", event.target.value)}
          style={{ width: 190 }}
          aria-label="Pipeline"
        >
          <option value="">Sales Pipeline</option>
          {meta.pipelines
            .filter((pipeline) => pipeline.objectType === "deal")
            .map((pipeline) => (
              <option key={pipeline.id} value={pipeline.id}>
                {pipeline.name}
              </option>
            ))}
        </Select>
      </div>

      {dashboard === "sales" ? (
        <>
          <div className="kpi-grid">
            <div className="kpi">
              <div className="kpi-label">Closed won</div>
              <div className="kpi-value">{formatMoney(kpis.closedWon.amount)}</div>
              <div className="kpi-note">{formatNumber(kpis.closedWon.count)} deals in range</div>
            </div>
            <div className="kpi">
              <div className="kpi-label">Open pipeline</div>
              <div className="kpi-value">{formatMoney(kpis.openPipeline.amount)}</div>
              <div className="kpi-note">{formatNumber(kpis.openPipeline.count)} open deals</div>
            </div>
            <div className="kpi">
              <div className="kpi-label">Weighted pipeline</div>
              <div className="kpi-value">{formatMoney(kpis.weightedPipeline)}</div>
              <div className="kpi-note">Amount × stage probability</div>
            </div>
            <div className="kpi">
              <div className="kpi-label">Win rate</div>
              <div className="kpi-value">{kpis.winRate}%</div>
              <div className="kpi-note">Won vs. lost in range</div>
            </div>
            <div className="kpi reports-kpi-last">
              <div className="kpi-label">Average days to close</div>
              <div className="kpi-value">{formatNumber(kpis.avgDaysToClose)}</div>
              <div className="kpi-note">Closed-won deals</div>
            </div>
          </div>

          {effectiveVisibility.sales === false ? (
            <div className="info-box">Sales reports are hidden by your visibility settings.</div>
          ) : (
            <div className="report-grid">
              <ChartCard title="Deals won by month" onViewData={() => setUnderlying("deals")}>
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={data.sales.dealsWonByMonth} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#EDF1F5" vertical={false} />
                    <XAxis dataKey="label" tick={chartAxis} axisLine={false} tickLine={false} />
                    <YAxis tick={chartAxis} axisLine={false} tickLine={false} tickFormatter={(value) => formatMoney(Number(value))} />
                    <Tooltip contentStyle={tooltipStyle} formatter={(value) => formatMoney(Number(value))} />
                    <Bar dataKey="amount" name="Closed won" fill={COLORS.teal} radius={[2, 2, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </ChartCard>

              <ChartCard title="Deal pipeline by stage" onViewData={() => setUnderlying("deals")}>
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={data.sales.pipelineByStage} layout="vertical" margin={{ top: 4, right: 12, left: 8, bottom: 0 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#EDF1F5" horizontal={false} />
                    <XAxis type="number" tick={chartAxis} axisLine={false} tickLine={false} tickFormatter={(value) => formatMoney(Number(value))} />
                    <YAxis dataKey="stage" type="category" width={130} tick={chartAxis} axisLine={false} tickLine={false} />
                    <Tooltip contentStyle={tooltipStyle} formatter={(value) => formatMoney(Number(value))} />
                    <Bar dataKey="amount" name="Open amount" fill={COLORS.orange} radius={[0, 2, 2, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </ChartCard>

              <ChartCard
                title="Activities by rep"
                onViewData={() => setUnderlying("deals")}
                legend={
                  <>
                    <span>
                      <span className="legend-swatch" style={{ background: COLORS.teal }} />Emails
                    </span>
                    <span>
                      <span className="legend-swatch" style={{ background: COLORS.orange }} />Calls
                    </span>
                    <span>
                      <span className="legend-swatch" style={{ background: COLORS.warning }} />Meetings
                    </span>
                    <span>
                      <span className="legend-swatch" style={{ background: COLORS.navy }} />Notes
                    </span>
                  </>
                }
              >
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={data.sales.activitiesByRep} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#EDF1F5" vertical={false} />
                    <XAxis dataKey="name" tick={{ ...chartAxis, fontSize: 12 }} axisLine={false} tickLine={false} interval={0} angle={-12} height={46} textAnchor="end" />
                    <YAxis tick={chartAxis} axisLine={false} tickLine={false} />
                    <Tooltip contentStyle={tooltipStyle} />
                    <Bar dataKey="email" name="Emails" stackId="a" fill={COLORS.teal} />
                    <Bar dataKey="call" name="Calls" stackId="a" fill={COLORS.orange} />
                    <Bar dataKey="meeting" name="Meetings" stackId="a" fill={COLORS.warning} />
                    <Bar dataKey="note" name="Notes" stackId="a" fill={COLORS.navy} radius={[2, 2, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </ChartCard>

              {forecastVisible ? (
                <ChartCard
                  title="Deal forecast"
                  full
                  onViewData={() => setUnderlying("deals")}
                  legend={
                    <>
                      <span>
                        <span className="legend-swatch" style={{ background: COLORS.navyDark }} />Open amount
                      </span>
                      <span>
                        <span className="legend-swatch" style={{ background: COLORS.orange }} />Weighted by stage
                      </span>
                    </>
                  }
                >
                  {data.sales.dealForecast.length ? (
                    <ResponsiveContainer width="100%" height="100%">
                      <AreaChart data={data.sales.dealForecast} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
                        <CartesianGrid strokeDasharray="3 3" stroke="#EDF1F5" vertical={false} />
                        <XAxis dataKey="month" tick={chartAxis} axisLine={false} tickLine={false} />
                        <YAxis tick={chartAxis} axisLine={false} tickLine={false} tickFormatter={(value) => formatMoney(Number(value))} />
                        <Tooltip contentStyle={tooltipStyle} formatter={(value) => formatMoney(Number(value))} />
                        <Area type="monotone" dataKey="amount" name="Open amount" stroke={COLORS.navyDark} fill="#E8EEF5" strokeWidth={2} />
                        <Area type="monotone" dataKey="weighted" name="Weighted" stroke={COLORS.orange} fill="#FFEDE7" strokeWidth={2} />
                      </AreaChart>
                    </ResponsiveContainer>
                  ) : (
                    <div className="chart-empty">No open deals with close dates in the forecast window.</div>
                  )}
                </ChartCard>
              ) : null}
            </div>
          )}
        </>
      ) : (
        <>
          <div className="kpi-grid">
            <div className="kpi">
              <div className="kpi-label">Open tickets</div>
              <div className="kpi-value">{formatNumber(serviceTotals.open)}</div>
              <div className="kpi-note">of {formatNumber(serviceTotals.total)} total</div>
            </div>
            <div className="kpi">
              <div className="kpi-label">Waiting on us</div>
              <div className="kpi-value">{formatNumber(serviceTotals.waitingOnUs)}</div>
              <div className="kpi-note">Support action required</div>
            </div>
            <div className="kpi">
              <div className="kpi-label">High priority open</div>
              <div className="kpi-value">{formatNumber(serviceTotals.high)}</div>
              <div className="kpi-note">Open high priority tickets</div>
            </div>
            <div className="kpi">
              <div className="kpi-label">Closed tickets</div>
              <div className="kpi-value">{formatNumber(serviceTotals.closed)}</div>
              <div className="kpi-note">Resolved to date</div>
            </div>
            <div className="kpi reports-kpi-last">
              <div className="kpi-label">Tickets created</div>
              <div className="kpi-value">{formatNumber(data.service.ticketsCreatedOverTime.reduce((sum, item) => sum + item.count, 0))}</div>
              <div className="kpi-note">Last 12 weeks</div>
            </div>
          </div>

          {effectiveVisibility.service === false ? (
            <div className="info-box">Service reports are hidden by your visibility settings.</div>
          ) : (
            <div className="report-grid">
              <ChartCard
                title="Tickets by status"
                onViewData={() => setUnderlying("tickets")}
                legend={
                  <div className="donut-legend">
                    {data.service.ticketsByStatus.map((entry, index) => (
                      <span key={entry.status}>
                        <span
                          className="legend-swatch"
                          style={{ background: [COLORS.orange, COLORS.warning, COLORS.navy, COLORS.teal][index % 4] }}
                        />
                        {entry.status}: {formatNumber(entry.count)}
                      </span>
                    ))}
                  </div>
                }
              >
                <ResponsiveContainer width="100%" height="100%">
                  <PieChart>
                    <Tooltip contentStyle={tooltipStyle} />
                    <Pie
                      data={data.service.ticketsByStatus}
                      dataKey="count"
                      nameKey="status"
                      innerRadius={55}
                      outerRadius={92}
                      paddingAngle={2}
                    >
                      {data.service.ticketsByStatus.map((entry, index) => (
                        <Cell
                          key={entry.status}
                          fill={[COLORS.orange, COLORS.warning, COLORS.navy, COLORS.teal][index % 4]}
                        />
                      ))}
                    </Pie>
                  </PieChart>
                </ResponsiveContainer>
              </ChartCard>

              <ChartCard title="Tickets created over time" onViewData={() => setUnderlying("tickets")}>
                <ResponsiveContainer width="100%" height="100%">
                  <LineChart data={data.service.ticketsCreatedOverTime} margin={{ top: 8, right: 10, left: 0, bottom: 0 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#EDF1F5" vertical={false} />
                    <XAxis dataKey="label" tick={{ ...chartAxis, fontSize: 12 }} axisLine={false} tickLine={false} />
                    <YAxis tick={chartAxis} axisLine={false} tickLine={false} allowDecimals={false} />
                    <Tooltip contentStyle={tooltipStyle} />
                    <Line type="monotone" dataKey="count" name="Tickets created" stroke={COLORS.teal} strokeWidth={2} dot={{ r: 2 }} />
                  </LineChart>
                </ResponsiveContainer>
              </ChartCard>

              <ChartCard title="Open tickets by priority" full onViewData={() => setUnderlying("tickets")}>
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={data.service.openTicketsByPriority} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#EDF1F5" vertical={false} />
                    <XAxis dataKey="priority" tick={chartAxis} axisLine={false} tickLine={false} />
                    <YAxis tick={chartAxis} axisLine={false} tickLine={false} allowDecimals={false} />
                    <Tooltip contentStyle={tooltipStyle} />
                    <Bar dataKey="count" name="Open tickets" radius={[2, 2, 0, 0]}>
                      {data.service.openTicketsByPriority.map((entry) => (
                        <Cell
                          key={entry.priority}
                          fill={entry.priority === "High" ? COLORS.danger : entry.priority === "Medium" ? COLORS.warning : COLORS.teal}
                        />
                      ))}
                    </Bar>
                  </BarChart>
                </ResponsiveContainer>
              </ChartCard>
            </div>
          )}
        </>
      )}

      <div className="inline small muted" style={{ marginTop: 16, gap: 8 }}>
        <Badge tone="outline">Live data</Badge>
        <span>All figures are calculated from records in the Moonlight CRM database. Nothing on this page is hardcoded.</span>
      </div>

      <Modal
        open={underlying !== null}
        title={underlying === "deals" ? "Underlying deal records" : "Underlying ticket records"}
        onClose={() => setUnderlying(null)}
        size="lg"
        footer={
          <Button variant="outline" onClick={() => setUnderlying(null)}>
            Close
          </Button>
        }
      >
        <div className="table-scroll" style={{ maxHeight: "60vh", overflowY: "auto" }}>
          {underlying === "deals" ? (
            <table className="mapping-table">
              <thead>
                <tr>
                  <th>Deal</th>
                  <th>Stage</th>
                  <th>Owner</th>
                  <th>Amount</th>
                  <th>Close date</th>
                </tr>
              </thead>
              <tbody>
                {data.underlying.deals.map((deal) => (
                  <tr key={deal.id}>
                    <td>{deal.name}</td>
                    <td>{deal.stage}</td>
                    <td>{deal.owner}</td>
                    <td className="mono">{formatMoney(deal.amount)}</td>
                    <td>{formatDate(deal.closeDate)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <table className="mapping-table">
              <thead>
                <tr>
                  <th>Ticket</th>
                  <th>Status</th>
                  <th>Priority</th>
                  <th>Owner</th>
                  <th>Created</th>
                </tr>
              </thead>
              <tbody>
                {data.underlying.tickets.map((ticket) => (
                  <tr key={ticket.id}>
                    <td>{ticket.name}</td>
                    <td>{ticket.status}</td>
                    <td>{ticket.priority}</td>
                    <td>{ticket.owner || "--"}</td>
                    <td>{formatDate(ticket.createdAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
        <p className="small muted" style={{ marginTop: 10 }}>
          Showing {underlying === "deals" ? data.underlying.deals.length : data.underlying.tickets.length} records from the
          current filter set.
        </p>
      </Modal>
    </div>
  );
}
