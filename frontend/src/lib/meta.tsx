import { createContext, useContext, type ReactNode } from "react";
import { useApi } from "./hooks";
import type { Meta } from "../types";

const EMPTY_META: Meta = {
  users: [],
  teams: [],
  pipelines: [],
  queues: [],
  companies: [],
  lifecycleStages: [
    "Subscriber",
    "Lead",
    "Marketing qualified lead",
    "Sales qualified lead",
    "Opportunity",
    "Customer",
    "Evangelist",
  ],
  leadStatuses: [
    "New",
    "Open",
    "In progress",
    "Open deal",
    "Attempted to contact",
    "Connected",
    "Bad timing",
    "Unqualified",
  ],
  priorities: ["High", "Medium", "Low"],
  lostReasons: ["Went with a competitor", "Budget", "Timing", "Roof not suitable", "No response"],
};

type MetaContextValue = { meta: Meta; loading: boolean; reload: () => void };

const MetaContext = createContext<MetaContextValue>({ meta: EMPTY_META, loading: true, reload: () => {} });

export function MetaProvider({ children }: { children: ReactNode }) {
  const { data, loading, reload } = useApi<Meta>("/meta");
  return (
    <MetaContext.Provider value={{ meta: data ?? EMPTY_META, loading, reload }}>
      {children}
    </MetaContext.Provider>
  );
}

export function useMeta() {
  return useContext(MetaContext);
}

export function useUsers() {
  return useMeta().meta.users;
}

export function stageForDeal(dealStageId: string | undefined, pipelines: Meta["pipelines"]) {
  for (const pipeline of pipelines) {
    const stage = pipeline.stages.find((item) => item.id === dealStageId);
    if (stage) return stage;
  }
  return undefined;
}
