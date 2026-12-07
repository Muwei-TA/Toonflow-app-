import axios from "axios";
import { computed, ref } from "vue";
import { locale } from "@toonflow/i18n/vue";
import http from "@/lib/http";
import { currentUser, publicWeb } from "@/stores/multiTenant";

export type LocalAuthRole = "admin" | "user";

export type LocalAuthUser = {
  id: string;
  userName: string;
  role: LocalAuthRole;
};

export type LocalManagedUser = LocalAuthUser & {
  disabled: boolean;
  createdAt: number;
  lastLoginAt: number;
};

export type LocalAuthSession = {
  initialized: boolean;
  canSetup?: boolean;
  authenticated: boolean;
  registrationEnabled: boolean;
  user: LocalAuthUser | null;
};

export const localAuthLoaded = ref(false);
export const localAuthInitialized = ref(false);
export const localSetupAllowed = ref(false);
export const localAuthAuthenticated = ref(false);
export const localRegistrationEnabled = ref(false);
export const localUser = ref<LocalAuthUser | null>(null);

export const canAccessAssets = computed(() => (publicWeb.value ? currentUser.value : localUser.value)?.role === "admin");

function applyLocalSession(session: LocalAuthSession) {
  localAuthLoaded.value = true;
  localAuthInitialized.value = session.initialized;
  localSetupAllowed.value = session.canSetup === true;
  localAuthAuthenticated.value = session.authenticated;
  localRegistrationEnabled.value = session.registrationEnabled;
  localUser.value = session.user;
  return session;
}

export async function loadLocalSession() {
  const session = await http<LocalAuthSession>({
    method: "GET",
    url: "/api/auth/session",
    headers: { "Accept-Language": locale.value },
  });
  return applyLocalSession(session);
}

export async function setupLocalAdmin(userName: string, password: string) {
  const session = await http<LocalAuthSession>({
    method: "POST",
    url: "/api/auth/setup",
    data: { userName, password },
    headers: { "Accept-Language": locale.value },
  });
  return applyLocalSession(session);
}

export async function loginLocal(userName: string, password: string) {
  const session = await http<LocalAuthSession>({
    method: "POST",
    url: "/api/auth/login",
    data: { userName, password },
    headers: { "Accept-Language": locale.value },
  });
  return applyLocalSession(session);
}

export async function registerLocal(userName: string, password: string) {
  const session = await http<LocalAuthSession>({
    method: "POST",
    url: "/api/auth/register",
    data: { userName, password },
    headers: { "Accept-Language": locale.value },
  });
  return applyLocalSession(session);
}

export async function logoutLocal() {
  await http<{ authenticated: boolean; user: null }>({
    method: "POST",
    url: "/api/auth/logout",
    headers: { "Accept-Language": locale.value },
  });
  localAuthAuthenticated.value = false;
  localUser.value = null;
}

export async function changeLocalPassword(currentPassword: string, nextPassword: string) {
  return http<{ updated: boolean }>({
    method: "POST",
    url: "/api/auth/changePassword",
    data: { currentPassword, nextPassword },
    headers: { "Accept-Language": locale.value },
  });
}

export function registerLocalAuthInterceptor() {
  let reloading = false;
  const interceptorId = axios.interceptors.response.use(
    response => response,
    error => {
      if (!publicWeb.value && !reloading && axios.isAxiosError(error) && error.response?.status === 401) {
        const rawUrl = typeof error.config?.url === "string" ? error.config.url : "";
        let pathname = rawUrl;
        try {
          pathname = new URL(rawUrl, window.location.origin).pathname;
        } catch {
          pathname = rawUrl;
        }
        const normalized = pathname.toLowerCase();
        // ACT: /api/channel/ 的 401 代表官方插件市场 Token 过期，不应误触发本地会话注销刷新。
        if (normalized.startsWith("/api/") && !normalized.startsWith("/api/auth/") && !normalized.startsWith("/api/multitenant/") && !normalized.startsWith("/api/channel/")) {
          reloading = true;
          localAuthAuthenticated.value = false;
          localUser.value = null;
          window.location.reload();
        }
      }
      return Promise.reject(error);
    },
  );
  return () => {
    axios.interceptors.response.eject(interceptorId);
  };
}
