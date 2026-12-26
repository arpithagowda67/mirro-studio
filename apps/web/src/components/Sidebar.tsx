import { LayoutDashboard, Plus, Settings } from "lucide-react";
import { useEffect, useState } from "react";
import { NavLink, useLocation, useNavigate } from "react-router";
import { api } from "../lib/api.ts";
import { roleLabel } from "../lib/roles.ts";
import { useRefresh } from "../lib/useRefresh.ts";
import { useWorkspaces, type Workspace } from "../lib/workspaces.ts";
import { NameDialog } from "./NameDialog.tsx";
import { ErrorNote, Loading } from "./ui.tsx";

const itemClass = ({ isActive }: { isActive: boolean }) =>
  `flex min-h-10 items-center gap-3 rounded-lg px-3 py-1.5 text-[15px] font-medium transition-colors focus-visible:outline-2 focus-visible:outline-brand ${
    isActive ? "bg-brand-pale text-brand" : "hover:bg-paper"
  }`;

/** Beside the page on wide screens and below it on narrow ones. */
export function Sidebar() {
  const { workspaces, error, load } = useWorkspaces();
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const [creating, setCreating] = useState(false);
  // Someone may have been invited to another one meanwhile.
  useEffect(() => void load(), [load, pathname]);
  useRefresh(load);

  return (
    <aside className="order-last shrink-0 border-t border-line bg-white p-4 lg:order-first lg:w-64 lg:border-t-0 lg:border-r">
      <nav aria-label="Main" className="space-y-1 lg:sticky lg:top-4">
        <NavLink to="/" end className={itemClass}>
          <LayoutDashboard size={18} aria-hidden /> Dashboard
        </NavLink>
        <NavLink to="/settings" className={itemClass}>
          <Settings size={18} aria-hidden /> Settings
        </NavLink>
        <div className="flex items-center justify-between pt-5 pb-1 pl-3">
          <h2 className="text-sm font-semibold text-muted">Workspaces</h2>
          <button
            type="button"
            aria-label="New workspace"
            title="New workspace"
            onClick={() => setCreating(true)}
            className="rounded-lg p-2 text-muted transition-colors hover:bg-brand-pale hover:text-brand focus-visible:outline-2 focus-visible:outline-brand"
          >
            <Plus size={18} aria-hidden />
          </button>
        </div>
        <ErrorNote>{error}</ErrorNote>
        {!workspaces && !error && <Loading />}
        {workspaces?.length === 0 && <p className="px-3 text-sm text-muted">You have no workspace. “New board” on the dashboard makes one for you.</p>}
        <ul className="space-y-1">
          {workspaces?.map(({ id, name, role }) => (
            <li key={id}>
              <NavLink to={`/workspaces/${id}`} className={itemClass}>
                <span aria-hidden className="grid size-8 shrink-0 place-items-center rounded-lg bg-brand text-sm font-bold text-white">
                  {name.trim().charAt(0).toUpperCase()}
                </span>
                <span className="min-w-0 leading-tight">
                  <span className="block truncate">{name}</span>
                  <span className="block text-xs font-normal text-muted">{roleLabel[role]}</span>
                </span>
              </NavLink>
            </li>
          ))}
        </ul>
      </nav>
      {creating && (
        <NameDialog
          title="New workspace"
          label="Workspace name"
          action="Create workspace"
          maxLength={80}
          onClose={() => setCreating(false)}
          onSave={async (name) => {
            const { workspace } = await api<{ workspace: Workspace }>("/workspaces", "POST", { name });
            setCreating(false);
            void navigate(`/workspaces/${workspace.id}`);
          }}
        />
      )}
    </aside>
  );
}
