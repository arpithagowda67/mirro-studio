import { Pencil, Share2, Trash2 } from "lucide-react";
import { useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import type { Board } from "../components/BoardList.tsx";
import { NameDialog } from "../components/NameDialog.tsx";
import { ShareDialog } from "../components/ShareDialog.tsx";
import { Button, ConfirmDialog, ErrorNote, Loading } from "../components/ui.tsx";
import { api } from "../lib/api.ts";
import { canEdit, roleLabel } from "../lib/roles.ts";
import { useLoad } from "../lib/useLoad.ts";
import { useSubmit } from "../lib/useSubmit.ts";

export function BoardPage() {
  const { boardId } = useParams();
  const path = `/boards/${boardId}`;
  const navigate = useNavigate();
  const { data, error, reload } = useLoad<{ board: Board }>(path);
  const [dialog, setDialog] = useState<"rename" | "delete" | "share" | null>(null);
  const deletion = useSubmit();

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
  const { board } = data;
  const isOwner = board.role === "OWNER";

  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="min-w-0">
          <h1 className="truncate text-3xl font-semibold tracking-tight">{board.title}</h1>
          <p className="mt-1 text-sm text-muted">
            {board.workspace.name} · Your role: {roleLabel[board.role]}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {canEdit(board.role) && (
            <Button variant="secondary" onClick={() => setDialog("rename")}>
              <Pencil size={16} aria-hidden /> Rename
            </Button>
          )}
          {isOwner && (
            <Button variant="danger" onClick={() => setDialog("delete")}>
              <Trash2 size={16} aria-hidden /> Delete
            </Button>
          )}
          {isOwner && (
            <Button onClick={() => setDialog("share")}>
              <Share2 size={16} aria-hidden /> Share
            </Button>
          )}
        </div>
      </div>

      <p className="rounded-2xl border border-dashed border-line px-6 py-24 text-center text-sm text-muted">
        The canvas is built in Phase 3.
      </p>

      {dialog === "share" && isOwner && (
        <ShareDialog boardId={board.id} onClose={() => setDialog(null)} onChanged={reload} />
      )}
      {dialog === "rename" && (
        <NameDialog
          title="Rename board"
          label="Board title"
          action="Save"
          initial={board.title}
          maxLength={120}
          onClose={() => setDialog(null)}
          onSave={async (title) => {
            await api(path, "PATCH", { title });
            setDialog(null);
            reload();
          }}
        />
      )}
      {dialog === "delete" && (
        <ConfirmDialog
          title={`Delete ${board.title}?`}
          message="This permanently deletes the board for everyone."
          action="Delete board"
          busy={deletion.busy}
          error={deletion.error}
          onClose={() => setDialog(null)}
          onConfirm={() =>
            void deletion.submit(async () => {
              await api(path, "DELETE");
              void navigate("/");
            })
          }
        />
      )}
    </div>
  );
}
