import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { api } from "./api";
import { clearClientErrors } from "./errorContext";
import { configureWorkspaceFormat } from "./format";
import type { AuthUser } from "../types";

const DEFAULT_BRAND = "#ff7a59";

function mixColor(hex: string, target: number, amount: number): string {
  const value = /^#[0-9a-f]{6}$/i.test(hex) ? hex : DEFAULT_BRAND;
  const channels = [1, 3, 5].map((index) => parseInt(value.slice(index, index + 2), 16));
  return `#${channels
    .map((channel) => Math.round(channel + (target - channel) * amount).toString(16).padStart(2, "0"))
    .join("")}`;
}

function applyBrand(color: string | null | undefined): void {
  const root = document.documentElement;
  const brand = /^#[0-9a-f]{6}$/i.test(color ?? "") ? (color as string) : DEFAULT_BRAND;
  root.style.setProperty("--orange", brand);
  root.style.setProperty("--orange-hover", mixColor(brand, 255, 0.16));
  root.style.setProperty("--orange-press", mixColor(brand, 0, 0.16));
}

function applyWorkspacePreferences(user: AuthUser | null): void {
  configureWorkspaceFormat(user?.workspace ?? null);
  applyBrand(user?.workspace?.brandColor ?? null);
}

function clearOnboardingDrafts(): void {
  try {
    sessionStorage.removeItem("moonlight:onboarding-workspace-name");
    sessionStorage.removeItem("moonlight:onboarding-invite-token");
  } catch {
    /* storage unavailable */
  }
}

type LoginResult = { twoFactorRedirect?: boolean; twoFactorMethods?: string[] };
type SessionPolicy = { idleTimeoutSeconds: number; warningSeconds: number };
type EmailVerificationPolicy = "bootstrap" | "required" | "disabled";
type EmailDeliveryMode = "smtp" | "outbox" | "none";

type MeResponse = {
  user: AuthUser;
  sessionPolicy?: SessionPolicy;
  emailVerificationRequired?: boolean;
  emailVerificationPolicy?: EmailVerificationPolicy;
  setupTokenRequired?: boolean;
  emailDeliveryConfigured?: boolean;
  emailDeliveryMode?: EmailDeliveryMode;
  entitlements?: string[];
  firstWorkspace?: boolean;
  bootstrapInProgress?: boolean;
  bootstrapOwnerRequired?: boolean;
};

type AuthContextValue = {
  user: AuthUser | null;
  sessionPolicy: SessionPolicy | null;
  emailVerificationRequired: boolean;
  emailVerificationPolicy: EmailVerificationPolicy;
  setupTokenRequired: boolean;
  emailDeliveryConfigured: boolean;
  emailDeliveryMode: EmailDeliveryMode;
  entitlements: string[];
  firstWorkspace: boolean;
  bootstrapInProgress: boolean;
  bootstrapOwnerRequired: boolean;
  bootstrapSetupRequired: boolean;
  loading: boolean;
  login: (email: string, password: string, rememberMe: boolean) => Promise<LoginResult>;
  signup: (name: string, email: string, password: string) => Promise<AuthUser | null>;
  logout: () => Promise<void>;
  refresh: () => Promise<void>;
};

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [sessionPolicy, setSessionPolicy] = useState<SessionPolicy | null>(null);
  const [emailVerificationRequired, setEmailVerificationRequired] = useState(true);
  const [emailVerificationPolicy, setEmailVerificationPolicy] =
    useState<EmailVerificationPolicy>("bootstrap");
  const [setupTokenRequired, setSetupTokenRequired] = useState(false);
  const [emailDeliveryConfigured, setEmailDeliveryConfigured] = useState(false);
  const [emailDeliveryMode, setEmailDeliveryMode] = useState<EmailDeliveryMode>("none");
  const [entitlements, setEntitlements] = useState<string[]>([]);
  const [firstWorkspace, setFirstWorkspace] = useState(false);
  const [bootstrapInProgress, setBootstrapInProgress] = useState(false);
  const [bootstrapOwnerRequired, setBootstrapOwnerRequired] = useState(false);
  const [bootstrapSetupRequired, setBootstrapSetupRequired] = useState(false);
  const [loading, setLoading] = useState(true);

  const refresh = useCallback(async () => {
    try {
      const data = await api.get<MeResponse>("/me");
      setUser(data.user);
      setSessionPolicy(data.sessionPolicy ?? null);
      setEmailVerificationRequired(data.emailVerificationRequired ?? true);
      setEmailVerificationPolicy(data.emailVerificationPolicy ?? "bootstrap");
      setSetupTokenRequired(Boolean(data.setupTokenRequired));
      setEmailDeliveryConfigured(Boolean(data.emailDeliveryConfigured));
      setEmailDeliveryMode(data.emailDeliveryMode ?? "none");
      setEntitlements(data.entitlements ?? []);
      setFirstWorkspace(Boolean(data.firstWorkspace));
      setBootstrapInProgress(Boolean(data.bootstrapInProgress));
      setBootstrapOwnerRequired(Boolean(data.bootstrapOwnerRequired));
      setBootstrapSetupRequired(Boolean(data.user.bootstrapSetupRequired));
    } catch {
      setUser(null);
      setSessionPolicy(null);
      setEmailVerificationRequired(true);
      setEmailVerificationPolicy("bootstrap");
      setSetupTokenRequired(false);
      setEmailDeliveryConfigured(false);
      setEmailDeliveryMode("none");
      setEntitlements([]);
      setFirstWorkspace(false);
      setBootstrapInProgress(false);
      setBootstrapOwnerRequired(false);
      setBootstrapSetupRequired(false);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useEffect(() => {
    applyWorkspacePreferences(user);
  }, [user]);

  useEffect(() => {
    const handler = () => {
      clearClientErrors();
      setUser(null);
      setSessionPolicy(null);
      setEntitlements([]);
    };
    window.addEventListener("auth:expired", handler);
    return () => window.removeEventListener("auth:expired", handler);
  }, []);

  const login = useCallback(
    async (email: string, password: string, rememberMe: boolean): Promise<LoginResult> => {
      const result = await api.post<LoginResult>("/auth/sign-in/email", { email, password, rememberMe });
      if (result?.twoFactorRedirect) return result;
      const data = await api.get<MeResponse>("/me");
      setUser(data.user);
      setSessionPolicy(data.sessionPolicy ?? null);
      setEmailVerificationRequired(data.emailVerificationRequired ?? true);
      setEmailVerificationPolicy(data.emailVerificationPolicy ?? "bootstrap");
      setSetupTokenRequired(Boolean(data.setupTokenRequired));
      setEmailDeliveryConfigured(Boolean(data.emailDeliveryConfigured));
      setEmailDeliveryMode(data.emailDeliveryMode ?? "none");
      setEntitlements(data.entitlements ?? []);
      setFirstWorkspace(Boolean(data.firstWorkspace));
      setBootstrapInProgress(Boolean(data.bootstrapInProgress));
      setBootstrapOwnerRequired(Boolean(data.bootstrapOwnerRequired));
      setBootstrapSetupRequired(Boolean(data.user.bootstrapSetupRequired));
      return result ?? {};
    },
    [],
  );

  const signup = useCallback(
    async (name: string, email: string, password: string) => {
      await api.post("/auth/sign-up/email", { name, email, password });
      const data = await api.get<MeResponse>("/me");
      setUser(data.user);
      setSessionPolicy(data.sessionPolicy ?? null);
      setEmailVerificationRequired(data.emailVerificationRequired ?? true);
      setEmailVerificationPolicy(data.emailVerificationPolicy ?? "bootstrap");
      setSetupTokenRequired(Boolean(data.setupTokenRequired));
      setEmailDeliveryConfigured(Boolean(data.emailDeliveryConfigured));
      setEmailDeliveryMode(data.emailDeliveryMode ?? "none");
      setEntitlements(data.entitlements ?? []);
      setFirstWorkspace(Boolean(data.firstWorkspace));
      setBootstrapInProgress(Boolean(data.bootstrapInProgress));
      setBootstrapOwnerRequired(Boolean(data.bootstrapOwnerRequired));
      setBootstrapSetupRequired(Boolean(data.user.bootstrapSetupRequired));
      return data.user;
    },
    [],
  );

  const logout = useCallback(async () => {
    try {
      await api.post("/auth/sign-out", {});
    } finally {
      clearOnboardingDrafts();
      // Browser diagnostics are per-account. Never expose one user's error text
      // (which can contain record data) to the next user of a shared browser.
      clearClientErrors();
      setUser(null);
      setSessionPolicy(null);
      setEntitlements([]);
      setBootstrapOwnerRequired(false);
      setBootstrapSetupRequired(false);
    }
  }, []);

  const value = useMemo(
    () => ({
      user,
      sessionPolicy,
      emailVerificationRequired,
      emailVerificationPolicy,
      setupTokenRequired,
      emailDeliveryConfigured,
      emailDeliveryMode,
      entitlements,
      firstWorkspace,
      bootstrapInProgress,
      bootstrapOwnerRequired,
      bootstrapSetupRequired,
      loading,
      login,
      signup,
      logout,
      refresh,
    }),
    [
      user,
      sessionPolicy,
      emailVerificationRequired,
      emailVerificationPolicy,
      setupTokenRequired,
      emailDeliveryConfigured,
      emailDeliveryMode,
      entitlements,
      firstWorkspace,
      bootstrapInProgress,
      bootstrapOwnerRequired,
      bootstrapSetupRequired,
      loading,
      login,
      signup,
      logout,
      refresh,
    ],
  );
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const context = useContext(AuthContext);
  if (!context) throw new Error("useAuth must be used inside AuthProvider");
  return context;
}
