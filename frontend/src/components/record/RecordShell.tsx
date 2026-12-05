import { useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import {
  ArrowLeft,
  CalendarDays,
  CheckSquare,
  Mail,
  MessageSquarePlus,
  MoreHorizontal,
  Phone,
  Share2,
  StickyNote,
  Users,
} from "lucide-react";
import { Avatar, IconButton, Dropdown } from "../ui";
import { RecordShares, type RecordShareType } from "./RecordShares";

export type ComposerKind = "note" | "email" | "call" | "task" | "meeting";

export function RecordShell({
  backTo,
  backLabel,
  avatarName,
  avatarImage,
  name,
  subtitle,
  email,
  phone,
  badges,
  onCompose,
  moreMenu,
  about,
  middle,
  right,
  headerActions,
  share,
}: {
  backTo: string;
  backLabel: string;
  avatarName: string;
  avatarImage?: string | null;
  name: string;
  subtitle?: ReactNode;
  email?: string | null;
  phone?: string | null;
  badges?: ReactNode;
  onCompose: (kind: ComposerKind) => void;
  moreMenu?: (close: () => void) => ReactNode;
  about: ReactNode;
  middle: ReactNode;
  right: ReactNode;
  headerActions?: ReactNode;
  share?: { type: RecordShareType; id: string; name: string };
}) {
  const [mobileTab, setMobileTab] = useState<"about" | "activities" | "associations">("about");
  const [shareOpen, setShareOpen] = useState(false);
  const digits = (phone ?? "").replace(/[^\d]/g, "");
  const waNumber = digits.length === 10 ? `1${digits}` : digits;

  return (
    <div className={`record-page mtab-${mobileTab}`}>
      <div className="record-mobile-tabs" role="tablist" aria-label="Record sections">
        {(["about", "activities", "associations"] as const).map((tab) => (
          <button
            key={tab}
            type="button"
            role="tab"
            aria-selected={mobileTab === tab}
            className={`tab ${mobileTab === tab ? "active" : ""}`}
            onClick={() => setMobileTab(tab)}
          >
            {tab === "about" ? "About" : tab === "activities" ? "Activities" : "Associations"}
          </button>
        ))}
      </div>
      <aside className="record-col left">
        <Link to={backTo} className="record-back">
          <ArrowLeft size={15} strokeWidth={1.75} /> {backLabel}
        </Link>
        <div className="row-between" style={{ marginBottom: 6 }}>
          <div className="inline" style={{ gap: 4 }}>
            {email ? (
              <a href={`mailto:${email}`} className="icon-btn" aria-label="Email record" title={email}>
                <Mail size={16} strokeWidth={1.75} />
              </a>
            ) : null}
            {phone ? (
              <a href={`tel:${digits}`} className="icon-btn" aria-label="Call record" title={phone}>
                <Phone size={16} strokeWidth={1.75} />
              </a>
            ) : null}
          </div>
          <Dropdown
            width={220}
            trigger={(_open, toggle) => (
              <IconButton label="Record actions" onClick={toggle}>
                <MoreHorizontal size={18} strokeWidth={1.75} />
              </IconButton>
            )}
          >
            {(close) => (
              <>
                {share ? (
                  <button
                    type="button"
                    className="menu-item"
                    onClick={() => {
                      close();
                      setShareOpen(true);
                    }}
                  >
                    <Share2 size={16} strokeWidth={1.75} /> Share record
                  </button>
                ) : null}
                {moreMenu?.(close) ?? (share ? null : <div className="menu-label">No actions available.</div>)}
              </>
            )}
          </Dropdown>
        </div>

        <div className="record-head">
          <Avatar name={avatarName} image={avatarImage} size={52} className="record-avatar" />
          <div style={{ minWidth: 0 }}>
            <h1 className="record-name">{name}</h1>
            {subtitle ? <div className="record-sub">{subtitle}</div> : null}
            {badges ? <div className="inline wrap" style={{ gap: 4, marginTop: 6 }}>{badges}</div> : null}
          </div>
        </div>

        {email || phone ? (
          <div className="record-links">
            {email ? (
              <a href={`mailto:${email}`}>
                <Mail size={14} strokeWidth={1.75} /> {email}
              </a>
            ) : null}
            {phone ? (
              <div className="stack gap-4">
                <a href={`tel:${digits}`}>
                  <Phone size={14} strokeWidth={1.75} /> {phone}
                </a>
                <div className="inline" style={{ gap: 10, paddingLeft: 20 }}>
                  <a href={`tel:${digits}`} className="tiny">
                    Call
                  </a>
                  <a href={`sms:${digits}`} className="tiny">
                    Text
                  </a>
                  <a href={`https://wa.me/${waNumber}`} target="_blank" rel="noreferrer" className="tiny">
                    WhatsApp
                  </a>
                </div>
              </div>
            ) : null}
          </div>
        ) : null}

        <div className="action-row">
          <button type="button" className="action-circle primary" title="Log a note" aria-label="Log a note" onClick={() => onCompose("note")}>
            <StickyNote size={17} strokeWidth={1.75} />
          </button>
          <button type="button" className="action-circle" title="Log an email" aria-label="Log an email" onClick={() => onCompose("email")}>
            <Mail size={17} strokeWidth={1.75} />
          </button>
          <button type="button" className="action-circle" title="Log a call" aria-label="Log a call" onClick={() => onCompose("call")}>
            <Phone size={17} strokeWidth={1.75} />
          </button>
          <button type="button" className="action-circle" title="Create a task" aria-label="Create a task" onClick={() => onCompose("task")}>
            <CheckSquare size={17} strokeWidth={1.75} />
          </button>
          <button type="button" className="action-circle" title="Log a meeting" aria-label="Log a meeting" onClick={() => onCompose("meeting")}>
            <CalendarDays size={17} strokeWidth={1.75} />
          </button>
          <Dropdown
            width={210}
            trigger={(_open, toggle) => (
              <button type="button" className="action-circle" aria-label="More actions" onClick={toggle}>
                <MoreHorizontal size={17} strokeWidth={1.75} />
              </button>
            )}
          >
            {(close) => (
              <>
                <button
                  type="button"
                  className="menu-item"
                  onClick={() => {
                    onCompose("note");
                    close();
                  }}
                >
                  <MessageSquarePlus size={16} strokeWidth={1.75} /> Add a note
                </button>
                <button
                  type="button"
                  className="menu-item"
                  onClick={() => {
                    onCompose("meeting");
                    close();
                  }}
                >
                  <Users size={16} strokeWidth={1.75} /> Log a meeting
                </button>
                {headerActions}
              </>
            )}
          </Dropdown>
        </div>

        {about}
      </aside>

      <section className="record-col middle">{middle}</section>
      <aside className="record-col right">{right}</aside>
      {share ? (
        <RecordShares
          open={shareOpen}
          onClose={() => setShareOpen(false)}
          resourceType={share.type}
          resourceId={share.id}
          resourceName={share.name}
        />
      ) : null}
    </div>
  );
}
