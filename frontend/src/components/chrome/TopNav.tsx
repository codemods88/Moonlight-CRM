import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import {
  Bell,
  BookOpen,
  Building2,
  CheckSquare,
  ChevronDown,
  CircleHelp,
  Contact,
  Handshake,
  Inbox,
  LifeBuoy,
  LogOut,
  Mail,
  Phone,
  Plus,
  Search,
  Settings,
  Tags,
  User,
  Users,
} from "lucide-react";
import { Avatar, Badge, Dropdown } from "../ui";
import { WorkspaceMark } from "../Logo";
import { useAuth } from "../../lib/auth";
import { api } from "../../lib/api";
import { useClickOutside, useDebounced } from "../../lib/hooks";
import { formatRelativeActivity } from "../../lib/format";

type SearchResult = {
  id: string;
  title: string;
  subtitle: string;
  href: string;
  meta?: string;
  source?: "message" | "attachment" | "outbox" | "draft";
};
type SearchResponse = {
  contacts: SearchResult[];
  companies: SearchResult[];
  deals: SearchResult[];
  tickets: SearchResult[];
  messages: SearchResult[];
  outbox: SearchResult[];
  total: number;
};

type NotificationResponse = {
  unread: number;
  overdueCount: number;
  overdueTasks: { id: string; title: string; dueDate: string; href: string; contact: string | null }[];
  notifications: { id: string; title: string; body: string | null; link: string | null; read: boolean }[];
};

const EMPTY_RESULTS: SearchResponse = {
  contacts: [],
  companies: [],
  deals: [],
  tickets: [],
  messages: [],
  outbox: [],
  total: 0,
};

const GROUPS: { key: keyof Omit<SearchResponse, "total">; label: string; icon: React.ReactNode }[] = [
  { key: "contacts", label: "Contacts", icon: <Users size={15} strokeWidth={1.75} /> },
  { key: "companies", label: "Companies", icon: <Building2 size={15} strokeWidth={1.75} /> },
  { key: "deals", label: "Deals", icon: <Handshake size={15} strokeWidth={1.75} /> },
  { key: "tickets", label: "Tickets", icon: <Tags size={15} strokeWidth={1.75} /> },
  { key: "messages", label: "Inbox", icon: <Inbox size={15} strokeWidth={1.75} /> },
  { key: "outbox", label: "Outbox", icon: <Mail size={15} strokeWidth={1.75} /> },
];

function roleLabel(role: string) {
  if (role === "super_admin") return "Super Admin";
  if (role === "admin") return "Admin";
  return "Member";
}

export function TopNav() {
  const { user, logout } = useAuth();
  const navigate = useNavigate();
  const [query, setQuery] = useState("");
  const debounced = useDebounced(query, 180);
  const [results, setResults] = useState<SearchResponse>(EMPTY_RESULTS);
  const [searchOpen, setSearchOpen] = useState(false);
  const [selected, setSelected] = useState(0);
  const searchRef = useClickOutside<HTMLDivElement>(() => setSearchOpen(false), searchOpen);
  const inputRef = useRef<HTMLInputElement | null>(null);

  const [calling, setCalling] = useState(false);
  const [recentContacts, setRecentContacts] = useState<{ id: string; firstName: string; lastName: string; phone: string | null; lastActivityAt: string | null }[]>([]);
  const callingRef = useClickOutside<HTMLDivElement>(() => setCalling(false), calling);

  const [helpOpen, setHelpOpen] = useState(false);
  const helpRef = useClickOutside<HTMLDivElement>(() => setHelpOpen(false), helpOpen);

  const [notifOpen, setNotifOpen] = useState(false);
  const [notificationData, setNotificationData] = useState<NotificationResponse | null>(null);
  const notifRef = useClickOutside<HTMLDivElement>(() => setNotifOpen(false), notifOpen);
  const [overdueCount, setOverdueCount] = useState(0);

  const loadNotifications = useCallback(async () => {
    try {
      const data = await api.get<NotificationResponse>("/notifications");
      setNotificationData(data);
      setOverdueCount(data.overdueCount);
    } catch {
      /* keep the last known counts when a poll fails */
    }
  }, []);

  useEffect(() => {
    void loadNotifications();
    const timer = window.setInterval(() => {
      if (!document.hidden) void loadNotifications();
    }, 60_000);
    const refreshWhenVisible = () => {
      if (!document.hidden) void loadNotifications();
    };
    document.addEventListener("visibilitychange", refreshWhenVisible);
    window.addEventListener("focus", refreshWhenVisible);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", refreshWhenVisible);
      window.removeEventListener("focus", refreshWhenVisible);
    };
  }, [loadNotifications]);

  useEffect(() => {
    if (!debounced.trim()) {
      setResults(EMPTY_RESULTS);
      return;
    }
    let active = true;
    api
      .get<SearchResponse>(`/search?q=${encodeURIComponent(debounced.trim())}`)
      .then((data) => active && setResults(data))
      .catch(() => active && setResults(EMPTY_RESULTS));
    return () => {
      active = false;
    };
  }, [debounced]);

  useEffect(() => {
    setSelected(0);
  }, [debounced]);

  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        inputRef.current?.focus();
        setSearchOpen(true);
      }
    };
    document.addEventListener("keydown", handler);
    return () => document.removeEventListener("keydown", handler);
  }, []);

  const flat = useMemo(() => {
    const list: (SearchResult & { group: string })[] = [];
    for (const group of GROUPS) {
      for (const item of results[group.key].slice(0, 5)) {
        list.push({ ...item, group: group.label });
      }
    }
    return list;
  }, [results]);

  const openSearchResult = useCallback(
    (href: string) => {
      setQuery("");
      setSearchOpen(false);
      navigate(href);
    },
    [navigate],
  );

  const openCalling = async (toggle: () => void) => {
    toggle();
    setCalling(true);
    try {
      const data = await api.get<{ rows: typeof recentContacts }>("/contacts?sort=lastActivity&dir=desc&pageSize=5");
      setRecentContacts(data.rows.filter((contact) => Boolean(contact.phone)).slice(0, 5));
    } catch {
      setRecentContacts([]);
    }
  };

  const toggleNotifications = async () => {
    const next = !notifOpen;
    setNotifOpen(next);
    if (next) await loadNotifications();
  };

  if (!user) return null;

  return (
    <header className="topnav">
      <Link
        to="/contacts"
        className="brand"
        aria-label={`${user.workspace?.name ?? "Moonlight CRM"} home`}
      >
        <WorkspaceMark logoDataUrl={user.workspace?.logoDataUrl} size={24} className="brand-mark" />
        <span>{user.workspace?.name ?? "Moonlight CRM"}</span>
      </Link>

      <div className="global-search" ref={searchRef}>
        <input
          ref={inputRef}
          className="global-search-input"
          placeholder="Search Moonlight CRM"
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            setSearchOpen(true);
          }}
          onFocus={() => setSearchOpen(true)}
          onKeyDown={(event) => {
            if (event.key === "ArrowDown") {
              event.preventDefault();
              setSelected((value) => Math.min(flat.length - 1, value + 1));
            } else if (event.key === "ArrowUp") {
              event.preventDefault();
              setSelected((value) => Math.max(0, value - 1));
            } else if (event.key === "Enter") {
              event.preventDefault();
              const item = flat[selected];
              if (item) openSearchResult(item.href);
            } else if (event.key === "Escape") {
              setSearchOpen(false);
              inputRef.current?.blur();
            }
          }}
          aria-label="Search Moonlight CRM"
          role="combobox"
          aria-autocomplete="list"
          aria-controls="global-search-results"
          aria-expanded={searchOpen}
        />
        <Search size={16} strokeWidth={1.75} className="global-search-icon" />
        <span className="global-search-hint">Ctrl K</span>

        {searchOpen && query.trim() ? (
          <div className="search-results" role="listbox" id="global-search-results">
            {flat.length === 0 ? (
              <div className="search-empty">{results.total === 0 ? `No results for “${query.trim()}”` : "Searching…"}</div>
            ) : (
              GROUPS.map((group) => {
                const items = results[group.key].slice(0, 5);
                if (!items.length) return null;
                return (
                  <div key={group.key}>
                    <div className="search-group-label">{group.label}</div>
                    {items.map((item) => {
                      const index = flat.findIndex((candidate) => candidate.href === item.href);
                      return (
                        <button
                          key={item.href}
                          type="button"
                          role="option"
                          aria-selected={index === selected}
                          className={`search-result ${index === selected ? "selected" : ""}`}
                          onMouseEnter={() => setSelected(index)}
                          onClick={() => openSearchResult(item.href)}
                          style={{ width: "100%", border: 0, background: index === selected ? "var(--tertiary)" : "transparent", textAlign: "left" }}
                        >
                          <span className="assoc-icon">{group.icon}</span>
                          <span style={{ minWidth: 0 }}>
                            <span className="search-result-title" style={{ display: "block" }}>
                              {item.title}
                            </span>
                            <span className="search-result-sub">
                              {item.subtitle}
                              {item.meta ? ` · ${item.meta}` : ""}
                            </span>
                          </span>
                        </button>
                      );
                    })}
                  </div>
                );
              })
            )}
            <div className="search-group-label" style={{ borderTop: "1px solid var(--border)", paddingTop: 6 }}>
              ↑ ↓ to navigate · Enter to open · Esc to close
            </div>
          </div>
        ) : null}
      </div>

      <div className="topnav-actions">
        <Dropdown
          width={210}
          trigger={(_open, toggle) => (
            <button type="button" className="icon-btn" aria-label="Quick create" onClick={toggle} title="Quick create">
              <Plus size={19} strokeWidth={2} />
            </button>
          )}
        >
          {(close) => (
            <>
              <div className="menu-label">Create</div>
              {[
                { label: "Contact", to: "/contacts?create=contact", icon: <Contact size={16} strokeWidth={1.75} /> },
                { label: "Company", to: "/companies?create=company", icon: <Building2 size={16} strokeWidth={1.75} /> },
                { label: "Deal", to: "/deals?create=deal", icon: <Handshake size={16} strokeWidth={1.75} /> },
                { label: "Ticket", to: "/tickets?create=ticket", icon: <Tags size={16} strokeWidth={1.75} /> },
                { label: "Task", to: "/tasks?create=task", icon: <CheckSquare size={16} strokeWidth={1.75} /> },
              ].map((item) => (
                <Link key={item.to} to={item.to} className="menu-item" onClick={close}>
                  {item.icon} {item.label}
                </Link>
              ))}
            </>
          )}
        </Dropdown>

        <div style={{ position: "relative" }} ref={callingRef}>
          <Dropdown
            width={300}
            trigger={(_open, toggle) => (
              <button
                type="button"
                className="icon-btn"
                aria-label="Calling"
                title="Calling"
                onClick={() => void openCalling(toggle)}
              >
                <Phone size={17} strokeWidth={1.75} />
              </button>
            )}
          >
            {() => (
              <>
                <div className="popover-header" style={{ borderBottom: 0, padding: "6px 10px" }}>
                  <span>Recently contacted</span>
                  <Phone size={15} strokeWidth={1.75} />
                </div>
                {recentContacts.length === 0 ? (
                  <div className="menu-label">No recent phone numbers.</div>
                ) : (
                  recentContacts.map((contact) => (
                    <a key={contact.id} className="menu-item" href={`tel:${(contact.phone ?? "").replace(/[^\d+]/g, "")}`}>
                      <Avatar name={`${contact.firstName} ${contact.lastName}`} size={26} />
                      <span style={{ minWidth: 0 }}>
                        <span style={{ display: "block", fontWeight: 500 }}>
                          {contact.firstName} {contact.lastName}
                        </span>
                        <span className="tiny muted">{contact.phone ?? "No phone"}</span>
                      </span>
                    </a>
                  ))
                )}
              </>
            )}
          </Dropdown>
        </div>

        <div style={{ position: "relative" }} ref={helpRef}>
          <button
            type="button"
            className="icon-btn"
            aria-label="Help"
            title="Help"
            onClick={() => setHelpOpen((value) => !value)}
          >
            <CircleHelp size={18} strokeWidth={1.75} />
          </button>
          {helpOpen ? (
            <div className="popover popover-wide">
              <div className="popover-header">
                <span>Keyboard shortcuts</span>
                <BookOpen size={15} strokeWidth={1.75} />
              </div>
              <div className="popover-body">
                {[
                  ["Search Moonlight CRM", "Ctrl / ⌘ + K"],
                  ["Close a panel or dialog", "Esc"],
                  ["Move through search results", "↑ / ↓"],
                  ["Open the selected result", "Enter"],
                  ["Create a record", "Quick create +"],
                ].map(([label, keys]) => (
                  <div key={label} className="row-between" style={{ padding: "6px 10px" }}>
                    <span>{label}</span>
                    <span className="badge badge-outline">{keys}</span>
                  </div>
                ))}
              </div>
              <div className="popover-footer">
                <Link
                  to="/help/troubleshooting"
                  className="menu-item"
                  onClick={() => setHelpOpen(false)}
                  style={{ padding: "8px 10px" }}
                >
                  <LifeBuoy size={15} strokeWidth={1.75} /> Troubleshooting &amp; recovery
                </Link>
                <div className="tiny muted" style={{ marginTop: 4 }}>
                  Emails and sequences are recorded in the workspace outbox, never delivered.
                </div>
              </div>
            </div>
          ) : null}
        </div>

        <Link to="/settings" className="icon-btn hide-mobile" aria-label="Settings" title="Settings">
          <Settings size={17} strokeWidth={1.75} />
        </Link>

        <div style={{ position: "relative" }} ref={notifRef}>
          <button
            type="button"
            className="icon-btn"
            aria-label={overdueCount > 0 ? `Notifications, ${overdueCount > 9 ? "9+" : overdueCount} overdue` : "Notifications"}
            title="Notifications"
            onClick={() => void toggleNotifications()}
          >
            <Bell size={17} strokeWidth={1.75} />
            {overdueCount > 0 ? <span className="dot-badge">{overdueCount > 9 ? "9+" : overdueCount}</span> : null}
          </button>
          {notifOpen ? (
            <div className="popover popover-wide">
              <div className="popover-header">
                <span>Notifications</span>
                <Badge tone="danger">{overdueCount} overdue</Badge>
              </div>
              <div className="popover-body">
                {notificationData && notificationData.overdueTasks.length > 0 ? (
                  notificationData.overdueTasks.map((task) => (
                    <Link key={task.id} to="/tasks" className="menu-item" onClick={() => setNotifOpen(false)}>
                      <span className="timeline-dot" style={{ width: 26, height: 26, background: "#fde8e9", color: "var(--danger)" }}>
                        <Bell size={14} />
                      </span>
                      <span>
                        <span style={{ display: "block", fontWeight: 500 }}>{task.title}</span>
                        <span className="tiny muted">
                          {task.contact ? `${task.contact} · ` : ""}
                          {formatRelativeActivity(task.dueDate)}
                        </span>
                      </span>
                    </Link>
                  ))
                ) : (
                  <div className="menu-label">Nothing overdue. You are all caught up.</div>
                )}
                {notificationData?.notifications.length ? (
                  <>
                    <div className="menu-sep" />
                    <div className="menu-label">Recent</div>
                    {notificationData.notifications.slice(0, 4).map((notification) => (
                      <Link
                        key={notification.id}
                        to={notification.link ?? "/tasks"}
                        className="menu-item"
                        onClick={() => setNotifOpen(false)}
                      >
                        <span>
                          <span style={{ display: "block" }}>{notification.title}</span>
                          {notification.body ? <span className="tiny muted">{notification.body}</span> : null}
                        </span>
                      </Link>
                    ))}
                  </>
                ) : null}
              </div>
            </div>
          ) : null}
        </div>

        <Dropdown
          width={280}
          trigger={(open, toggle) => (
            <button
              type="button"
              className="icon-btn"
              aria-label={`Account menu for ${user.name.split(/\s+/).filter(Boolean).slice(0, 2).map((part) => part[0]?.toUpperCase() ?? "").join("")}`}
              onClick={toggle}
              style={{ width: "auto", padding: "0 4px", gap: 4 }}
            >
              <Avatar name={user.name} image={user.image} size={26} />
              <ChevronDown size={13} strokeWidth={2} style={{ opacity: open ? 1 : 0.7 }} />
            </button>
          )}
        >
          {(close) => (
            <>
              <div className="account-header">
                <Avatar name={user.name} image={user.image} size={40} />
                <div style={{ minWidth: 0 }}>
                  <div className="account-name">{user.name}</div>
                  <div className="account-meta">{user.email}</div>
                  <div className="inline" style={{ marginTop: 3, gap: 4, flexWrap: "wrap" }}>
                    <Badge tone="info">{roleLabel(user.role)}</Badge>
                    {user.team ? <Badge tone="outline">{user.team.name}</Badge> : null}
                  </div>
                </div>
              </div>
              <div className="account-demo">
                <div className="strong" style={{ fontSize: 12 }}>
                  {user.workspace?.name ?? "Workspace"}
                </div>
                Your isolated CRM workspace.
              </div>
              <div style={{ padding: 6 }}>
                <Link to="/settings" className="menu-item" onClick={close}>
                  <User size={16} strokeWidth={1.75} /> Settings &amp; Preferences
                </Link>
                <Link to="/profile" className="menu-item" onClick={close}>
                  <Settings size={16} strokeWidth={1.75} /> Profile &amp; security
                </Link>
                <Link to="/inbox" className="menu-item" onClick={close}>
                  <Inbox size={16} strokeWidth={1.75} /> Inbox
                </Link>
                <div className="menu-sep" />
                <button
                  type="button"
                  className="menu-item danger"
                  onClick={async () => {
                    close();
                    await logout();
                    navigate("/login");
                  }}
                >
                  <LogOut size={16} strokeWidth={1.75} /> Sign out
                </button>
              </div>
            </>
          )}
        </Dropdown>
      </div>
    </header>
  );
}
