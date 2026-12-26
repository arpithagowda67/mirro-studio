import { LogOut, Pencil, Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { BoardList, type Board } from "../components/BoardList.tsx";
import { NameDialog } from "../components/NameDialog.tsx";
import { PeopleEditor, type Person } from "../components/PeopleEditor.tsx";
import { Button, ConfirmDialog, ErrorNote, Loading } from "../components/ui.tsx";
import { api } from "../lib/api.ts";
import { canEdit } from "../lib/roles.ts";
import { useSession } from "../lib/session.ts";
import { useLoad } from "../lib/useLoad.ts";
import { useSubmit } from "../lib/useSubmit.ts";
import { useWorkspaces, type Workspace } from "../lib/workspaces.ts";

export function WorkspacePage() {
  const { workspaceId } = useParams();
  const path = `/workspaces/${workspaceId}`;
  const navigate = useNavigate();
  const me = useSession((state) => state.user)!;
  const { data, error, reload } = useLoad<{ workspace: Workspace; members: Person[] }>(path);
  const [dialog, setDialog] = useState<"rename" | "delete" | "leave" | "board" | null>(null);
  const action = useSubmit();

  if (error) {
    return (
      <div className="max-w-md space-y-4">
        <ErrorNote>{error}</ErrorNote>
        <Link to="/" className="text-sm underline underline-offset-4">
          Back to dashboard
        </Link>
      </div>
    );
  }
  if (!data) return <Loading />;
  const { workspace, members } = data;
  const isOwner = workspace.role === "OWNER";

  return (
    <div className="space-y-10">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <h1 className="min-w-0 truncate text-3xl font-bold tracking-tight">{workspace.name}</h1>
        <div className="flex flex-wrap gap-2">
          {canEdit(workspace.role) && (
            <Button onClick={() => setDialog("board")}>
              <Plus size={16} aria-hidden /> New board
            </Button>
          )}
          {isOwner && (
            <Button variant="secondary" onClick={() => setDialog("rename")}>
              <Pencil size={16} aria-hidden /> Rename
            </Button>
          )}
          <Button variant="secondary" onClick={() => setDialog("leave")}>
            <LogOut size={16} aria-hidden /> Leave
          </Button>
          {isOwner && (
            <Button variant="danger" onClick={() => setDialog("delete")}>
              <Trash2 size={16} aria-hidden /> Delete
            </Button>
          )}
        </div>
      </div>

        <section>
          <BoardList
            title="Boards"
            workspaceId={workspace.id}
            emptyText={canEdit(workspace.role) ? "No boards yet. Click “New board” to make the first one." : "No boards yet."}
            />
        </section>

        <section className="max-w-3xl rounded-2xl border border-line bg-white p-6">
          <h2 className="mb-4 text-lg font-semibold">Members</h2>
          <PeopleEditor
            people={members.map((m) => ({ ...m, removeLabel: m.id === me.id ? undefined : "Remove" }))}
            canManage={isOwner}
            onAdd={async (email, role) => {
              await api(`${path}/members`, "POST", { email, role });
              reload();
            }}
            onChangeRole={async (person, role) => {
              await api(`${path}/members/${person.id}`, "PATCH", { role });
              reload();
            }}
            onRemove={async (person) => {
              await api(`${path}/members/${person.id}`, "DELETE");
              reload();
            }}
          />
        </section>

      {dialog === "board" && (
        <NameDialog
          title="New board"
          label="Board title"
          action="Create board"
          maxLength={120}
          onClose={() => setDialog(null)}
          onSave={async (title) => {
            const { board } = await api<{ board: Board }>(`${path}/boards`, "POST", { title });
            void navigate(`/boards/${board.id}`);
          }}
        />
      )}
      {dialog === "rename" && (
        <NameDialog
          title="Rename workspace"
          label="Workspace name"
          action="Save"
          initial={workspace.name}
          maxLength={80}
          onClose={() => setDialog(null)}
          onSave={async (name) => {
            await api(path, "PATCH", { name });
            void useWorkspaces.getState().load();
            setDialog(null);
            reload();
          }}
        />
      )}
      {(dialog === "delete" || dialog === "leave") && (
        <ConfirmDialog
          title={dialog === "delete" ? `Delete ${workspace.name}?` : `Leave ${workspace.name}?`}
          message={
            dialog === "delete"
              ? "This permanently deletes the workspace and every board in it, for everyone."
              : "You'll lose access to its boards until an owner adds you again."
          }
          action={dialog === "delete" ? "Delete workspace" : "Leave workspace"}
          busy={action.busy}
          error={action.error}
          onClose={() => setDialog(null)}
          onConfirm={() =>
            void action.submit(async () => {
              await api(dialog === "delete" ? path : `${path}/members/${me.id}`, "DELETE");
              void navigate("/");
            })
          }
        />
      )}
    </div>
  );
}
