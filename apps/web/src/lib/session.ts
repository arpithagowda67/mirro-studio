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
  replaceToken(token: string): void;
  setUser(user: User): void;
  loadUser(): Promise<void>;
}

const STORAGE_KEY = "mirro.token";

export const useSession = create<SessionState>((set, get) => ({
  token: localStorage.getItem(STORAGE_KEY),
  user: null,
  loadError: null,
  signIn(token, user) {
    localStorage.setItem(STORAGE_KEY, token);
    set({ token, user, loadError: null });
  },
  signOut() {
    localStorage.removeItem(STORAGE_KEY);
    set({ token: null, user: null, loadError: null });
  },
  replaceToken(token) {
    localStorage.setItem(STORAGE_KEY, token);
    set({ token });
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
    if (useSession.getState().token === token) useSession.getState().signOut();
  },
});
