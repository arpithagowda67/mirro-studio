import { Pencil, Share2, Trash2 } from "lucide-react";
import { useCallback, useRef, useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { BoardCanvas } from "../canvas/BoardCanvas.tsx";
import { readOldCopy } from "../canvas/oldCopy.ts";
import { boardKey, forgetBoard } from "../canvas/storage.ts";
import type { Board } from "../components/BoardList.tsx";
import { NameDialog } from "../components/NameDialog.tsx";
import { ShareDialog } from "../components/ShareDialog.tsx";
import { Button, ConfirmDialog, ErrorNote, Loading } from "../components/ui.tsx";
import { api } from "../lib/api.ts";
import { canEdit, roleLabel, type Role } from "../lib/roles.ts";
import { useSession } from "../lib/session.ts";
import { useLoad } from "../lib/useLoad.ts";
import { useSubmit } from "../lib/useSubmit.ts";

/** Icon-only buttons on phones. */
const compact = "max-sm:px-2.5";

export function BoardPage() {
  const { boardId } = useParams();
  const path = `/boards/${boardId}`;
  const navigate = useNavigate();
  const userId = useSession((s) => s.user?.id);
  const { lastData: loaded, error, reload } = useLoad<{ board: Board }>(path);
  const [dialog, setDialog] = useState<"rename" | "delete" | "share" | null>(null);
  const deletion = useSubmit();

  const shownRole = useRef<Role>(undefined);
  shownRole.current = loaded?.board.role;
  // The live board hears of a new role first. Load the rest of the page again to match.
  const onRole = useCallback(
    (role: Role) => {
      if (role !== shownRole.current) reload();
    },
    [reload],
  );

  if (error && !loaded) {
    return (
      <div className="mx-auto max-w-md space-y-4 px-6 py-10">
        <ErrorNote>{error}</ErrorNote>
        <Link to="/" className="text-sm underline underline-offset-4">
          Back to dashboard
        </Link>
      </div>
    );
  }
  if (!loaded || !userId) return <Loading />;
  const { board } = loaded;
  const editable = canEdit(board.role);
  const isOwner = board.role === "OWNER";

  return (
    <div className="flex h-full flex-col">
      <div className="flex items-center justify-between gap-4 border-b border-line bg-white px-4 py-2 sm:px-6">
        <div className="min-w-0">
          <h1 className="truncate text-lg font-semibold tracking-tight">{board.title}</h1>
          <p className="truncate text-xs text-muted">
            {board.workspace.name} · Your role: {roleLabel[board.role]}
          </p>
        </div>
        <div className="flex shrink-0 gap-2">
          {editable && (
            <Button variant="secondary" className={compact} aria-label="Rename" onClick={() => setDialog("rename")}>
              <Pencil size={16} aria-hidden /> <span className="hidden sm:inline">Rename</span>
            </Button>
          )}
          {isOwner && (
            <Button variant="danger" className={compact} aria-label="Delete" onClick={() => setDialog("delete")}>
              <Trash2 size={16} aria-hidden /> <span className="hidden sm:inline">Delete</span>
            </Button>
          )}
          {isOwner && (
            <Button className={compact} aria-label="Share" onClick={() => setDialog("share")}>
              <Share2 size={16} aria-hidden /> <span className="hidden sm:inline">Share</span>
            </Button>
          )}
        </div>
      </div>

      {/* The canvas doesn't depend on this request, so it stays usable. */}
      {error && (
        <div className="flex flex-wrap items-center gap-3 border-b border-line bg-white px-4 py-2 sm:px-6">
          <ErrorNote>These board details may be out of date. {error}</ErrorNote>
          <Button variant="secondary" onClick={reload}>
            Try again
          </Button>
        </div>
      )}

      <div className="min-h-0 flex-1">
        <BoardCanvas key={`${userId}:${board.id}`} boardId={board.id} userId={userId} onRole={onRole} />
      </div>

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
          message={
            readOldCopy(boardKey(userId, board.id))
              ? "This permanently deletes the board for everyone. It also deletes the older copy of it in this browser. To keep that, cancel and download it first."
              : "This permanently deletes the board for everyone."
          }
          action="Delete board"
          busy={deletion.busy}
          error={deletion.error}
          onClose={() => setDialog(null)}
          onConfirm={() =>
            void deletion.submit(async () => {
              await api(path, "DELETE");
              forgetBoard(userId, board.id);
              void navigate("/");
            })
          }
        />
      )}
    </div>
  );
}
