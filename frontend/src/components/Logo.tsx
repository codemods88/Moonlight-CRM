export function SprocketLogo({ size = 24, className = "" }: { size?: number; className?: string }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 32 32"
      className={className}
      aria-hidden="true"
      role="img"
    >
      <g fill="none" stroke="var(--orange)" strokeWidth="3" strokeLinecap="round">
        <circle cx="16" cy="16" r="5.4" fill="var(--orange)" stroke="none" />
        <path d="M16 2.6v6M16 23.4v6M2.6 16h6M23.4 16h6M6.6 6.6l4.2 4.2M21.2 21.2l4.2 4.2M25.4 6.6l-4.2 4.2M10.8 21.2l-4.2 4.2" />
      </g>
    </svg>
  );
}

export function WorkspaceMark({
  logoDataUrl,
  size = 24,
  className = "",
}: {
  logoDataUrl?: string | null;
  size?: number;
  className?: string;
}) {
  if (logoDataUrl) {
    return (
      <img
        src={logoDataUrl}
        alt=""
        className={className}
        style={{ height: size, width: "auto", maxWidth: Math.max(size * 5, 96), objectFit: "contain" }}
      />
    );
  }
  return <SprocketLogo size={size} className={className} />;
}

export function Wordmark({ className = "", compact = false }: { className?: string; compact?: boolean }) {
  return (
    <span className={className} style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
      <SprocketLogo size={compact ? 22 : 24} />
      {compact ? null : <span>Moonlight CRM</span>}
    </span>
  );
}
