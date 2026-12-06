import { Component, type ErrorInfo, type ReactNode } from "react";
import { AlertTriangle, ClipboardCheck, Copy, RefreshCw } from "lucide-react";
import {
  formatClientErrorContext,
  recordClientError,
  type ClientErrorContext,
} from "../lib/errorContext";

type Props = { children: ReactNode };
type State = { hasError: boolean; context: ClientErrorContext | null; copied: boolean };

export class RouteErrorBoundary extends Component<Props, State> {
  state: State = { hasError: false, context: null, copied: false };

  static getDerivedStateFromError(): Pick<State, "hasError"> {
    return { hasError: true };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    const context = recordClientError({
      code: "CLIENT_RENDER_ERROR",
      error,
      componentStack: info.componentStack ?? undefined,
    });
    this.setState({ context });
    console.error("[moonlight] route error", context.reference, error, info.componentStack);
  }

  private copy = async () => {
    const context = this.state.context;
    if (!context) return;
    try {
      await navigator.clipboard.writeText(formatClientErrorContext(context));
      this.setState({ copied: true });
    } catch {
      this.setState({ copied: false });
    }
  };

  render() {
    if (this.state.hasError) {
      const context = this.state.context;
      return (
        <div className="page">
          <div className="card error-boundary-card" role="alert">
            <div className="error-state">
              <div className="error-boundary-icon">
                <AlertTriangle size={26} strokeWidth={1.75} />
              </div>
              <h3>This page didn&apos;t load.</h3>
              <p>Something unexpected happened while rendering this page. Your data has not been changed.</p>
              {context ? (
                <>
                  <div className="error-reference">
                    <span>Error reference</span>
                    <code>{context.reference}</code>
                  </div>
                  <p className="tiny muted">
                    Copy this report if you need to contact an administrator. It includes the page, browser and
                    technical stack, but not your records.
                  </p>
                  <div className="inline wrap" style={{ gap: 8, justifyContent: "center", marginTop: 14 }}>
                    <button type="button" className="btn btn-primary" onClick={() => window.location.reload()}>
                      <RefreshCw size={15} /> Reload page
                    </button>
                    <button type="button" className="btn btn-outline" onClick={() => void this.copy()}>
                      {this.state.copied ? <ClipboardCheck size={15} /> : <Copy size={15} />}
                      {this.state.copied ? "Report copied" : "Copy diagnostic report"}
                    </button>
                    <a href="/help/troubleshooting" className="btn btn-outline">
                      Open recovery guide
                    </a>
                  </div>
                  <details className="error-diagnostic-details">
                    <summary>Technical details for a developer or administrator</summary>
                    <pre>{formatClientErrorContext(context)}</pre>
                  </details>
                </>
              ) : (
                <div className="inline wrap" style={{ gap: 8, justifyContent: "center" }}>
                  <button type="button" className="btn btn-outline" onClick={() => window.location.reload()}>
                    Reload page
                  </button>
                  <a href="/help/troubleshooting" className="btn btn-outline">
                    Open recovery guide
                  </a>
                </div>
              )}
            </div>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}
