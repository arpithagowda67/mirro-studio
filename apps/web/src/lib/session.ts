import { create } from "zustand";
import { api, ApiError, setTokenSource } from "./api.ts";

export interface User {
  id: string;
  name: string;
  email: string;
  color: string;
}

interface SessionState {
  token: string | null;
  user: User | null;
  /** Set when the saved session could not be checked, for example while offline. */
  loadError: string | null;
  signIn(token: string, user: User): void;
  signOut(): void;
  /** Whether they chose to sign out. Then the next sign-in starts on the dashboard, not where they were. */
  left: boolean;
  leave(): void;
  /** Whether the sign-in ended by itself, which the sign-in page then explains. */
  expired: boolean;
  expire(): void;
  changePassword(currentPassword: string, newPassword: string): Promise<void>;
  setUser(user: User): void;
  loadUser(): Promise<void>;
}

/** When a sign-in ends, in milliseconds since 1970. Only to know when to ask the server, which decides. */
export function expiryOf(token: string): number {
  try {
    const { exp } = JSON.parse(atob(token.split(".")[1]!.replace(/-/g, "+").replace(/_/g, "/"))) as { exp?: number };
    return exp ? exp * 1000 : Infinity;
  } catch {
    return Infinity;
  }
}

const STORAGE_KEY = "mirro.token";
/** While the password changes, the old token is refused before the new one is here. That must not sign anyone out. */
let changingPassword = false;

export const useSession = create<SessionState>((set, get) => ({
  token: localStorage.getItem(STORAGE_KEY),
  user: null,
  loadError: null,
  left: false,
  expired: false,
  signIn(token, user) {
    localStorage.setItem(STORAGE_KEY, token);
    set({ token, user, loadError: null, left: false, expired: false });
  },
  signOut() {
    localStorage.removeItem(STORAGE_KEY);
    set({ token: null, user: null, loadError: null });
  },
  leave() {
    set({ left: true });
    get().signOut();
  },
  expire() {
    set({ expired: true });
    get().signOut();
  },
  async changePassword(currentPassword, newPassword) {
    const old = get().token;
    changingPassword = true;
    try {
      const { token } = await api<{ token: string }>("/me/password", "POST", { currentPassword, newPassword });
      // Unless they signed out meanwhile.
      if (get().token !== old) return;
      localStorage.setItem(STORAGE_KEY, token);
      set({ token });
    } catch (err) {
      if (err instanceof ApiError && err.status === 401 && get().token === old) get().expire();
      throw err;
    } finally {
      changingPassword = false;
    }
  },
  setUser: (user) => set({ user }),
  async loadUser() {
    set({ loadError: null });
    try {
      const { user } = await api<{ user: User }>("/me");
      set({ user });
    } catch (err) {
      // A 401 has already signed the user out; anything else may be temporary.
      if (get().token) set({ loadError: err instanceof ApiError ? err.message : "Something went wrong" });
    }
  },
}));

setTokenSource({
  get: () => useSession.getState().token,
  onRejected: (token) => {
    // Ignore a late reply to a token that has since been replaced.
    if (!changingPassword && useSession.getState().token === token) useSession.getState().expire();
  },
});
