import { Plus } from "lucide-react";
import { useState } from "react";
import { Link, useNavigate } from "react-router";
import { BoardList } from "../components/BoardList.tsx";
import { NameDialog } from "../components/NameDialog.tsx";
import { Button, ErrorNote, Loading } from "../components/ui.tsx";
import { api } from "../lib/api.ts";
import { roleLabel, type Role } from "../lib/roles.ts";
import { useSession } from "../lib/session.ts";
import { useLoad } from "../lib/useLoad.ts";

export interface Workspace {
  id: string;
  name: string;
  role: Role;
}

export function HomePage() {
  const user = useSession((state) => state.user)!;
  return (
    <div className="space-y-12">
      <h1 className="text-3xl font-semibold tracking-tight">Welcome, {user.name}</h1>
      <section>
        <h2 className="mb-4 text-lg font-semibold">Recent boards</h2>
        <BoardList emptyText="No boards yet. Open a workspace below to create one." />
      </section>
      <Workspaces />
    </div>
  );
}

function Workspaces() {
  const navigate = useNavigate();
  const { data, error } = useLoad<{ workspaces: Workspace[] }>("/workspaces");
  const [creating, setCreating] = useState(false);

  return (
    <section>
      <div className="mb-4 flex items-center justify-between gap-4">
        <h2 className="text-lg font-semibold">Workspaces</h2>
        <Button variant="secondary" onClick={() => setCreating(true)}>
          <Plus size={16} aria-hidden /> New workspace
        </Button>
      </div>
      <ErrorNote>{error}</ErrorNote>
      {!data && !error && <Loading />}
      {data?.workspaces.length === 0 && (
        <p className="text-sm text-muted">You aren't in any workspace. Create one to start making boards.</p>
      )}
      <ul className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {data?.workspaces.map((workspace) => (
          <li key={workspace.id}>
            <Link
              to={`/workspaces/${workspace.id}`}
              className="block rounded-2xl border border-line bg-white p-5 transition-colors hover:border-navy/40"
            >
              <span className="block truncate font-medium">{workspace.name}</span>
              <span className="mt-1 block text-sm text-muted">{roleLabel[workspace.role]}</span>
            </Link>
          </li>
        ))}
      </ul>
      {creating && (
        <NameDialog
          title="New workspace"
          label="Workspace name"
          action="Create workspace"
          maxLength={80}
          onClose={() => setCreating(false)}
          onSave={async (name) => {
            const { workspace } = await api<{ workspace: Workspace }>("/workspaces", "POST", { name });
            void navigate(`/workspaces/${workspace.id}`);
          }}
        />
      )}
    </section>
  );
}
