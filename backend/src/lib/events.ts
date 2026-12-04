type Subscriber = {
  workspaceId: string;
  send: (event: string, data: unknown) => void;
  close: () => void;
};

const subscribers = new Set<Subscriber>();

export function subscribeWorkspace(
  workspaceId: string,
  send: Subscriber["send"],
  close: Subscriber["close"],
) {
  const subscriber: Subscriber = { workspaceId, send, close };
  subscribers.add(subscriber);
  return () => subscribers.delete(subscriber);
}

/** Publishes an ephemeral event to users connected to the same workspace. */
export function publishWorkspaceEvent(workspaceId: string, event: string, data: unknown = {}) {
  for (const subscriber of subscribers) {
    if (subscriber.workspaceId !== workspaceId) continue;
    try {
      subscriber.send(event, data);
    } catch {
      subscribers.delete(subscriber);
    }
  }
}
