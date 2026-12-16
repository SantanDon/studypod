import {
  useEffect,
  useState,
  useCallback,
  useRef,
  ReactNode,
} from "react";
import { AuthContext, AuthContextType } from "./AuthContextInstance";
import { LocalUser, LocalSession } from "@/services/localStorageService";
import { localStorageService } from "@/services/localStorageService";
import { useEncryptionStore } from "@/stores/encryptionStore";
import { safeGetItem, safeParseJSON } from "@/lib/utils/contextUtils";
import { ApiService } from "@/services/apiService";
import { clearPersonalProviderConnection } from "@/lib/ai/personalProviderContext";


import { setVerifiedAiSession } from "@/lib/ai/serverAiClient";

function rememberVerifiedUser(session: LocalSession, user: LocalUser) {
  setVerifiedAiSession(true);
  try {
    localStorage.setItem("currentSession", JSON.stringify(session));
    localStorageService.setCurrentUser(user);
  } catch {
    console.warn("Could not persist the verified session marker.");
  }
}

const pendingKey = "studypod.signout.pending";
function hasPendingSignOut() {
  try { if (localStorage.getItem(pendingKey) === "1") return true; }
  catch { /* A full or blocked store can still allow first-party cookies. */ }
  try { return document.cookie.split(";").some(pair => pair.trim() === pendingKey + "=1"); }
  catch { return false; }
}

// Lock-only marker. It carries no identity and can never establish a session.
function markPendingCookie(active: boolean) {
  try {
    const secure = location.protocol === "https:" ? "; Secure" : "";
    document.cookie = pendingKey + "=1; Path=/; SameSite=Strict; Max-Age=" + (active ? 31536000 : 0) + secure;
  } catch { /* The current tab remains locked if both storage methods fail. */ }
}

interface AuthProviderProps {
  children: ReactNode;
}

export const AuthProvider = ({ children }: AuthProviderProps) => {
  const [user, setUser] = useState<LocalUser | null>(null);
  const [session, setSession] = useState<LocalSession | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [mfaRequired, setMfaRequired] = useState(false);
  const [mfaToken, setMfaToken] = useState<string | null>(null);
  const [locked, setLocked] = useState(hasPendingSignOut);
  const [retrying, setRetrying] = useState(false);
  const sessionCancelled = useRef(locked);
  const authUserIdRef = useRef<string | null>(null);

  const updateAuthState = useCallback(
    (newUser: LocalUser | null, newSession: LocalSession | null) => {
      if (authUserIdRef.current && authUserIdRef.current !== (newUser?.id ?? null)) clearPersonalProviderConnection();
      authUserIdRef.current = newUser?.id ?? null;
      console.log(
        "AuthContext: Updating auth state:",
        newUser?.email || newUser?.displayName || "No user",
      );
      setUser(newUser);
      setSession(newSession);
      setError((prev) => (newUser && prev ? null : prev));
    },
    [],
  );

  const clearAuthState = useCallback(() => {
    clearPersonalProviderConnection();
    setVerifiedAiSession(false);
    authUserIdRef.current = null;
    console.log("AuthContext: Clearing auth state");
    setUser(null);
    setSession(null);
    setError(null);
  }, []);

  const signIn = async (credentials: Record<string, unknown>) => {
    console.log("AuthContext: Starting sign in process...");
    setError(null);
    try {
      const data = await ApiService.signin(credentials);
      
      if (data.mfaRequired) {
        setMfaRequired(true);
        setMfaToken(data.mfaToken);
        return false;
      }

      signInWithCloud(data.user);
      return true;
    } catch (err) {
      console.error("AuthContext: Sign in error:", err);
      setError(err instanceof Error ? err.message : "Sign in error");
      throw err;
    }
  };

  const signInWithCloud = (userData: { id: string; email?: string; displayName?: string; account_type?: string; createdAt: string }) => {
    console.log("AuthContext: Cloud sign in successful", userData.displayName);
    const { setUnlockedOnly } = useEncryptionStore.getState();
    
    try {
      const mappedUser: LocalUser = {
        id: userData.id,
        email: userData.email || `${userData.displayName}@agent.local`,
        displayName: userData.displayName,
        account_type: userData.account_type,
        created_at: userData.createdAt
      };

      // In cookie mode, we don't store tokens in LocalSession
      const mappedSession: LocalSession = {
        access_token: "SESSION_MANAGED_BY_COOKIE",
        refresh_token: "SESSION_MANAGED_BY_COOKIE",
        expires_at: Date.now() + 3600000, // Placeholder
        user: mappedUser
      };

      rememberVerifiedUser(mappedSession, mappedUser);
      setUnlockedOnly(userData.id);
      updateAuthState(mappedUser, mappedSession);
      setMfaRequired(false);
      setMfaToken(null);

    } catch (err) {
      console.error("AuthContext: Cloud sign in mapping error:", err);
      setError("Cloud sign in failed");
    }
  };

  const verifyMfa = async (code: string) => {
    if (!mfaToken) {
      setError("MFA session expired. Please sign in again.");
      return;
    }

    setLoading(true);
    setError(null);
    try {
      const data = await ApiService.mfaVerify(mfaToken, code);
      signInWithCloud(data.user);
      return true;
    } catch (err) {
      const msg = err instanceof Error ? err.message : "MFA verification failed";
      setError(msg);
      return false;
    } finally {
      setLoading(false);
    }
  };

  const signOut = useCallback(async () => {
    clearPersonalProviderConnection();
    setLocked(true);
    setRetrying(true);
    setError(null);
    setVerifiedAiSession('signing-out');
    sessionCancelled.current = true;
    try { localStorage.setItem(pendingKey, "1"); } catch { markPendingCookie(true); }
    try {
      await ApiService.signout();
    } catch (err) {
      setError('Unable to sign out. Reconnect and try again.');
      throw err;
    } finally {
      setRetrying(false);
    }
    markPendingCookie(false);
    try { localStorage.removeItem(pendingKey); }
    catch {
      try { localStorage.setItem(pendingKey, "0"); } catch { /* A later retry is safe. */ }
    }
    setLocked(false);
    setLoading(false);
    try { localStorageService.setCurrentUser(null); }
    catch { console.warn("Could not clear the stored user."); }
    try { localStorage.removeItem("currentSession"); }
    catch { console.warn("Could not clear the stored session."); }
    clearAuthState();
  }, [clearAuthState]);

  useEffect(() => {
    let mounted = true;

    const initializeAuth = async () => {
      try {
        if (sessionCancelled.current || hasPendingSignOut()) {
          setVerifiedAiSession("signing-out");
          setLocked(true);
          return;
        }

        // In cookie mode, we verify by calling /api/user/profile
        // This is safer than trusting localStorage
        try {
          const profileData = await ApiService.getUser("COOKIE_SESSION");
          if (mounted && !sessionCancelled.current && profileData.user) {
            console.log("AuthContext: Verified session via cookie for", profileData.user.email);
            
            const mappedUser: LocalUser = {
              id: profileData.user.id,
              email: profileData.user.email,
              displayName: profileData.user.displayName,
              account_type: profileData.user.account_type || 'cloud',
              created_at: profileData.user.createdAt
            };

            const mappedSession: LocalSession = {
              access_token: "SESSION_MANAGED_BY_COOKIE",
              refresh_token: "SESSION_MANAGED_BY_COOKIE",
              expires_at: Date.now() + 3600000,
              user: mappedUser
            };

            rememberVerifiedUser(mappedSession, mappedUser);
            updateAuthState(mappedUser, mappedSession);
            setLoading(false);
            return;
          }
        } catch (authErr) {
          console.warn("AuthContext: No active cookie session or verification failed", authErr);
          // If we had a cloud session stored, but verification failed, clear it!
          const currentUser = localStorageService.getCurrentUser();
          if (currentUser && currentUser.account_type !== 'guest') {
            console.log("AuthContext: Clearing stale cloud session from localStorage");
            localStorageService.setCurrentUser(null);
            localStorage.removeItem("currentSession");
          }
        }

        // Fallback for Guest/Local only if no cookie session
        const currentUser = localStorageService.getCurrentUser();
        const sessionData = safeGetItem("currentSession");

        if (currentUser && sessionData) {
          try {
            const session = safeParseJSON<LocalSession>(sessionData);
            if (mounted) {
              console.log("AuthContext: Found existing local/guest session:", currentUser.email);
              updateAuthState(currentUser, session);
            }
          } catch (parseError) {
            console.error("Error parsing local session data:", parseError);
          }
        }

        if (mounted) {
          setLoading(false);
        }
      } catch (err) {
        console.error("AuthContext: Auth initialization error:", err);
        if (mounted) {
          setError(err instanceof Error ? err.message : "Authentication error");
          setLoading(false);
        }
      }
    };

    // Initialize auth state synchronously
    initializeAuth();

    return () => {
      mounted = false;
      setVerifiedAiSession(null);
    };
  }, [updateAuthState]); // updateAuthState is stable via useCallback

  useEffect(() => {
    function syncLogout(event: StorageEvent) {
      if (event.key !== pendingKey) return;
      sessionCancelled.current = true;
      clearPersonalProviderConnection();
      if (hasPendingSignOut()) {
        setVerifiedAiSession("signing-out");
        setLocked(true);
      } else {
        clearAuthState();
        setLoading(false);
        setLocked(false);
      }
    }
    window.addEventListener("storage", syncLogout);
    return () => window.removeEventListener("storage", syncLogout);
  }, [clearAuthState]);

  // Listen for global unauthorized API responses to force signout
  useEffect(() => {
    const handleUnauthorized = () => {
      console.log("AuthContext: Received auth:unauthorized event, forcing signout...");
      void signOut().catch(() => setError("Could not confirm sign-out. Reconnect and try again."));
    };

    window.addEventListener('auth:unauthorized', handleUnauthorized);
    return () => {
      window.removeEventListener('auth:unauthorized', handleUnauthorized);
    };
  }, [signOut]);

  const value: AuthContextType = {
    user,
    session,
    loading,
    error,
    isAuthenticated: !!user && !!session,
    mfaRequired,
    mfaToken,
    signOut,
    signIn,
    signInWithCloud,
    verifyMfa,
    recoverAccount: async (displayName: string, recoveryKey: string) => {
      setError(null);
      try {
        return await ApiService.recover(displayName, recoveryKey);
      } catch (err) {
        const msg = err instanceof Error ? err.message : "Recovery failed";
        setError(msg);
        throw new Error(msg);
      }
    },
    resetPassphrase: async (resetToken: string, newPassphrase: string) => {
      setError(null);
      try {
        const data = await ApiService.resetPassphrase(resetToken, newPassphrase);
        if (data.user) {
          // Auto-login after reset
          signInWithCloud(data.user);
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : "Reset failed";
        setError(msg);
        throw new Error(msg);
      }
    },
  };

  if (locked) return (
    <main className="grid min-h-screen place-items-center bg-background p-6 text-foreground">
      <section className="max-w-sm space-y-4">
        <h1 className="text-xl font-semibold">Finish signing out</h1>
        <p role="status">{retrying ? "Waiting for sign-out confirmation…" : error || "Your notebooks are hidden until StudyPod confirms sign-out. Check your connection and try again."}</p>
        <button className="rounded-lg bg-primary px-4 py-3 text-primary-foreground" disabled={retrying}
          onClick={() => void signOut().catch(() => {})}>{retrying ? "Signing out…" : "Retry sign-out"}</button>
      </section>
    </main>
  );
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
};
