import { create } from "zustand";
import { api, errorMessage } from "./api.ts";
import type { Role } from "./roles.ts";

export interface Workspace {
  id: string;
  name: string;
  role: Role;
}

interface WorkspacesState {
  workspaces: Workspace[] | null;
  error: string | null;
  load(): Promise<void>;
}

/** The workspaces of the signed-in user, for the sidebar and the dashboard. */
export const useWorkspaces = create<WorkspacesState>((set) => ({
  workspaces: null,
  error: null,
  async load() {
    try {
      const { workspaces } = await api<{ workspaces: Workspace[] }>("/workspaces");
      set({ workspaces, error: null });
    } catch (err) {
      set({ error: errorMessage(err) });
    }
  },
}));
