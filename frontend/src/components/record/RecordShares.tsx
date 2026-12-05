import { useEffect, useState } from "react";
import { Plus, Trash2, UserRound, Users } from "lucide-react";
import { Avatar, Badge, Button, ErrorState, LoadingState, Modal, Select } from "../ui";
import { api } from "../../lib/api";
import { useApi } from "../../lib/hooks";
import { useAuth } from "../../lib/auth";
import { useMeta } from "../../lib/meta";
import { useToast } from "../../lib/toast";

export type RecordShareType = "contact" | "company" | "deal" | "ticket";

type Share = {
  id: string;
  userId: string | null;
  teamId: string | null;
  level: "read" | "write";
  user?: { id: string; name: string; email: string } | null;
  team?: { id: string; name: string } | null;
};

type ShareResponse = {
  shares: Share[];
};

export function RecordShares({
  open,
  onClose,
  resourceType,
  resourceId,
  resourceName,
}: {
  open: boolean;
  onClose: () => void;
  resourceType: RecordShareType;
  resourceId: string;
  resourceName: string;
}) {
  const { user } = useAuth();
  const { meta } = useMeta();
  const toast = useToast();
  const { data, loading, error, reload } = useApi<ShareResponse>(
    open ? `/records/${resourceType}/${resourceId}/shares` : null,
  );
  const [target, setTarget] = useState("");
  const [level, setLevel] = useState<"read" | "write">("read");
  const [busy, setBusy] = useState(false);
  const [revoking, setRevoking] = useState<string | null>(null);
  const canShare = user?.permissions?.includes("records.share") ?? false;
  const shares = data?.shares ?? [];

  useEffect(() => {
    if (!open) {
      setTarget("");
      setLevel("read");
    }
  }, [open]);

  const addShare = async () => {
    const [kind, id] = target.split(":");
    if (!kind || !id) {
      toast.error("Choose a person or team to share with.");
      return;
    }
    setBusy(true);
    try {
      await api.post(`/records/${resourceType}/${resourceId}/shares`, {
        [kind === "team" ? "teamId" : "userId"]: id,
        level,
      });
      toast.success(`Shared ${resourceName}.`);
      setTarget("");
      setLevel("read");
      reload();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not share this record.");
    } finally {
      setBusy(false);
    }
  };

  const revoke = async (share: Share) => {
    setRevoking(share.id);
    try {
      await api.del(`/records/${resourceType}/${resourceId}/shares/${share.id}`);
      toast.success("Share revoked.");
      reload();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not revoke this share.");
    } finally {
      setRevoking(null);
    }
  };

  return (
    <Modal
      open={open}
      title="Share record"
      subtitle={resourceName}
      onClose={onClose}
      footer={
        <Button variant="outline" onClick={onClose}>
          Close
        </Button>
      }
    >
      <div className="stack gap-12">
        <p className="small muted" style={{ margin: 0 }}>
          People with record access can see this record. Share it with a teammate or a whole team; write access lets
          them edit it.
        </p>

        {canShare ? (
          <div className="inline" style={{ gap: 8, flexWrap: "wrap", alignItems: "flex-end" }}>
            <label className="field" style={{ flex: "1 1 220px", minWidth: 180 }}>
              <span className="field-label">Share with</span>
              <Select value={target} onChange={(event) => setTarget(event.target.value)}>
                <option value="">Choose a person or team</option>
                {meta.users.filter((member) => member.id !== user?.id).length ? (
                  <optgroup label="People">
                    {meta.users
                      .filter((member) => member.id !== user?.id)
                      .map((member) => (
                        <option key={member.id} value={`user:${member.id}`}>
                          {member.name} ({member.email})
                        </option>
                      ))}
                  </optgroup>
                ) : null}
                {meta.teams.length ? (
                  <optgroup label="Teams">
                    {meta.teams.map((team) => (
                      <option key={team.id} value={`team:${team.id}`}>
                        {team.name}
                      </option>
                    ))}
                  </optgroup>
                ) : null}
              </Select>
            </label>
            <label className="field" style={{ width: 150 }}>
              <span className="field-label">Access</span>
              <Select value={level} onChange={(event) => setLevel(event.target.value === "write" ? "write" : "read")}>
                <option value="read">Can view</option>
                <option value="write">Can edit</option>
              </Select>
            </label>
            <Button
              variant="primary"
              icon={<Plus size={14} />}
              loading={busy}
              disabled={!target}
              onClick={() => void addShare()}
            >
              Share
            </Button>
          </div>
        ) : (
          <div className="info-box">Your access rules do not allow sharing this record.</div>
        )}

        {error ? <ErrorState message={error} onRetry={reload} /> : null}
        {loading && !data ? <LoadingState label="Loading shares" /> : null}
        {!loading && data && !shares.length ? (
          <div className="empty-state" style={{ padding: "18px 12px" }}>
            <h3>Not shared yet</h3>
            <p>Only you and administrators can see this record.</p>
          </div>
        ) : null}

        {shares.length ? (
          <div className="stack gap-8">
            {shares.map((share) => (
              <div key={share.id} className="recent-activity">
                <span className="assoc-icon">
                  {share.teamId ? <Users size={14} /> : <UserRound size={14} />}
                </span>
                <div style={{ minWidth: 0, flex: 1 }}>
                  {share.user ? (
                    <div className="inline" style={{ gap: 7 }}>
                      <Avatar name={share.user.name} size={24} />
                      <div style={{ minWidth: 0 }}>
                        <div className="strong truncate">{share.user.name}</div>
                        <div className="tiny muted truncate">{share.user.email}</div>
                      </div>
                    </div>
                  ) : (
                    <div className="strong truncate">{share.team?.name ?? "Team"}</div>
                  )}
                </div>
                <Badge tone={share.level === "write" ? "warning" : "neutral"}>
                  {share.level === "write" ? "Can edit" : "Can view"}
                </Badge>
                {canShare ? (
                  <Button
                    size="sm"
                    variant="ghost"
                    icon={<Trash2 size={14} />}
                    loading={revoking === share.id}
                    onClick={() => void revoke(share)}
                  >
                    Revoke
                  </Button>
                ) : null}
              </div>
            ))}
          </div>
        ) : null}
      </div>
    </Modal>
  );
}
