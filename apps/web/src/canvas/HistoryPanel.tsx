import { History, Trash2, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useStore } from "zustand";
import { countTogether, RESTORE_LIMIT, tooLargeToRestore } from "@mirro/board";
import { Button, ConfirmDialog, ErrorNote, inputClass, Loading } from "../components/ui.tsx";
import { errorMessage } from "../lib/api.ts";
import { canEdit, type Role } from "../lib/roles.ts";
import { useSubmit } from "../lib/useSubmit.ts";
import { things } from "./BoardNotices.tsx";
import type { LiveBoard } from "./live.ts";
import { deleteVersion, listVersions, openVersion, restoreVersion, saveVersion, when, type Version } from "./versions.ts";
import type { CanvasObject } from "./types.ts";

const kinds: Record<Version["kind"], string> = { AUTO: "Automatic", MANUAL: "Saved by hand", BEFORE_RESTORE: "Before a restore" };

interface HistoryPanelProps {
  boardId: string;
  role: Role;
  live: LiveBoard;
  /** The version on screen, if any. */
  shownId: string | null;
  onShow(id: string | null): void;
  onClose(): void;
}

/** The list of earlier versions of a board. Choosing one shows it in place of the canvas. */
export function HistoryPanel({ boardId, role, live, shownId, onShow, onClose }: HistoryPanelProps) {
  const [versions, setVersions] = useState<Version[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [deleting, setDeleting] = useState<Version | null>(null);
  const saving = useSubmit();
  const deletion = useSubmit();
  // Kept until it has worked, so that trying again can't save two.
  const newId = useRef(crypto.randomUUID());
  const restored = useStore(live.state, (s) => s.restored?.id);
  const { connected, unsaved } = useStore(live.state);

  const load = useCallback(
    async (signal?: AbortSignal) => {
      try {
        const loaded = await listVersions(boardId, signal);
        if (signal?.aborted) return;
        setVersions(loaded);
        setLoadError(null);
      } catch (err) {
        if (!signal?.aborted) setLoadError(errorMessage(err));
      }
    },
    [boardId],
  );
  // Again after a restore, which adds a version.
  useEffect(() => {
    const stop = new AbortController();
    void load(stop.signal);
    return () => stop.abort();
  }, [load, restored]);

  return (
    <section
      aria-label="Version history"
      className={`absolute inset-y-2 right-2 z-10 flex w-80 max-w-[calc(100%-1rem)] flex-col rounded-2xl border border-line bg-white shadow-xl ${shownId ? "max-sm:hidden" : ""}`}
    >
      <header className="flex items-center justify-between gap-2 border-b border-line px-4 py-3">
        <h2 className="flex items-center gap-2 text-sm font-semibold">
          <History size={16} aria-hidden /> Version history
        </h2>
        <button type="button" aria-label="Close history" onClick={onClose} className="rounded-lg p-1 hover:bg-paper">
          <X size={18} aria-hidden />
        </button>
      </header>
      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-4">
        {canEdit(role) && (
          <form
            className="space-y-2"
            onSubmit={(event) => {
              event.preventDefault();
              void saving.submit(async () => {
                await saveVersion(boardId, newId.current, name.trim());
                newId.current = crypto.randomUUID();
                setName("");
                await load();
              });
            }}
          >
            <input
              aria-label="Name of the version (optional)"
              placeholder="Name (optional)"
              maxLength={80}
              value={name}
              onChange={(event) => setName(event.target.value)}
              className={inputClass}
            />
            <Button type="submit" className="w-full" busy={saving.busy} disabled={!connected || unsaved}>
              Save the current board
            </Button>
            <ErrorNote>{saving.error}</ErrorNote>
          </form>
        )}
        {loadError && (
          <div className="space-y-2">
            <ErrorNote>{loadError}</ErrorNote>
            <Button variant="secondary" onClick={() => void load()}>
              Try again
            </Button>
          </div>
        )}
        {!versions && !loadError && <Loading />}
        {versions?.length === 0 && (
          <p className="text-sm text-muted">No versions yet. One is saved automatically every 10 minutes while the board changes, and when the last person leaves.</p>
        )}
        <ul className="space-y-2">
          {versions?.map((version) => (
            <li key={version.id} className="relative">
              <button
                type="button"
                aria-pressed={version.id === shownId}
                onClick={() => onShow(version.id)}
                className={`w-full rounded-lg border p-3 text-left text-sm hover:bg-paper ${version.id === shownId ? "border-navy bg-paper" : "border-line"}`}
              >
                <span className="block pr-8 font-medium break-words">{version.name ?? when(version.createdAt)}</span>
                <span className="block text-xs text-muted">
                  {version.name && `${when(version.createdAt)} · `}
                  {kinds[version.kind]}
                  {version.createdBy && ` · ${version.createdBy}`} · {things(version.objectCount)}
                </span>
                {version.contributors.length > 0 && (
                  <span className="block text-xs break-words text-muted">Changes by {version.contributors.join(", ")}</span>
                )}
              </button>
              {role === "OWNER" && version.kind === "MANUAL" && (
                <button
                  type="button"
                  aria-label={`Delete version ${version.name ?? when(version.createdAt)}`}
                  onClick={() => setDeleting(version)}
                  className="absolute top-2 right-2 rounded-lg p-1 text-muted hover:text-red-700"
                >
                  <Trash2 size={16} aria-hidden />
                </button>
              )}
            </li>
          ))}
        </ul>
      </div>
      {deleting && (
        <ConfirmDialog
          title="Delete this version?"
          message="It can't be restored any more. The board itself doesn't change."
          action="Delete version"
          busy={deletion.busy}
          error={deletion.error}
          onClose={() => setDeleting(null)}
          onConfirm={() =>
            void deletion.submit(async () => {
              await deleteVersion(boardId, deleting.id);
              if (deleting.id === shownId) onShow(null);
              setDeleting(null);
              await load();
            })
          }
        />
      )}
    </section>
  );
}

/** Loads one version. Never gives out another one than was asked for. */
export function useVersion(boardId: string, id: string) {
  const [state, setState] = useState<{ id: string; version?: Version; objects?: CanvasObject[]; error?: string }>({ id });
  useEffect(() => {
    const stop = new AbortController();
    openVersion(boardId, id, stop.signal).then(
      (loaded) => !stop.signal.aborted && setState({ id, ...loaded }),
      (err: unknown) => !stop.signal.aborted && setState({ id, error: errorMessage(err) }),
    );
    return () => stop.abort();
  }, [boardId, id]);
  return state.id === id ? state : { id };
}

interface VersionBarProps {
  boardId: string;
  role: Role;
  live: LiveBoard;
  version: Version | undefined;
  objects: CanvasObject[] | undefined;
  onBack(): void;
}

/** Says that this isn't the current board, and offers to restore it. */
export function VersionBar({ boardId, role, live, version, objects, onBack }: VersionBarProps) {
  const [asking, setAsking] = useState(false);
  const [same, setSame] = useState(false);
  const { busy, error, submit } = useSubmit();
  // One ID for every try, so that a restore whose answer got lost isn't done twice.
  const [restoreId] = useState(() => crypto.randomUUID());
  const { connected, unsaved } = useStore(live.state);
  // The server checks this too, as the board may still change.
  const count = useMemo(() => (objects ? countTogether(Object.values(live.shared.objects()), objects) : 0), [live, objects]);
  return (
    <div role="status" className="absolute top-3 right-3 left-3 z-10 flex flex-wrap items-center gap-2 rounded-xl border border-amber-300 bg-amber-50 px-3 py-2 text-sm shadow-lg sm:right-[21.5rem]">
      <p className="min-w-40 flex-1 break-words">
        <strong>You are viewing an older version</strong>
        {version && ` from ${when(version.createdAt)}${version.name ? ` (${version.name})` : ""}`}. The current board is unchanged.
        {same && " The board already looks like this, so there was nothing to restore."}
        {canEdit(role) && count > RESTORE_LIMIT && ` ${tooLargeToRestore(count)} You can still look at it.`}
      </p>
      <Button variant="secondary" onClick={onBack}>
        Back to the board
      </Button>
      {canEdit(role) && version && (
        <Button disabled={!connected || unsaved || count > RESTORE_LIMIT} onClick={() => setAsking(true)}>
          {!connected ? "Reconnecting…" : unsaved ? "Saving your changes…" : "Restore this version"}
        </Button>
      )}
      {asking && version && (
        <ConfirmDialog
          title="Restore this version?"
          message={`This changes the board for everyone to how it was ${when(version.createdAt)}. The board as it is now is saved in the history first, so you can go back to it. Undo starts afresh for everyone.`}
          action="Restore"
          busy={busy}
          error={error}
          onClose={() => setAsking(false)}
          onConfirm={() =>
            void submit(async () => {
              const { beforeId } = await restoreVersion(boardId, version.id, restoreId);
              setAsking(false);
              if (beforeId) onBack();
              else setSame(true);
            })
          }
        />
      )}
    </div>
  );
}
