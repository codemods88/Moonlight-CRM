import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import {
  AlertTriangle,
  CheckCircle2,
  ClipboardCheck,
  Copy,
  Database,
  LifeBuoy,
  RefreshCw,
  ServerCrash,
  ShieldCheck,
  Trash2,
} from "lucide-react";
import { Badge, Button } from "../components/ui";
import { useApi, useTitle } from "../lib/hooks";
import {
  clearClientErrors,
  formatClientErrorContext,
  readClientErrors,
  type ClientErrorContext,
} from "../lib/errorContext";

type Health = { ok: boolean; app: string; db: string; code?: string };

const AI_CURL = [
  "curl -sS -o /dev/null -w '%{http_code}\\n' \\",
  '  "${AI_BASE_URL:-https://api.openai.com/v1}/models" \\',
  '  -H "Authorization: Bearer ${OPENAI_API_KEY:?set OPENAI_API_KEY}"',
].join("\n");

const ERROR_HELP: Array<{
  code: string;
  status: string;
  meaning: string;
  action: string;
}> = [
  {
    code: "CLIENT_RENDER_ERROR",
    status: "Browser",
    meaning: "A page component crashed while rendering.",
    action: "Reload once. If it repeats, copy the diagnostic report and send it to an administrator.",
  },
  {
    code: "CLIENT_UNHANDLED_ERROR",
    status: "Browser",
    meaning: "A browser event handler failed outside React's error boundary.",
    action: "Copy the newest report from this page. Note the page and the last action you took.",
  },
  {
    code: "CLIENT_UNHANDLED_REJECTION",
    status: "Browser",
    meaning: "A background request or promise rejected without a handler.",
    action: "Refresh and retry. If it persists, check the API health panel and send the report.",
  },
  {
    code: "INTERNAL_ERROR",
    status: "500",
    meaning: "The API hit an unexpected server error.",
    action: "Copy the reference. An administrator should search JSON logs for the requestId and inspect the first server stack trace.",
  },
  {
    code: "DB_UNAVAILABLE",
    status: "503",
    meaning: "The database health check failed.",
    action: "Check database availability, credentials, disk space and the DATABASE_URL. Do not retry migrations until the database is reachable.",
  },
  {
    code: "SERVICE_UNAVAILABLE",
    status: "503",
    meaning: "A required dependency or feature is unavailable.",
    action: "Check the API health and dependency logs; confirm the relevant environment variables before restarting.",
  },
  {
    code: "UPSTREAM_ERROR",
    status: "502",
    meaning: "A provider such as Stripe or an AI service returned an unusable response.",
    action: "Retry later. If it continues, check the provider status page and the server logs for the provider request.",
  },
  {
    code: "AUTH_REQUIRED",
    status: "401",
    meaning: "The session is missing or expired.",
    action: "Sign in again. If every user is affected, check APP_ORIGIN, BETTER_AUTH_URL and the auth secret.",
  },
  {
    code: "FORBIDDEN",
    status: "403",
    meaning: "The signed-in account does not have permission.",
    action: "Confirm the role, team, mailbox and record shares. Administrators can inspect the audit log for access.denied.",
  },
  {
    code: "MFA_REQUIRED",
    status: "403",
    meaning: "The workspace requires administrator MFA enrolment.",
    action: "Open Settings → Security and finish enrolment. Use the documented first-admin recovery command if the authenticator is lost.",
  },
  {
    code: "BOOTSTRAP_SETUP_REQUIRED",
    status: "403",
    meaning: "The first Super Admin has not completed mandatory setup.",
    action: "Complete the setup screen. If the account is locked out, run the operator recovery command; never create a second owner manually.",
  },
  {
    code: "BOOTSTRAP_OWNER_MISMATCH",
    status: "403",
    meaning: "The first workspace is being claimed by an account other than BOOTSTRAP_ADMIN_EMAIL.",
    action: "Sign in as the configured owner, or have the operator correct the environment before the first claim.",
  },
  {
    code: "WORKSPACE_BOOTSTRAP_CLAIM_LOST",
    status: "409",
    meaning: "Two requests tried to create the first workspace at the same time.",
    action: "Refresh and check whether the workspace now exists. Do not retry blindly or create a manual duplicate.",
  },
  {
    code: "SETUP_TOKEN_RATE_LIMITED",
    status: "429",
    meaning: "Too many incorrect first-workspace setup tokens were tried.",
    action: "Wait for the retry window, verify the deployment secret, and keep the token out of logs and tickets.",
  },
  {
    code: "CSRF_REQUIRED",
    status: "403",
    meaning: "A cookie-authenticated mutation arrived without its CSRF header.",
    action: "Reload the app before retrying. Check a proxy or integration that may be stripping X-Moonlight-CSRF.",
  },
  {
    code: "RATE_LIMITED",
    status: "429",
    meaning: "Too many requests were sent in a short period.",
    action: "Wait for the Retry-After interval. If a single client causes it, check for a polling loop or a stuck retry.",
  },
  {
    code: "PROCESS_STARTUP_FAILED",
    status: "Process",
    meaning: "The API could not finish booting.",
    action: "Read the startup log for the missing secret, migration or database error. Fix the environment and restart; do not bypass production checks.",
  },
  {
    code: "PROCESS_UNCAUGHT_EXCEPTION",
    status: "Process",
    meaning: "The API process stopped on an uncaught exception.",
    action: "The process manager should restart it. Preserve the log, identify the first fatal stack and use the rollback/restore playbook if data is involved.",
  },
];

function timeLabel(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString();
}

export default function TroubleshootingPage() {
  useTitle("Troubleshooting & recovery");
  const health = useApi<Health>("/health");
  const [errors, setErrors] = useState<ClientErrorContext[]>(() => readClientErrors());
  const [copied, setCopied] = useState<string | null>(null);

  const supportBundle = useMemo(() => {
    const latestHealth = health.data
      ? `API health: ${health.data.ok ? "ok" : "failed"} · database: ${health.data.db}`
      : health.error
        ? `API health: unreachable (${health.error})`
        : "API health: not loaded";
    return [
      "Moonlight CRM support bundle",
      `Generated (UTC): ${new Date().toISOString()}`,
      `Page: ${window.location.pathname}${window.location.search}`,
      latestHealth,
      "",
      ...errors.map(formatClientErrorContext),
    ].join("\n\n");
  }, [errors, health.data, health.error]);

  const copy = async (key: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(key);
      window.setTimeout(() => setCopied((value) => (value === key ? null : value)), 2_000);
    } catch {
      setCopied(null);
    }
  };

  const clear = () => {
    clearClientErrors();
    setErrors([]);
  };

  return (
    <div className="pricing-shell">
      <nav className="pricing-nav">
        <Link to="/" className="pricing-brand">
          <LifeBuoy size={24} /> Moonlight CRM · Recovery
        </Link>
        <div className="inline" style={{ gap: 16 }}>
          <Link to="/pricing">Pricing</Link>
          <Link to="/contacts" className="btn btn-primary btn-sm">
            Back to app
          </Link>
        </div>
      </nav>

      <main className="pricing-content">
        <section className="pricing-hero">
          <Badge tone="info">Operations & support</Badge>
          <h1>Something went wrong. Here is how to recover it.</h1>
          <p>
            Start with the error reference and request ID. They connect a browser report to the server log line
            that contains the real stack trace.
          </p>
        </section>

        <div className="troubleshooting-grid">
          <section className="settings-card">
            <div className="row-between" style={{ gap: 12, flexWrap: "wrap" }}>
              <div>
                <h2 className="section-title">1. First response</h2>
                <p className="small muted">Do not repeat the same write until you know whether it succeeded.</p>
              </div>
              <AlertTriangle size={20} style={{ color: "var(--warning, #b7791f)" }} />
            </div>
            <ol className="troubleshooting-steps">
              <li>Copy the error reference shown on the crash screen, or open the browser history below.</li>
              <li>Check the API health panel. If the database is down, stop retrying writes and alert the operator.</li>
              <li>Reload once. If the crash repeats on the same page, preserve the report and avoid redeploying over the logs.</li>
              <li>Give the administrator the reference, request ID, UTC time, page, workspace and your last action.</li>
              <li>For data loss or a bad deployment, stop the API and use the repository restore or rollback playbook.</li>
            </ol>
          </section>

          <section className="settings-card">
            <div className="row-between" style={{ gap: 12, flexWrap: "wrap" }}>
              <div>
                <h2 className="section-title">Service health</h2>
                <p className="small muted">Public health endpoint used by the deployment check.</p>
              </div>
              <Button variant="outline" size="sm" loading={health.loading} onClick={health.reload}>
                <RefreshCw size={14} /> Recheck
              </Button>
            </div>
            <div className="troubleshooting-health">
              <div className="troubleshooting-health-icon">
                {health.loading ? (
                  <RefreshCw size={22} className="spin-icon" />
                ) : health.data?.ok ? (
                  <CheckCircle2 size={22} />
                ) : (
                  <ServerCrash size={22} />
                )}
              </div>
              <div>
                <div className="strong">
                  {health.loading
                    ? "Checking API…"
                    : health.data?.ok
                      ? "API and database are responding"
                      : health.data
                        ? "API is up, database is unavailable"
                        : "API health could not be read"}
                </div>
                <div className="small muted">
                  {health.data
                    ? `${health.data.app} · database ${health.data.db}`
                    : health.error ?? "No health response yet."}
                </div>
              </div>
            </div>
            <p className="tiny muted" style={{ marginTop: 10 }}>
              A public health response is not proof that backups, email or billing webhooks are working. The
              administrator should check structured logs and the metrics endpoint.
            </p>
          </section>
        </div>

        <section className="settings-card" style={{ marginTop: 18 }}>
          <div className="row-between" style={{ gap: 12, flexWrap: "wrap" }}>
            <div>
              <h2 className="section-title">2. Error codes and first action</h2>
              <p className="small muted">Stable codes are safe to quote in logs and support tickets.</p>
            </div>
            <Button variant="outline" size="sm" onClick={() => void copy("bundle", supportBundle)}>
              {copied === "bundle" ? <ClipboardCheck size={14} /> : <Copy size={14} />}
              {copied === "bundle" ? "Bundle copied" : "Copy support bundle"}
            </Button>
          </div>
          <div className="troubleshooting-table-wrap">
            <table className="troubleshooting-table">
              <thead>
                <tr>
                  <th>Code</th>
                  <th>Meaning</th>
                  <th>First action</th>
                </tr>
              </thead>
              <tbody>
                {ERROR_HELP.map((row) => (
                  <tr key={row.code}>
                    <td>
                      <code>{row.code}</code>
                      <span className="troubleshooting-status">{row.status}</span>
                    </td>
                    <td>{row.meaning}</td>
                    <td>{row.action}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        <section className="settings-card" style={{ marginTop: 18 }}>
          <div className="row-between" style={{ gap: 12, flexWrap: "wrap" }}>
            <div>
              <h2 className="section-title">3. Browser error history</h2>
              <p className="small muted">
                Stored only in this browser. It is not uploaded automatically because an error can contain
                customer data.
              </p>
            </div>
            <div className="inline wrap" style={{ gap: 8 }}>
              <Badge tone={errors.length ? "warning" : "neutral"}>
                {errors.length} {errors.length === 1 ? "report" : "reports"}
              </Badge>
              <Button variant="ghost" size="sm" onClick={clear} disabled={!errors.length}>
                <Trash2 size={14} /> Clear
              </Button>
            </div>
          </div>
          {errors.length ? (
            <div className="stack gap-8" style={{ marginTop: 14 }}>
              {errors.map((entry) => (
                <div className="troubleshooting-error" key={entry.reference}>
                  <div style={{ minWidth: 0 }}>
                    <div className="inline wrap" style={{ gap: 8 }}>
                      <code>{entry.reference}</code>
                      <Badge tone="outline">{entry.code}</Badge>
                    </div>
                    <div className="small" style={{ marginTop: 4 }}>
                      {entry.message}
                    </div>
                    <div className="tiny muted">
                      {timeLabel(entry.timestamp)} · {entry.route}
                    </div>
                  </div>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => void copy(entry.reference, formatClientErrorContext(entry))}
                  >
                    {copied === entry.reference ? <ClipboardCheck size={14} /> : <Copy size={14} />}
                    {copied === entry.reference ? "Copied" : "Copy"}
                  </Button>
                </div>
              ))}
            </div>
          ) : (
            <div className="info-box" style={{ marginTop: 14 }}>
              No browser errors recorded on this device. If an error is happening on another browser, ask that
              person to copy the reference shown there.
            </div>
          )}
        </section>

        <section className="settings-card" style={{ marginTop: 18 }}>
          <div className="row-between" style={{ gap: 12, flexWrap: "wrap" }}>
            <div>
              <h2 className="section-title">4. AI Copilot provider and key</h2>
              <p className="small muted">
                The AI Copilot page shows the resolved model, endpoint host and key source, so a wrong provider
                is visible without server access.
              </p>
            </div>
            <Badge tone="info">AI Copilot</Badge>
          </div>
          <ul className="troubleshooting-list">
            <li>
              <strong>Key precedence.</strong> The workspace secret <code>AI_API_KEY</code> wins, then the
              workspace secret <code>OPENAI_API_KEY</code>, then the server's <code>OPENAI_API_KEY</code>. A
              stored workspace key shadows the server key until it is removed.
            </li>
            <li>
              <strong>Provider connected</strong> means a key resolved and calls use the monthly token budget;{" "}
              <strong>Provider not connected</strong> means no key anywhere, so AI requests return <code>409</code>{" "}
              until a Super Admin stores one.
            </li>
            <li>
              <strong>Workspace key</strong> means the request uses the workspace secret; <strong>Server key</strong>{" "}
              means it fell back to <code>OPENAI_API_KEY</code> on the API server.
            </li>
            <li>
              <strong>Model and host</strong> are the resolved <code>AI_MODEL</code> and the host part of{" "}
              <code>AI_BASE_URL</code>. A host that is not your provider means the variable is wrong, and a{" "}
              <code>502</code> that says the provider rejected the API key means the key does not belong to that
              host.
            </li>
            <li>
              A rejected call is logged as <code>ai.provider_failed</code> with the workspace, HTTP status, model
              and host. Search the JSON logs for it; the key and the provider's response body are never logged.
            </li>
          </ul>
          <div className="row-between" style={{ gap: 12, flexWrap: "wrap", marginTop: 14 }}>
            <p className="small muted" style={{ margin: 0 }}>
              Run this on the API server to check its endpoint and server key together:
            </p>
            <Button variant="outline" size="sm" onClick={() => void copy("ai-curl", AI_CURL)}>
              {copied === "ai-curl" ? <ClipboardCheck size={14} /> : <Copy size={14} />}
              {copied === "ai-curl" ? "Copied" : "Copy command"}
            </Button>
          </div>
          <pre
            className="info-box mono"
            style={{ margin: "10px 0 0", whiteSpace: "pre-wrap", overflowX: "auto" }}
          >
            {AI_CURL}
          </pre>
        </section>

        <div className="troubleshooting-grid" style={{ marginTop: 18 }}>
          <section className="settings-card">
            <h2 className="section-title">
              <Database size={18} style={{ verticalAlign: "-3px", marginRight: 6 }} />
              Administrator recovery path
            </h2>
            <p className="small muted">
              The repository runbook is <code>docs/MOONLIGHT_DISASTER_RECOVERY.md</code>. It covers request-ID
              lookup, safe restart, migration failures, database restore, bad deploys, auth lockout, billing
              webhooks and post-incident handover.
            </p>
            <ul className="troubleshooting-list">
              <li>
                <code>bun run bootstrap:status</code> — inspect first-owner claim state.
              </li>
              <li>
                <code>bun run bootstrap:recover --email &lt;owner&gt;</code> — recover a locked-out first admin.
              </li>
              <li>
                <code>bun run db:restore &lt;backup&gt; --force</code> — restore only after stopping the API and
                taking a safety copy.
              </li>
              <li>
                <code>bun run audit:verify-anchors -- --json</code> — verify the audit chain after a restore.
              </li>
            </ul>
          </section>

          <section className="settings-card">
            <h2 className="section-title">
              <ShieldCheck size={18} style={{ verticalAlign: "-3px", marginRight: 6 }} />
              What to send in a handover
            </h2>
            <p className="small muted">A useful incident report contains:</p>
            <ul className="troubleshooting-list">
              <li>Error reference and request ID, plus UTC time.</li>
              <li>The page and the action that triggered it.</li>
              <li>Whether the action was a read or a write, and whether it succeeded.</li>
              <li>Deployment version, recent change or migration, and whether it affects one user or everyone.</li>
              <li>API health, relevant metrics and whether a backup exists.</li>
              <li>What you already tried, including restarts or retries.</li>
            </ul>
            <p className="tiny muted" style={{ marginTop: 10 }}>
              Never paste passwords, API keys, session cookies or full customer records into an incident ticket.
            </p>
          </section>
        </div>
      </main>
    </div>
  );
}
