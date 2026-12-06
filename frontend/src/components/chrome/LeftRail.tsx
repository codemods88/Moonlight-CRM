import { useEffect, useRef, useState } from "react";
import { NavLink, useLocation } from "react-router-dom";
import {
  Bookmark,
  Building2,
  ChevronRight,
  Contact,
  FileUp,
  Handshake,
  Inbox,
  KanbanSquare,
  LayoutDashboard,
  ListChecks,
  Mail,
  PanelLeftClose,
  PanelLeftOpen,
  ReceiptText,
  Send,
  Settings,
  Sparkles,
  Tags,
  Users,
} from "lucide-react";
import { useLocalStorage } from "../../lib/hooks";
import { useAuth } from "../../lib/auth";

type RailItem = {
  label: string;
  to: string;
  icon: React.ReactNode;
  match?: (pathname: string, search: string) => boolean;
  requires?: string;
};

type RailSection = { label: string; icon: React.ReactNode; items: RailItem[] };

function pathIs(target: string) {
  return (pathname: string) => pathname === target || pathname.startsWith(`${target}/`);
}

const SECTIONS: RailSection[] = [
  {
    label: "Bookmarks",
    icon: <Bookmark size={17} strokeWidth={1.75} />,
    items: [
      { label: "Deals board", to: "/deals", icon: <KanbanSquare size={17} strokeWidth={1.75} />, match: pathIs("/deals") },
      { label: "My open tasks", to: "/tasks?mine=1", icon: <ListChecks size={17} strokeWidth={1.75} />, match: pathIs("/tasks") },
      { label: "Sales dashboard", to: "/reports", icon: <LayoutDashboard size={17} strokeWidth={1.75} />, match: pathIs("/reports") },
      {
        label: "Unassigned conversations",
        to: "/inbox?folder=unassigned",
        icon: <Inbox size={17} strokeWidth={1.75} />,
        match: pathIs("/inbox"),
      },
    ],
  },
  {
    label: "AI",
    icon: <Sparkles size={17} strokeWidth={1.75} />,
    items: [
      {
        label: "Copilot",
        to: "/copilot",
        icon: <Sparkles size={17} strokeWidth={1.75} />,
        match: pathIs("/copilot"),
      },
    ],
  },
  {
    label: "CRM",
    icon: <Contact size={17} strokeWidth={1.75} />,
    items: [
      { label: "Contacts", to: "/contacts", icon: <Users size={17} strokeWidth={1.75} />, match: pathIs("/contacts") },
      { label: "Companies", to: "/companies", icon: <Building2 size={17} strokeWidth={1.75} />, match: pathIs("/companies") },
      { label: "Deals", to: "/deals", icon: <Handshake size={17} strokeWidth={1.75} />, match: pathIs("/deals") },
      { label: "Tickets", to: "/tickets", icon: <Tags size={17} strokeWidth={1.75} />, match: pathIs("/tickets") },
      { label: "Inbox", to: "/inbox", icon: <Inbox size={17} strokeWidth={1.75} />, match: pathIs("/inbox") },
      { label: "Tasks", to: "/tasks", icon: <ListChecks size={17} strokeWidth={1.75} />, match: pathIs("/tasks") },
      { label: "Import", to: "/import", icon: <FileUp size={17} strokeWidth={1.75} />, match: pathIs("/import") },
    ],
  },
  {
    label: "Revenue",
    icon: <ReceiptText size={17} strokeWidth={1.75} />,
    items: [
      {
        label: "Quotes & invoices",
        to: "/revenue",
        icon: <ReceiptText size={17} strokeWidth={1.75} />,
        match: pathIs("/revenue"),
        requires: "revenue",
      },
    ],
  },
  {
    label: "Sales",
    icon: <Send size={17} strokeWidth={1.75} />,
    items: [
      {
        label: "Sequences",
        to: "/sequences",
        icon: <Send size={17} strokeWidth={1.75} />,
        match: pathIs("/sequences"),
        requires: "mail.operations",
      },
      { label: "Templates", to: "/templates", icon: <Mail size={17} strokeWidth={1.75} />, match: pathIs("/templates") },
    ],
  },
  {
    label: "Service",
    icon: <Inbox size={17} strokeWidth={1.75} />,
    items: [
      { label: "Help Desk", to: "/help-desk", icon: <Tags size={17} strokeWidth={1.75} />, match: pathIs("/help-desk") },
      { label: "Inbox", to: "/inbox", icon: <Inbox size={17} strokeWidth={1.75} />, match: pathIs("/inbox") },
    ],
  },
  {
    label: "Reporting",
    icon: <LayoutDashboard size={17} strokeWidth={1.75} />,
    items: [
      {
        label: "Dashboards",
        to: "/reports",
        icon: <LayoutDashboard size={17} strokeWidth={1.75} />,
        match: pathIs("/reports"),
      },
    ],
  },
  {
    label: "Data Management",
    icon: <Settings size={17} strokeWidth={1.75} />,
    items: [
      { label: "Imports", to: "/import", icon: <FileUp size={17} strokeWidth={1.75} />, match: pathIs("/import") },
      {
        label: "Users & Teams",
        to: "/settings",
        icon: <Users size={17} strokeWidth={1.75} />,
        match: pathIs("/settings"),
      },
    ],
  },
];

export function LeftRail() {
  const [collapsed, setCollapsed] = useLocalStorage("moonlight.rail.collapsed", false);
  const { entitlements } = useAuth();
  const sections = SECTIONS.map((section) => ({
    ...section,
    items: section.items.filter((item) => !item.requires || entitlements.includes(item.requires)),
  })).filter((section) => section.items.length > 0);
  const location = useLocation();
  const [flyout, setFlyout] = useState<{ section: RailSection; top: number } | null>(null);
  const hideTimer = useRef<number | null>(null);

  useEffect(() => {
    setFlyout(null);
  }, [location.pathname, location.search]);

  const showFlyout = (section: RailSection, element: HTMLElement) => {
    if (!collapsed) return;
    if (hideTimer.current) window.clearTimeout(hideTimer.current);
    const rect = element.getBoundingClientRect();
    setFlyout({ section, top: Math.min(rect.top, window.innerHeight - 340) });
  };

  const scheduleHide = () => {
    if (hideTimer.current) window.clearTimeout(hideTimer.current);
    hideTimer.current = window.setTimeout(() => setFlyout(null), 160);
  };

  const isActive = (item: RailItem) => {
    if (item.match) return item.match(location.pathname, location.search);
    return location.pathname === item.to;
  };

  return (
    <>
      <nav className={`rail ${collapsed ? "collapsed" : ""}`} aria-label="Main navigation" onMouseLeave={scheduleHide}>
        {sections.map((section) => (
          <div className="rail-section" key={section.label}>
            <div className="rail-section-label">{section.label}</div>
            {section.items.map((item, index) => {
              const duplicate = section.items.findIndex((other) => other.to === item.to) !== index;
              if (duplicate) return null;
              const active = isActive(item);
              return (
                <div
                  key={`${section.label}-${item.label}`}
                  onMouseEnter={(event) => showFlyout(section, event.currentTarget)}
                >
                  <NavLink
                    to={item.to}
                    className={`rail-item ${active ? "active" : ""}`}
                    title={collapsed ? item.label : undefined}
                    onClick={(event) => {
                      if (collapsed && flyout?.section.label === section.label) {
                        event.preventDefault();
                        setFlyout(null);
                      }
                    }}
                  >
                    {item.icon}
                    <span className="rail-label">{item.label}</span>
                    {collapsed ? null : <ChevronRight size={13} className="rail-chevron" style={{ opacity: 0 }} />}
                  </NavLink>
                </div>
              );
            })}
          </div>
        ))}
        <div className="rail-bottom">
          <button
            type="button"
            className="rail-item rail-toggle"
            onClick={() => setCollapsed(!collapsed)}
            aria-label={collapsed ? "Expand navigation" : "Collapse navigation"}
          >
            {collapsed ? <PanelLeftOpen size={17} strokeWidth={1.75} /> : <PanelLeftClose size={17} strokeWidth={1.75} />}
            <span className="rail-label">Collapse menu</span>
          </button>
        </div>
      </nav>

      {flyout && collapsed ? (
        <div
          className="flyout"
          style={{ top: flyout.top, left: 64 }}
          onMouseEnter={() => {
            if (hideTimer.current) window.clearTimeout(hideTimer.current);
          }}
          onMouseLeave={scheduleHide}
          role="menu"
        >
          <div className="flyout-heading">{flyout.section.label}</div>
          {flyout.section.items.map((item) => (
            <NavLink
              key={`${item.label}-${item.to}`}
              to={item.to}
              className="flyout-item"
              onClick={() => setFlyout(null)}
              role="menuitem"
            >
              {item.icon}
              <span>{item.label}</span>
            </NavLink>
          ))}
        </div>
      ) : null}
    </>
  );
}
