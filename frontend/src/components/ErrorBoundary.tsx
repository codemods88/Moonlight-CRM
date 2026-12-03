import { Component, type ErrorInfo, type ReactNode } from "react";

type Props = { children: ReactNode };
type State = { hasError: boolean };

export class RouteErrorBoundary extends Component<Props, State> {
  state: State = { hasError: false };

  static getDerivedStateFromError(): State {
    return { hasError: true };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error("[moonlight] route error", error, info.componentStack);
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="page">
          <div className="card" style={{ marginTop: 40 }}>
            <div className="error-state">
              <h3>This page didn&apos;t load.</h3>
              <p style={{ marginBottom: 16 }}>Something unexpected happened while rendering this page.</p>
              <button type="button" className="btn btn-outline" onClick={() => window.location.reload()}>
                Reload page
              </button>
            </div>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}
