import {
  type ButtonHTMLAttributes,
  type InputHTMLAttributes,
  type ReactElement,
  type ReactNode,
  type SelectHTMLAttributes,
  type TextareaHTMLAttributes,
  cloneElement,
  isValidElement,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { ChevronLeft, ChevronRight, ChevronsLeft, ChevronsRight, Loader2, Search, X } from "lucide-react";
import { initials } from "../lib/format";
import { useClickOutside } from "../lib/hooks";

/* ───────────── Buttons ───────────── */

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: "primary" | "secondary" | "outline" | "ghost" | "danger" | "link";
  size?: "sm" | "md" | "lg";
  icon?: ReactNode;
  loading?: boolean;
};

export function Button({ variant = "secondary", size = "md", icon, loading, children, className = "", ...props }: ButtonProps) {
  const classes = [
    "btn",
    variant === "primary" ? "btn-primary" : "",
    variant === "outline" ? "btn-outline" : "",
    variant === "ghost" ? "btn-ghost" : "",
    variant === "danger" ? "btn-danger" : "",
    variant === "link" ? "btn-link" : "",
    variant === "secondary" ? "" : "",
    size === "sm" ? "btn-sm" : size === "lg" ? "btn-lg" : "",
    className,
  ]
    .filter(Boolean)
    .join(" ");
  return (
    <button type="button" className={classes} {...props} disabled={props.disabled || loading}>
      {loading ? <Loader2 size={15} className="spin-icon" style={{ animation: "spin 0.8s linear infinite" }} /> : icon}
      {children}
    </button>
  );
}

type IconButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  label: string;
  active?: boolean;
  size?: number;
};

export function IconButton({ label, active, size = 17, children, className = "", ...props }: IconButtonProps) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      className={`icon-btn ${active ? "active" : ""} ${className}`}
      {...props}
    >
      {children ?? <span style={{ width: size }} />}
    </button>
  );
}

/* ───────────── Display ───────────── */

export function Avatar({
  name,
  image,
  size = 32,
  className = "",
}: {
  name: string;
  image?: string | null;
  size?: number;
  className?: string;
}) {
  return (
    <span
      className={`avatar ${className}`}
      style={{ width: size, height: size, fontSize: Math.max(12, Math.round(size * 0.36)) }}
      aria-hidden="true"
    >
      {image ? <img src={image} alt="" /> : initials(name)}
    </span>
  );
}

export function Badge({
  children,
  tone = "neutral",
  dot,
  title,
}: {
  children: ReactNode;
  tone?: "neutral" | "success" | "warning" | "danger" | "info" | "purple" | "outline";
  dot?: boolean;
  title?: string;
}) {
  return (
    <span className={`badge badge-${tone}`} title={title}>
      {dot ? <span className="badge-dot" /> : null}
      {children}
    </span>
  );
}

export function statusTone(value: string | null | undefined): "neutral" | "success" | "warning" | "danger" | "info" | "purple" | "outline" {
  switch ((value ?? "").toLowerCase()) {
    case "closed":
    case "closed won":
    case "completed":
    case "customer":
    case "evangelist":
    case "connected":
    case "active":
      return "success";
    case "closed lost":
    case "high":
    case "overdue":
    case "new":
      return "danger";
    case "waiting on us":
    case "waiting on contact":
    case "open deal":
    case "in progress":
    case "medium":
    case "paused":
      return "warning";
    case "opportunity":
    case "sales qualified lead":
    case "contract sent":
    case "decision maker bought-in":
      return "purple";
    case "marketing qualified lead":
    case "presentation scheduled":
    case "qualified to buy":
    case "appointment scheduled":
      return "info";
    case "low":
      return "success";
    default:
      return "neutral";
  }
}

export function priorityTone(value: string): "danger" | "warning" | "success" {
  if (value === "High") return "danger";
  if (value === "Medium") return "warning";
  return "success";
}

/* ───────────── Forms ───────────── */

export function Field({
  label,
  required,
  hint,
  error,
  children,
}: {
  label: string;
  required?: boolean;
  hint?: ReactNode;
  error?: string | null;
  children: ReactNode;
}) {
  return (
    <label className="field">
      <span className="field-label">
        {label}
        {required ? <span className="req">*</span> : null}
      </span>
      {children}
      {error ? <span className="field-error">{error}</span> : hint ? <span className="field-hint">{hint}</span> : null}
    </label>
  );
}

export function TextInput({ className = "", ...props }: InputHTMLAttributes<HTMLInputElement>) {
  return <input className={`input ${className}`} {...props} />;
}

export function Select({ className = "", children, ...props }: SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <select className={`select ${className}`} {...props}>
      {children}
    </select>
  );
}

export function TextArea({ className = "", ...props }: TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return <textarea className={`textarea ${className}`} {...props} />;
}

export function SearchInput({
  value,
  onChange,
  placeholder = "Search",
}: {
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
}) {
  return (
    <div className="search-strip">
      <Search size={16} className="search-strip-icon" strokeWidth={1.75} />
      <input
        className="input"
        value={value}
        placeholder={placeholder}
        onChange={(event) => onChange(event.target.value)}
        aria-label={placeholder}
      />
      {value ? (
        <button
          type="button"
          aria-label="Clear search"
          onClick={() => onChange("")}
          style={{ position: "absolute", right: 8, top: 9, border: 0, background: "none", cursor: "pointer", color: "var(--muted)" }}
        >
          <X size={14} />
        </button>
      ) : null}
    </div>
  );
}

/* ───────────── Overlays ───────────── */

const FOCUSABLE_SELECTOR =
  'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';

function focusableItems(container: HTMLElement | null): HTMLElement[] {
  if (!container) return [];
  return Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
    (item) => item.getAttribute("aria-hidden") !== "true" && item.offsetParent !== null,
  );
}

function useDialogFocus(open: boolean, onClose: () => void, returnFocus?: HTMLElement | null) {
  const containerRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  useEffect(() => {
    if (!open) return;
    const opener =
      returnFocus ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null);
    const container = containerRef.current;
    const focusTimer = window.requestAnimationFrame(() => {
      const preferred =
        container?.querySelector<HTMLElement>("[data-autofocus]") ?? focusableItems(container)[0] ?? container;
      preferred?.focus();
    });

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        closeRef.current();
        return;
      }
      if (event.key !== "Tab") return;
      const items = focusableItems(container);
      if (items.length === 0) {
        event.preventDefault();
        container?.focus();
        return;
      }
      const first = items[0];
      const last = items[items.length - 1];
      const active = document.activeElement;
      const inside = container?.contains(active as Node);
      if (event.shiftKey && (active === first || !inside)) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && (active === last || !inside)) {
        event.preventDefault();
        first.focus();
      }
    };

    document.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.cancelAnimationFrame(focusTimer);
      document.removeEventListener("keydown", onKeyDown, true);
      // Restore after React removes the dialog; focusing the opener while the
      // dialog is still mounted can be undone by the browser's focus cleanup.
      window.requestAnimationFrame(() => {
        if (opener?.isConnected) opener.focus({ preventScroll: true });
      });
    };
  }, [open, returnFocus]);

  return containerRef;
}

export function Modal({
  open,
  title,
  subtitle,
  onClose,
  children,
  footer,
  size = "md",
  returnFocus,
}: {
  open: boolean;
  title: ReactNode;
  subtitle?: ReactNode;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
  size?: "sm" | "md" | "lg";
  returnFocus?: HTMLElement | null;
}) {
  const containerRef = useDialogFocus(open, onClose, returnFocus);
  const titleId = useId();
  const subtitleId = useId();

  if (!open) return null;
  return (
    <div
      className="modal-wrap"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        ref={containerRef}
        className={`modal ${size === "lg" ? "wide" : size === "sm" ? "narrow" : ""}`}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={subtitle ? subtitleId : undefined}
        tabIndex={-1}
      >
        <div className="modal-header">
          <div>
            <div className="modal-title" id={titleId}>
              {title}
            </div>
            {subtitle ? (
              <div className="drawer-sub" id={subtitleId}>
                {subtitle}
              </div>
            ) : null}
          </div>
          <IconButton label="Close dialog" onClick={onClose} style={{ color: "#fff" }}>
            <X size={18} strokeWidth={1.75} />
          </IconButton>
        </div>
        <div className="modal-body">{children}</div>
        {footer ? <div className="modal-footer">{footer}</div> : null}
      </div>
    </div>
  );
}

export function Drawer({
  open,
  title,
  subtitle,
  onClose,
  children,
  footer,
  wide,
}: {
  open: boolean;
  title: ReactNode;
  subtitle?: ReactNode;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
  wide?: boolean;
}) {
  const containerRef = useDialogFocus(open, onClose);
  const titleId = useId();
  const subtitleId = useId();

  if (!open) return null;
  return (
    <>
      <div className="overlay" onClick={onClose} aria-hidden="true" style={{ background: "rgba(33,51,67,0.28)" }} />
      <aside
        ref={containerRef}
        className={`drawer ${wide ? "wide" : ""}`}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={subtitle ? subtitleId : undefined}
        tabIndex={-1}
      >
        <div className="drawer-header">
          <div>
            <div className="drawer-title" id={titleId}>
              {title}
            </div>
            {subtitle ? (
              <div className="drawer-sub" id={subtitleId}>
                {subtitle}
              </div>
            ) : null}
          </div>
          <IconButton label="Close panel" onClick={onClose}>
            <X size={18} strokeWidth={1.75} />
          </IconButton>
        </div>
        <div className="drawer-body">{children}</div>
        {footer ? <div className="drawer-footer">{footer}</div> : null}
      </aside>
    </>
  );
}

export function ConfirmDialog({
  open,
  title,
  message,
  confirmLabel = "Delete",
  destructive = true,
  loading,
  onCancel,
  onConfirm,
}: {
  open: boolean;
  title: string;
  message: ReactNode;
  confirmLabel?: string;
  destructive?: boolean;
  loading?: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  return (
    <Modal
      open={open}
      title={title}
      onClose={onCancel}
      size="sm"
      footer={
        <>
          <Button variant="outline" onClick={onCancel}>
            Cancel
          </Button>
          <Button variant={destructive ? "danger" : "primary"} onClick={onConfirm} loading={loading}>
            {confirmLabel}
          </Button>
        </>
      }
    >
      <div>{message}</div>
    </Modal>
  );
}

export function Dropdown({
  trigger,
  children,
  width = 220,
  align = "right",
}: {
  trigger: (open: boolean, toggle: () => void) => ReactNode;
  children: (close: () => void) => ReactNode;
  width?: number;
  align?: "left" | "right";
}) {
  const [open, setOpen] = useState(false);
  const ref = useClickOutside<HTMLDivElement>(() => close(), open);
  const menuRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLElement | null>(null);

  const returnFocus = useCallback(() => {
    triggerRef.current?.focus();
  }, []);

  const close = useCallback(
    (restoreFocus = false) => {
      setOpen(false);
      if (restoreFocus) window.requestAnimationFrame(returnFocus);
    },
    [returnFocus],
  );

  useEffect(() => {
    if (!open) return;
    const menu = menuRef.current;
    const onKeyDown = (event: KeyboardEvent) => {
      const items = focusableItems(menu);
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        close(true);
        return;
      }
      if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key) || items.length === 0) return;
      event.preventDefault();
      const current = items.indexOf(document.activeElement as HTMLElement);
      let next = 0;
      if (event.key === "End") next = items.length - 1;
      else if (event.key === "ArrowDown") next = current < 0 ? 0 : (current + 1) % items.length;
      else if (event.key === "ArrowUp") next = current < 0 ? items.length - 1 : (current - 1 + items.length) % items.length;
      items[next]?.focus();
    };
    menu?.addEventListener("keydown", onKeyDown);
    return () => menu?.removeEventListener("keydown", onKeyDown);
  }, [open, close]);

  const toggle = () => setOpen((value) => !value);
  const triggerNode = trigger(open, toggle);
  const enhancedTrigger =
    isValidElement(triggerNode) && triggerNode.type !== undefined
      ? cloneElement(triggerNode as ReactElement<Record<string, unknown>>, {
          "aria-haspopup": "menu",
          "aria-expanded": open,
          onKeyDown: (event: React.KeyboardEvent) => {
            (triggerNode.props as { onKeyDown?: (event: React.KeyboardEvent) => void }).onKeyDown?.(event);
            if (event.defaultPrevented) return;
            if (event.key === "ArrowDown" || event.key === "ArrowUp") {
              event.preventDefault();
              if (!open) setOpen(true);
              window.requestAnimationFrame(() => {
                const items = focusableItems(menuRef.current);
                const target = event.key === "ArrowUp" ? items[items.length - 1] : items[0];
                target?.focus();
              });
            }
          },
        })
      : triggerNode;

  return (
    <div
      style={{ position: "relative" }}
      ref={(node) => {
        ref.current = node;
      }}
      onFocusCapture={(event) => {
        if (event.target instanceof HTMLElement && !menuRef.current?.contains(event.target)) {
          triggerRef.current = event.target;
        }
      }}
      onKeyDown={(event) => {
        if (event.key === "Escape" && open) {
          event.preventDefault();
          close(true);
        }
      }}
    >
      {enhancedTrigger}
      {open ? (
        <div
          ref={menuRef}
          className="popover"
          style={{ top: 38, width, right: align === "right" ? 0 : "auto", left: align === "left" ? 0 : "auto", padding: 6 }}
          role="menu"
        >
          {children(() => close())}
        </div>
      ) : null}
    </div>
  );
}

/* ───────────── States ───────────── */

export function LoadingState({ label = "Loading" }: { label?: string }) {
  return (
    <div className="loading-state">
      <span className="spinner" />
      <span>{label}…</span>
    </div>
  );
}

export function ErrorState({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <div className="error-state">
      <h3>This page didn&apos;t load.</h3>
      <p style={{ marginBottom: 12 }}>{message}</p>
      {onRetry ? (
        <Button variant="outline" onClick={onRetry}>
          Try again
        </Button>
      ) : null}
    </div>
  );
}

export function EmptyState({ title, message, action }: { title: string; message?: ReactNode; action?: ReactNode }) {
  return (
    <div className="empty-state">
      <h3>{title}</h3>
      {message ? <p>{message}</p> : null}
      {action ? <div style={{ marginTop: 14 }}>{action}</div> : null}
    </div>
  );
}

export function SkeletonRows({ rows = 6 }: { rows?: number }) {
  return (
    <div style={{ padding: 16, display: "flex", flexDirection: "column", gap: 12 }}>
      {Array.from({ length: rows }).map((_, index) => (
        <div key={index} className="skeleton" style={{ width: `${60 + ((index * 13) % 35)}%` }} />
      ))}
    </div>
  );
}

export function Pagination({
  page,
  pageSize,
  total,
  onPage,
  onPageSize,
  showJump = false,
}: {
  page: number;
  pageSize: number;
  total: number;
  onPage: (page: number) => void;
  onPageSize?: (size: number) => void;
  showJump?: boolean;
}) {
  const jumpId = useId();
  const jumpRef = useRef<HTMLInputElement>(null);
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const start = total === 0 ? 0 : (page - 1) * pageSize + 1;
  const end = Math.min(total, page * pageSize);
  const visible: number[] = [];
  for (let index = Math.max(1, page - 2); index <= Math.min(pages, page + 2); index += 1) visible.push(index);

  const jumpToPage = () => {
    const input = jumpRef.current;
    if (!input || input.value.trim() === "") return;
    const value = Math.trunc(Number(input.value));
    if (Number.isFinite(value)) {
      const target = Math.min(pages, Math.max(1, value));
      if (target !== page) onPage(target);
    }
    input.value = "";
  };

  return (
    <div className="table-footer">
      <div className="inline small muted">
        <span>
          {start}–{end} of {total.toLocaleString("en-US")}
        </span>
        {showJump ? <span className="page-position" aria-live="polite">Page {page} of {pages}</span> : null}
        {onPageSize ? (
          <>
            <span style={{ margin: "0 4px" }}>·</span>
            <select
              className="select"
              style={{ width: 82, height: 30, fontSize: 12 }}
              value={pageSize}
              onChange={(event) => onPageSize(Number(event.target.value))}
              aria-label="Records per page"
            >
              <option value={25}>25 / page</option>
              <option value={50}>50 / page</option>
              <option value={100}>100 / page</option>
            </select>
          </>
        ) : null}
      </div>
      <nav className="pager" aria-label="Pagination">
        {showJump ? (
          <button type="button" onClick={() => onPage(1)} disabled={page <= 1} aria-label="First page" title="First page">
            <ChevronsLeft size={15} />
          </button>
        ) : null}
        <button type="button" onClick={() => onPage(page - 1)} disabled={page <= 1} aria-label="Previous page" title="Previous page">
          <ChevronLeft size={15} />
        </button>
        {visible.map((item) => (
          <button
            key={item}
            type="button"
            className={item === page ? "active" : ""}
            onClick={() => onPage(item)}
            aria-label={`Page ${item}`}
            aria-current={item === page ? "page" : undefined}
          >
            {item}
          </button>
        ))}
        <button type="button" onClick={() => onPage(page + 1)} disabled={page >= pages} aria-label="Next page" title="Next page">
          <ChevronRight size={15} />
        </button>
        {showJump ? (
          <>
            <button type="button" onClick={() => onPage(pages)} disabled={page >= pages} aria-label="Last page" title="Last page">
              <ChevronsRight size={15} />
            </button>
            <form
              className="page-jump"
              onSubmit={(event) => {
                event.preventDefault();
                jumpToPage();
              }}
            >
              <label className="tiny muted" htmlFor={jumpId}>
                Go to
              </label>
              <input
                ref={jumpRef}
                id={jumpId}
                className="input"
                type="number"
                min={1}
                max={pages}
                step={1}
                inputMode="numeric"
                placeholder={String(page)}
                aria-label="Jump to page"
              />
              <button type="submit">Go</button>
            </form>
          </>
        ) : null}
      </nav>
    </div>
  );
}
