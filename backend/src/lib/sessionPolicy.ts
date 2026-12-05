/**
 * Idle-session policy is read per request so deployments can tune it without a
 * rebuild. The warning must fire before the deadline and inside the same run.
 */
function boundedMinutes(value: string | undefined, fallback: number, min: number, max: number): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, Math.floor(parsed)));
}

export function sessionIdlePolicy(): { idleTimeoutSeconds: number; warningSeconds: number } {
  const idleMinutes = boundedMinutes(process.env.SESSION_IDLE_MINUTES, 30, 5, 24 * 60);
  const warningMinutes = boundedMinutes(
    process.env.SESSION_IDLE_WARNING_MINUTES,
    2,
    1,
    Math.min(60, idleMinutes - 1),
  );
  return { idleTimeoutSeconds: idleMinutes * 60, warningSeconds: warningMinutes * 60 };
}
