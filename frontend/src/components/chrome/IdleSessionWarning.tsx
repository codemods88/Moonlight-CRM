import { useEffect, useRef, useState } from "react";
import { useAuth } from "../../lib/auth";
import { Button } from "../ui";

/**
 * Shows a warning inside the app shell shortly before the server's idle
 * deadline. Clicking keeps the session alive; doing nothing signs out.
 */
export function IdleSessionWarning() {
  const { user, sessionPolicy, refresh } = useAuth();
  const lastActivity = useRef(Date.now());
  // Start hidden; the effect below sets the real lease once policy is loaded.
  const [remaining, setRemaining] = useState(Number.MAX_SAFE_INTEGER);

  useEffect(() => {
    if (!user || !sessionPolicy) return;
    lastActivity.current = Date.now();
    setRemaining(sessionPolicy.idleTimeoutSeconds);

    const reset = () => {
      lastActivity.current = Date.now();
    };
    for (const event of ["pointerdown", "keydown", "wheel", "touchstart"] as const) {
      window.addEventListener(event, reset, { passive: true });
    }

    const timer = window.setInterval(() => {
      const left = sessionPolicy.idleTimeoutSeconds * 1000 - (Date.now() - lastActivity.current);
      if (left <= 0) {
        window.clearInterval(timer);
        // Ask the server: it revokes a truly idle session, while another tab's
        // activity keeps the shared session alive and resets this timer.
        void refresh();
        return;
      }
      setRemaining(Math.ceil(left / 1000));
    }, 1000);

    return () => {
      window.clearInterval(timer);
      for (const event of ["pointerdown", "keydown", "wheel", "touchstart"] as const) {
        window.removeEventListener(event, reset);
      }
    };
  }, [user, sessionPolicy, refresh]);

  if (!user || !sessionPolicy || remaining > sessionPolicy.warningSeconds) return null;

  const minutes = Math.floor(remaining / 60);
  const seconds = remaining % 60;

  return (
    <div
      role="alert"
      style={{
        position: "fixed",
        right: 16,
        bottom: 16,
        zIndex: 60,
        maxWidth: 320,
        padding: "14px 16px",
        borderRadius: 10,
        border: "1px solid var(--border)",
        background: "var(--surface)",
        boxShadow: "0 12px 30px rgba(0, 0, 0, 0.2)",
      }}
    >
      <div className="strong">Still there?</div>
      <p className="small muted" style={{ margin: "6px 0 10px" }}>
        You will be signed out in {minutes > 0 ? `${minutes}m ${String(seconds).padStart(2, "0")}s` : `${seconds}s`} due
        to inactivity.
      </p>
      <Button
        size="sm"
        onClick={() => {
          lastActivity.current = Date.now();
          setRemaining(sessionPolicy.idleTimeoutSeconds);
          void refresh();
        }}
      >
        Stay signed in
      </Button>
    </div>
  );
}
