import { useState, useEffect, useCallback, useReducer, useRef } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { isAxiosError } from "axios";
import api, { apiLogin, apiLogout, apiMe } from "@/lib/api";
import { clearDiag, clearToken, expireSession, getToken, onSessionExpired, saveDiag, setToken } from "@/lib/session";
import { writeActivityLogSafe } from "@/lib/activityLogs";
import type { User } from "@/types";

// Nouvelles tentatives de /auth/me en cas de panne réseau ou serveur.
const RETRY_DELAYS_MS = [1000, 3000];

interface UseAuthReturn {
  user: User | null;
  loading: boolean;
  login: (email: string, password: string) => Promise<void>;
  logout: () => Promise<void>;
  refreshUser: () => Promise<void>;
  updatePassword: (newPassword: string) => Promise<boolean>;
  reauthenticateAndUpdatePassword: (currentPassword: string, newPassword: string) => Promise<void>;
}

/**
 * État de session. À n'appeler QUE dans AuthProvider : ailleurs, utiliser
 * useAuthContext(), sinon deux états de connexion indépendants coexistent.
 */
export default function useAuth(): UseAuthReturn {
  const [user, setUser] = useState<User | null>(null);
  // Jeton dont la vérification est terminée (réussie ou non).
  const [checkedToken, setCheckedToken] = useState<string | null>(null);
  // Le jeton vit hors de React : force un nouveau rendu quand il disparaît.
  const [, rerender] = useReducer((n: number) => n + 1, 0);
  const navigate = useNavigate();
  const onLoginPage = useLocation().pathname === "/login";
  // Seule la dernière vérification lancée a le droit de modifier l'état.
  const checkId = useRef(0);
  const userTokenRef = useRef<string | null>(null);

  const token = getToken();
  const loading = !user && token !== null && checkedToken !== token;

  const dropUser = useCallback(() => {
    checkId.current++;
    userTokenRef.current = null;
    setUser(null);
    setCheckedToken(null);
    rerender();
  }, []);

  const checkSession = useCallback(async () => {
    const id = ++checkId.current;
    const sent = getToken();
    if (!sent) return;
    const obsolete = () => id !== checkId.current || getToken() !== sent;

    for (let attempt = 0; ; attempt++) {
      try {
        const data = await apiMe();
        if (obsolete()) return;
        userTokenRef.current = sent;
        setUser(data);
        setCheckedToken(sent);
        return;
      } catch (err) {
        if (obsolete()) return; // dont 401 : déjà traité par l'intercepteur
        const status = isAxiosError(err) ? err.response?.status : undefined;
        if (status === 403 || status === 404) {
          saveDiag(`GET /auth/me, avec jeton (réponse ${status})`);
          expireSession();
          return;
        }
        // Requête annulée, réseau coupé, serveur en panne : le jeton reste valable.
        if (attempt >= RETRY_DELAYS_MS.length) {
          saveDiag(`GET /auth/me, avec jeton (${status ? `réponse ${status}` : "réseau"}, jeton conservé)`);
          setCheckedToken(sent);
          return;
        }
        await new Promise((r) => setTimeout(r, RETRY_DELAYS_MS[attempt]));
        if (obsolete()) return;
      }
    }
  }, []);

  useEffect(() => onSessionExpired(dropUser), [dropUser]);

  // Vérifie le jeton stocké, sauf sur /login et sauf si l'utilisateur est déjà connu.
  useEffect(() => {
    if (onLoginPage) {
      checkId.current++;
      setCheckedToken(null);
    } else if (!userTokenRef.current) {
      void checkSession();
    }
  }, [onLoginPage, checkSession]);

  // Page restaurée par Safari (bfcache), ou jeton modifié dans un autre onglet.
  useEffect(() => {
    const resync = () => {
      const stored = getToken();
      if (!stored || stored !== userTokenRef.current) dropUser();
      if (stored && window.location.pathname !== "/login") void checkSession();
    };
    const onPageShow = (e: PageTransitionEvent) => { if (e.persisted) resync(); };
    const onStorage = (e: StorageEvent) => {
      if ((e.key === null || e.key === "carbiran_token") && getToken() !== userTokenRef.current) resync();
    };
    window.addEventListener("pageshow", onPageShow);
    window.addEventListener("storage", onStorage);
    return () => {
      window.removeEventListener("pageshow", onPageShow);
      window.removeEventListener("storage", onStorage);
    };
  }, [checkSession, dropUser]);

  // La redirection après connexion est faite par LoginPage, une fois `user` à jour.
  const login = useCallback(async (email: string, password: string) => {
    const result = await apiLogin(email, password);
    if (!result?.token || !result.user) throw new Error("Réponse de connexion invalide.");
    checkId.current++;
    setToken(result.token);
    clearDiag();
    userTokenRef.current = result.token;
    setUser(result.user);
    setCheckedToken(result.token);
  }, []);

  const logout = useCallback(async () => {
    if (user) {
      await writeActivityLogSafe({
        module: "auth",
        action: "LOGOUT",
        targetTable: "profiles",
        targetId: user.id,
        description: `Deconnexion de ${user.email || user.id}.`,
        beforeData: { id: user.id, email: user.email, role: user.role },
      });
    }
    try { await apiLogout(); } catch { /* JWT stateless — on nettoie localement */ }
    clearToken();
    dropUser();
    navigate('/login');
  }, [user, navigate, dropUser]);

  const refreshUser = checkSession;

  const updatePassword = useCallback(async (_newPassword: string): Promise<boolean> => {
    throw new Error("Utilisez reauthenticateAndUpdatePassword pour changer le mot de passe.");
  }, []);

  const reauthenticateAndUpdatePassword = useCallback(
    async (currentPassword: string, newPassword: string) => {
      if (!user?.email) {
        throw new Error("Impossible de récupérer l'email de l'utilisateur courant.");
      }
      await api.patch("/auth/password", { currentPassword, newPassword });
      await writeActivityLogSafe({
        module: "auth",
        action: "UPDATE_PASSWORD",
        targetTable: "profiles",
        targetId: user.id,
        description: `Changement de mot de passe pour ${user.email}.`,
      });
    },
    [user]
  );

  return {
    user,
    loading,
    login,
    logout,
    refreshUser,
    updatePassword,
    reauthenticateAndUpdatePassword,
  };
}
