import { useState, type ReactNode } from "react";
import { NavLink, useLocation, useNavigate } from "react-router-dom";
import {
  Building2,
  FileUp,
  Handshake,
  Inbox,
  LayoutDashboard,
  ListChecks,
  LogOut,
  Mail,
  MoreHorizontal,
  ReceiptText,
  Send,
  Settings,
  Sparkles,
  Tags,
  Users,
  X,
} from "lucide-react";
import { useAuth } from "../../lib/auth";
import { WorkspaceMark } from "../Logo";

const TABS = [
  { to: "/contacts", label: "Contacts", icon: <Users size={20} strokeWidth={1.75} /> },
  { to: "/deals", label: "Deals", icon: <Handshake size={20} strokeWidth={1.75} /> },
  { to: "/tasks", label: "Tasks", icon: <ListChecks size={20} strokeWidth={1.75} /> },
  { to: "/inbox", label: "Inbox", icon: <Inbox size={20} strokeWidth={1.75} /> },
];

type MoreLink = { to: string; label: string; icon: ReactNode; requires?: string };

const MORE_LINKS: MoreLink[] = [
  { to: "/copilot", label: "AI Copilot", icon: <Sparkles size={18} strokeWidth={1.75} /> },
  { to: "/companies", label: "Companies", icon: <Building2 size={18} strokeWidth={1.75} /> },
  { to: "/tickets", label: "Tickets", icon: <Tags size={18} strokeWidth={1.75} /> },
  { to: "/help-desk", label: "Help Desk", icon: <Tags size={18} strokeWidth={1.75} /> },
  {
    to: "/sequences",
    label: "Sequences",
    icon: <Send size={18} strokeWidth={1.75} />,
    requires: "mail.operations",
  },
  { to: "/templates", label: "Templates", icon: <Mail size={18} strokeWidth={1.75} /> },
  { to: "/reports", label: "Dashboards", icon: <LayoutDashboard size={18} strokeWidth={1.75} /> },
  {
    to: "/revenue",
    label: "Revenue",
    icon: <ReceiptText size={18} strokeWidth={1.75} />,
    requires: "revenue",
  },
  { to: "/import", label: "Imports", icon: <FileUp size={18} strokeWidth={1.75} /> },
  { to: "/settings", label: "Settings", icon: <Settings size={18} strokeWidth={1.75} /> },
];

export function MobileNav() {
  const [open, setOpen] = useState(false);
  const location = useLocation();
  const navigate = useNavigate();
  const { user, logout, entitlements } = useAuth();
  const links = MORE_LINKS.filter((link) => !link.requires || entitlements.includes(link.requires));

  return (
    <>
      <nav className="mobile-nav" aria-label="Mobile navigation">
        {TABS.map((tab) => (
          <NavLink
            key={tab.to}
            to={tab.to}
            className={({ isActive }) => `mobile-nav-item ${isActive ? "active" : ""}`}
          >
            {tab.icon}
            <span>{tab.label}</span>
          </NavLink>
        ))}
        <button
          type="button"
          className={`mobile-nav-item ${links.some((link) => location.pathname.startsWith(link.to)) ? "active" : ""}`}
          onClick={() => setOpen(true)}
        >
          <MoreHorizontal size={20} strokeWidth={1.75} />
          <span>More</span>
        </button>
      </nav>

      {open ? (
        <div className="mobile-more" onClick={() => setOpen(false)}>
          <div className="mobile-more-sheet" onClick={(event) => event.stopPropagation()}>
            <div className="row-between" style={{ padding: "4px 8px 10px" }}>
              <span className="inline strong">
                <WorkspaceMark logoDataUrl={user?.workspace?.logoDataUrl} size={20} />
                {user?.workspace?.name ?? "Moonlight CRM"}
              </span>
              <button type="button" className="icon-btn" onClick={() => setOpen(false)} aria-label="Close menu">
                <X size={18} />
              </button>
            </div>
            {links.map((link) => (
              <NavLink key={link.to} to={link.to} className="mobile-more-item" onClick={() => setOpen(false)}>
                {link.icon}
                {link.label}
              </NavLink>
            ))}
            <button
              type="button"
              className="mobile-more-item"
              style={{ width: "100%", border: 0, background: "none", color: "var(--danger)", cursor: "pointer" }}
              onClick={async () => {
                setOpen(false);
                await logout();
                navigate("/login");
              }}
            >
              <LogOut size={18} strokeWidth={1.75} /> Sign out
            </button>
          </div>
        </div>
      ) : null}
    </>
  );
}
